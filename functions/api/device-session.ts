import {
  bindDeviceSubscriptionAtomic,
  createFirestoreRestDeviceStore,
  deactivateDeviceForRoleChangeAtomic,
  DeviceSessionOutcome,
  DeviceTransactionStore,
  getAndRefreshDeviceSessionAtomic,
  SubscriptionPassRedemptionInput
} from '../../cloudflare/shared/deviceAuthService';
import {
  createFirestoreRestClient,
  getFirebaseAdminPendingConfigResponse,
  hasFirebaseAdminCredentials,
  isNonAnonymousFirebaseToken,
  TokenVerificationResult,
  verifyUserTokenStrict
} from '../../cloudflare/shared/firebaseRest';
import { getQueryParams, jsonResponse, parseJsonBody } from '../../cloudflare/shared/http';
import {
  resolveLiveSubscriptionStatus,
  verifyPairSubscriptionAccess,
  verifySubscriptionPass
} from '../../cloudflare/shared/subscriptionAccess';
import type { CloudflareEnv, CloudflarePagesContext } from '../../cloudflare/shared/types';
import type { SubscriptionRuntimeStatus } from '../../src/contracts/velContracts';

export interface DeviceSessionDeps {
  verifyToken?: (authHeader?: string, env?: CloudflareEnv) => Promise<TokenVerificationResult>;
  verifyCommercialToken?: (
    authHeader?: string,
    env?: CloudflareEnv
  ) => Promise<TokenVerificationResult>;
  hasDbCredentials?: (env?: CloudflareEnv) => boolean;
  getDeviceStore?: (env: CloudflareEnv) => DeviceTransactionStore;
  nowProvider?: () => Date;
}

function isStrictNonAnonymousCommercialClaims(claims: Record<string, any> | undefined): boolean {
  const provider =
    typeof claims?.firebase?.sign_in_provider === 'string'
      ? claims.firebase.sign_in_provider.trim()
      : '';
  if (!provider || provider === 'anonymous') {
    return false;
  }
  return isNonAnonymousFirebaseToken(claims);
}

async function resolveSessionSubscriptionStatus(
  store: DeviceTransactionStore,
  outcome: DeviceSessionOutcome,
  now: Date
): Promise<SubscriptionRuntimeStatus> {
  if (!outcome.device) {
    return resolveLiveSubscriptionStatus(store, null, now);
  }

  if (outcome.activeLink && outcome.activeLink.status === 'active') {
    const peerId = outcome.device.pairedPeerDeviceId;
    let peerSubscriptionUid = outcome.activeLink.subscriptionUid ?? null;
    if (peerId) {
      try {
        const peer = await store.runTransaction(async (ctx) => ctx.getDevice(peerId));
        if (peer) {
          peerSubscriptionUid = peer.subscriptionUid ?? null;
        }
      } catch {
        return {
          linked: true,
          active: false,
          estado: 'desconocido',
          venceEl: null,
          verification: 'unavailable',
          reason:
            'No se pudo comprobar la cuenta del dispositivo emparejado en Firestore. Reintenta manualmente.'
        };
      }
    }

    const pairResult = await verifyPairSubscriptionAccess(
      store,
      {
        coreSubscriptionUid: outcome.device.subscriptionUid,
        terminalSubscriptionUid: peerSubscriptionUid,
        linkSubscriptionUid: outcome.activeLink.subscriptionUid,
        authorizationSubscriptionUid: outcome.activeAuthorization?.subscriptionUid
      },
      now
    );
    return pairResult.subscriptionStatus;
  }

  return resolveLiveSubscriptionStatus(store, outcome.device.subscriptionUid || null, now);
}

export async function handleDeviceSession(
  context: CloudflarePagesContext,
  deps: DeviceSessionDeps = {}
): Promise<Response> {
  const { request, env = {} } = context;

  if (request.method !== 'GET' && request.method !== 'POST') {
    return jsonResponse(405, {
      success: false,
      error: 'Método no permitido. Utilizar GET o POST.'
    });
  }

  const authHeader = request.headers.get('authorization') ?? undefined;
  const verifyTokenFn = deps.verifyToken || ((hdr?: string) => verifyUserTokenStrict(hdr, env));
  const tokenCheck = await verifyTokenFn(authHeader, env);

  if (!tokenCheck.authenticated) {
    if (tokenCheck.reason === 'pending_config') {
      return jsonResponse(503, {
        success: false,
        pendingConfig: true,
        configReason: tokenCheck.configReason,
        missingVariables: tokenCheck.missingVariables ?? [],
        error: tokenCheck.message
      });
    }

    return jsonResponse(401, {
      success: false,
      error: tokenCheck.message
    });
  }

  const checkDbCreds = deps.hasDbCredentials || hasFirebaseAdminCredentials;
  if (!checkDbCreds(env)) {
    const pending = getFirebaseAdminPendingConfigResponse(env);
    return jsonResponse(503, {
      success: false,
      pendingConfig: true,
      configReason: pending.configReason,
      missingVariables: pending.missingVariables,
      error: pending.error
    });
  }

  const store = deps.getDeviceStore
    ? deps.getDeviceStore(env)
    : createFirestoreRestDeviceStore(createFirestoreRestClient(env), env.VEL_DB ?? env.D1_DEV_BINDING);
  const now = deps.nowProvider ? deps.nowProvider() : new Date();

  try {
    if (request.method === 'GET') {
      const query = getQueryParams(request);
      if (query.subscriptionUid !== undefined && query.subscriptionUid !== '') {
        return jsonResponse(
          403,
          {
            success: false,
            code: 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN',
            error: 'No se acepta subscriptionUid desde el cliente.'
          },
          { 'Cache-Control': 'no-store' }
        );
      }

      const deviceId = String(query.deviceId || '').trim();
      const outcome = await getAndRefreshDeviceSessionAtomic(store, tokenCheck.uid, deviceId, now);
      const subscriptionStatus = outcome.ok
        ? await resolveSessionSubscriptionStatus(store, outcome, now)
        : undefined;

      return jsonResponse(
        outcome.statusCode,
        outcome.ok
          ? {
              success: true,
              device: outcome.device,
              activeLink: outcome.activeLink || null,
              activeAuthorization: outcome.activeAuthorization || null,
              subscriptionStatus
            }
          : {
              success: false,
              code: outcome.code,
              error: outcome.reason
            },
        { 'Cache-Control': 'no-store' }
      );
    }

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(400, {
        success: false,
        error: 'Cuerpo JSON inválido.'
      });
    }

    const body = parsed.data;
    if (body.subscriptionUid !== undefined && body.subscriptionUid !== null) {
      return jsonResponse(
        403,
        {
          success: false,
          code: 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN',
          error:
            'No se acepta subscriptionUid enviado desde el navegador. La cuenta debe verificarse en servidor.'
        },
        { 'Cache-Control': 'no-store' }
      );
    }

    const action = String(body.action || 'status').trim();
    const deviceId = String(body.deviceId || '').trim();

    if (action === 'deactivate_for_role_change') {
      const outcome = await deactivateDeviceForRoleChangeAtomic(store, tokenCheck.uid, deviceId, now);
      return jsonResponse(
        outcome.statusCode,
        outcome.ok
          ? { success: true, device: outcome.device }
          : { success: false, code: outcome.code, error: outcome.reason },
        { 'Cache-Control': 'no-store' }
      );
    }

    if (action === 'bind_subscription') {
      let targetSubscriptionUid: string | null = null;
      let passRedemption: SubscriptionPassRedemptionInput | undefined;
      const rawCommercialToken = String(body.commercialIdToken || '').trim();
      const rawSubscriptionPass = String(body.subscriptionPass || '').trim();

      if (rawCommercialToken) {
        const verifyCommercialFn =
          deps.verifyCommercialToken || ((hdr?: string) => verifyUserTokenStrict(hdr, env));
        const commercialCheck = await verifyCommercialFn(`Bearer ${rawCommercialToken}`, env);
        if (!commercialCheck.authenticated) {
          return jsonResponse(
            403,
            {
              success: false,
              code: 'INVALID_COMMERCIAL_TOKEN',
              error: commercialCheck.message || 'Sesión comercial de Firebase inválida.'
            },
            { 'Cache-Control': 'no-store' }
          );
        }
        if (!isStrictNonAnonymousCommercialClaims(commercialCheck.claims)) {
          return jsonResponse(
            403,
            {
              success: false,
              code:
                commercialCheck.claims?.firebase?.sign_in_provider && commercialCheck.claims.firebase.sign_in_provider !== 'anonymous'
                  ? 'EMAIL_NOT_VERIFIED'
                  : 'ANONYMOUS_NOT_ALLOWED',
              error:
                commercialCheck.claims?.firebase?.sign_in_provider && commercialCheck.claims.firebase.sign_in_provider !== 'anonymous'
                  ? 'Debes verificar tu correo electrónico antes de vincular la cuenta VEL.'
                  : 'Para vincular una cuenta VEL debes iniciar sesión con tu correo electrónico.'
            },
            { 'Cache-Control': 'no-store' }
          );
        }
        targetSubscriptionUid = commercialCheck.uid;
      } else {
        const passRes = await verifySubscriptionPass(
          rawSubscriptionPass,
          now,
          undefined,
          env,
          deviceId
        );
        if (!passRes.valid || !passRes.uid || !passRes.jti || !passRes.expiresAt) {
          return jsonResponse(
            403,
            {
              success: false,
              code: passRes.code || 'INVALID_SUBSCRIPTION_PASS',
              error: passRes.reason || 'Pase de suscripción inválido o expirado.'
            },
            { 'Cache-Control': 'no-store' }
          );
        }
        targetSubscriptionUid = passRes.uid;
        passRedemption = {
          jti: passRes.jti,
          expiresAt: passRes.expiresAt
        };
      }

      const outcome = await bindDeviceSubscriptionAtomic(
        store,
        tokenCheck.uid,
        deviceId,
        targetSubscriptionUid,
        now,
        passRedemption
      );
      const subscriptionStatus = outcome.ok
        ? await resolveSessionSubscriptionStatus(store, outcome, now)
        : undefined;

      return jsonResponse(
        outcome.statusCode,
        outcome.ok
          ? {
              success: true,
              device: outcome.device,
              activeLink: outcome.activeLink || null,
              activeAuthorization: outcome.activeAuthorization || null,
              subscriptionStatus
            }
          : { success: false, code: outcome.code, error: outcome.reason },
        { 'Cache-Control': 'no-store' }
      );
    }

    const outcome = await getAndRefreshDeviceSessionAtomic(store, tokenCheck.uid, deviceId, now);
    const subscriptionStatus = outcome.ok
      ? await resolveSessionSubscriptionStatus(store, outcome, now)
      : undefined;

    return jsonResponse(
      outcome.statusCode,
      outcome.ok
        ? {
            success: true,
            device: outcome.device,
            activeLink: outcome.activeLink || null,
            activeAuthorization: outcome.activeAuthorization || null,
            subscriptionStatus
          }
        : {
            success: false,
            code: outcome.code,
            error: outcome.reason
          },
      { 'Cache-Control': 'no-store' }
    );
  } catch (err: any) {
    return jsonResponse(500, {
      success: false,
      error: `Error en sesión técnica del dispositivo: ${err?.message || err}`
    });
  }
}

export const onRequest = async (context: CloudflarePagesContext): Promise<Response> => {
  return handleDeviceSession(context);
};
