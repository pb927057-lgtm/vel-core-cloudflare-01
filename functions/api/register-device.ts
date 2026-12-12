import {
  createFirestoreRestDeviceStore,
  DeviceTransactionStore,
  registerDeviceAtomic,
  SubscriptionPassRedemptionInput,
  validateDeviceRegistrationPayload
} from '../../cloudflare/shared/deviceAuthService';
import {
  createFirestoreRestClient,
  getFirebaseAdminPendingConfigResponse,
  hasFirebaseAdminCredentials,
  isNonAnonymousFirebaseToken,
  TokenVerificationResult,
  verifyUserTokenStrict
} from '../../cloudflare/shared/firebaseRest';
import { jsonResponse, parseJsonBody } from '../../cloudflare/shared/http';
import {
  resolveLiveSubscriptionStatus,
  verifySubscriptionPass
} from '../../cloudflare/shared/subscriptionAccess';
import type { CloudflareEnv, CloudflarePagesContext } from '../../cloudflare/shared/types';

export interface RegisterDeviceDeps {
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

export async function handleRegisterDevice(
  context: CloudflarePagesContext,
  deps: RegisterDeviceDeps = {}
): Promise<Response> {
  const { request, env = {} } = context;

  if (request.method !== 'POST') {
    return jsonResponse(405, {
      success: false,
      error: 'Método no permitido. Utilizar POST.'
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

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) {
    return jsonResponse(400, {
      success: false,
      error: 'Cuerpo JSON inválido.'
    });
  }

  if (parsed.data.subscriptionUid !== undefined && parsed.data.subscriptionUid !== null) {
    return jsonResponse(403, {
      success: false,
      code: 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN',
      error:
        'No se acepta subscriptionUid enviado desde el navegador. La cuenta debe verificarse en servidor.'
    });
  }

  const validation = await validateDeviceRegistrationPayload(parsed.data);
  if (!validation.valid || !validation.sanitized) {
    return jsonResponse(400, {
      success: false,
      code: validation.code,
      error: validation.reason
    });
  }

  try {
    const store = deps.getDeviceStore
      ? deps.getDeviceStore(env)
      : createFirestoreRestDeviceStore(createFirestoreRestClient(env), env.VEL_DB ?? env.D1_DEV_BINDING);
    const now = deps.nowProvider ? deps.nowProvider() : new Date();

    let verifiedSubscriptionUid: string | null = null;
    let passRedemption: SubscriptionPassRedemptionInput | undefined;

    const rawPass =
      typeof parsed.data.subscriptionPass === 'string'
        ? parsed.data.subscriptionPass.trim()
        : '';
    const rawCommercialToken =
      typeof parsed.data.commercialIdToken === 'string'
        ? parsed.data.commercialIdToken.trim()
        : '';

    if (rawPass) {
      const passRes = await verifySubscriptionPass(
        rawPass,
        now,
        undefined,
        env,
        validation.sanitized.deviceId
      );
      if (!passRes.valid || !passRes.uid || !passRes.jti || !passRes.expiresAt) {
        return jsonResponse(403, {
          success: false,
          code: passRes.code || 'INVALID_SUBSCRIPTION_PASS',
          error: passRes.reason || 'Pase de suscripción inválido o expirado.'
        });
      }
      verifiedSubscriptionUid = passRes.uid;
      passRedemption = {
        jti: passRes.jti,
        expiresAt: passRes.expiresAt
      };
    } else if (rawCommercialToken) {
      const verifyCommercialFn =
        deps.verifyCommercialToken || ((hdr?: string) => verifyUserTokenStrict(hdr, env));
      const commercialCheck = await verifyCommercialFn(`Bearer ${rawCommercialToken}`, env);
      if (!commercialCheck.authenticated) {
        return jsonResponse(403, {
          success: false,
          code: 'INVALID_COMMERCIAL_TOKEN',
          error: commercialCheck.message || 'Sesión comercial de Firebase inválida.'
        });
      }
      if (!isStrictNonAnonymousCommercialClaims(commercialCheck.claims)) {
        return jsonResponse(403, {
          success: false,
          code:
            commercialCheck.claims?.firebase?.sign_in_provider && commercialCheck.claims.firebase.sign_in_provider !== 'anonymous'
              ? 'EMAIL_NOT_VERIFIED'
              : 'ANONYMOUS_NOT_ALLOWED',
          error:
            commercialCheck.claims?.firebase?.sign_in_provider && commercialCheck.claims.firebase.sign_in_provider !== 'anonymous'
              ? 'Debes verificar tu correo electrónico antes de vincular la cuenta VEL.'
              : 'Para vincular una cuenta VEL debes iniciar sesión con tu correo electrónico.'
        });
      }
      verifiedSubscriptionUid = commercialCheck.uid;
    }

    const outcome = await registerDeviceAtomic(
      store,
      tokenCheck.uid,
      validation.sanitized,
      now,
      verifiedSubscriptionUid,
      passRedemption
    );

    if (!outcome.ok) {
      return jsonResponse(outcome.statusCode, {
        success: false,
        code: outcome.code,
        error: outcome.reason
      });
    }

    const subscriptionStatus = await resolveLiveSubscriptionStatus(
      store,
      outcome.device?.subscriptionUid || null,
      now
    );

    return jsonResponse(
      outcome.statusCode,
      {
        success: true,
        device: outcome.device,
        subscriptionStatus
      },
      { 'Cache-Control': 'no-store' }
    );
  } catch (err: any) {
    return jsonResponse(500, {
      success: false,
      error: `Error registrando dispositivo en Firestore: ${err?.message || err}`
    });
  }
}

export const onRequest = async (context: CloudflarePagesContext): Promise<Response> => {
  return handleRegisterDevice(context);
};
