import {
  buildBloggerCorsHeaders,
  isOriginAllowedForBlogger
} from '../../cloudflare/shared/corsBlogger';
import {
  createFirestoreRestDeviceStore,
  deactivateAccountAndDevicesAtomic,
  DeviceTransactionStore,
  ensureSubscriberAccountAtomic,
  toAccountDeviceSummary
} from '../../cloudflare/shared/deviceAuthService';
import {
  createFirestoreRestClient,
  deleteFirebaseAuthUser,
  getFirebaseAdminPendingConfigResponse,
  hasFirebaseAdminCredentials,
  isNonAnonymousFirebaseToken,
  TokenVerificationResult,
  verifyUserTokenStrict
} from '../../cloudflare/shared/firebaseRest';
import {
  emptyResponse,
  getQueryParams,
  getRequestHost,
  jsonResponse,
  parseJsonBody
} from '../../cloudflare/shared/http';
import { cancelPreapproval } from '../../cloudflare/shared/mercadopago';
import { evaluateSubscriberAccess } from '../../cloudflare/shared/subscriptionAccess';
import {
  OFFICIAL_CONTRACT_URL,
  OFFICIAL_CONTRACT_VERSION,
  type CloudflareEnv,
  type CloudflarePagesContext
} from '../../cloudflare/shared/types';
import { recordD1ContractAcceptance } from '../../cloudflare/shared/d1CommercialStore';

export { OFFICIAL_CONTRACT_URL, OFFICIAL_CONTRACT_VERSION };

export const ACCOUNT_DELETION_CONFIRM_KEYWORD = 'ELIMINAR CUENTA';

export interface ContractAcceptanceRecord {
  uid: string;
  versionContrato: string;
  urlContrato: string;
  aceptado: boolean;
  fechaAceptacion: string;
}

export interface AccountEndpointDeps {
  verifyToken?: (authHeader?: string, env?: CloudflareEnv) => Promise<TokenVerificationResult>;
  hasDbCredentials?: (env?: CloudflareEnv) => boolean;
  getDeviceStore?: (env: CloudflareEnv) => DeviceTransactionStore;
  recordContractAcceptance?: (
    uid: string,
    now: Date,
    env?: CloudflareEnv
  ) => Promise<{
    alreadyExisted: boolean;
    acceptance: ContractAcceptanceRecord;
  }>;
  cancelMpPreapproval?: (
    preapprovalId: string,
    env?: CloudflareEnv
  ) => Promise<{ success: boolean; error?: string }>;
  deleteAuthUser?: (
    uid: string,
    env?: CloudflareEnv
  ) => Promise<{ deleted: boolean; pendingConfig?: boolean; error?: string }>;
  nowProvider?: () => Date;
}

function resolveValidAcceptanceDateIso(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && !Number.isNaN(Date.parse(trimmed))) {
      return trimmed;
    }
    return null;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return null;
}

export async function defaultRecordContractAcceptance(
  uid: string,
  now: Date = new Date(),
  env: CloudflareEnv = {}
): Promise<{
  alreadyExisted: boolean;
  acceptance: ContractAcceptanceRecord;
}> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) {
    throw new Error('UID de usuario requerido para registrar el contrato.');
  }

  const d1Db = env.VEL_DB ?? env.D1_DEV_BINDING;
  if (d1Db) {
    const result = await recordD1ContractAcceptance(
      d1Db,
      cleanUid,
      OFFICIAL_CONTRACT_VERSION,
      OFFICIAL_CONTRACT_URL,
      now
    );
    return {
      alreadyExisted: result.alreadyExisted,
      acceptance: {
        uid: cleanUid,
        versionContrato: OFFICIAL_CONTRACT_VERSION,
        urlContrato: OFFICIAL_CONTRACT_URL,
        aceptado: true,
        fechaAceptacion: result.acceptedAt
      }
    };
  }

  const client = createFirestoreRestClient(env);
  const docPath = `suscriptores/${cleanUid}/historial_contratos/${OFFICIAL_CONTRACT_VERSION}`;

  const txResult = await client.runTransaction(async (tx) => {
    const existing = await tx.getDocument<Record<string, any>>(docPath);
    const existingFechaIso = resolveValidAcceptanceDateIso(existing?.fechaAceptacion);
    if (
      existing &&
      existing.uid === cleanUid &&
      existing.versionContrato === OFFICIAL_CONTRACT_VERSION &&
      existing.urlContrato === OFFICIAL_CONTRACT_URL &&
      existing.aceptado === true &&
      existingFechaIso
    ) {
      return {
        alreadyExisted: true,
        acceptance: {
          uid: cleanUid,
          versionContrato: OFFICIAL_CONTRACT_VERSION,
          urlContrato: OFFICIAL_CONTRACT_URL,
          aceptado: true,
          fechaAceptacion: existingFechaIso
        }
      };
    }

    const recordForWrite = {
      uid: cleanUid,
      versionContrato: OFFICIAL_CONTRACT_VERSION,
      urlContrato: OFFICIAL_CONTRACT_URL,
      aceptado: true,
      fechaAceptacion: now
    };

    if (!existing) {
      tx.createDocument(docPath, recordForWrite);
    } else {
      tx.setDocument(docPath, recordForWrite, false);
    }

    return {
      alreadyExisted: false,
      acceptance: {
        uid: cleanUid,
        versionContrato: OFFICIAL_CONTRACT_VERSION,
        urlContrato: OFFICIAL_CONTRACT_URL,
        aceptado: true,
        fechaAceptacion: now.toISOString()
      }
    };
  });

  const verified = await client.getDocument<Record<string, any>>(docPath);
  const verifiedFechaIso = resolveValidAcceptanceDateIso(verified?.fechaAceptacion);
  if (
    !verified ||
    verified.uid !== cleanUid ||
    verified.versionContrato !== OFFICIAL_CONTRACT_VERSION ||
    verified.urlContrato !== OFFICIAL_CONTRACT_URL ||
    verified.aceptado !== true ||
    !verifiedFechaIso
  ) {
    throw new Error('No se pudo confirmar la persistencia de la aceptación contractual en Firestore.');
  }

  return {
    alreadyExisted: txResult.alreadyExisted,
    acceptance: {
      uid: cleanUid,
      versionContrato: OFFICIAL_CONTRACT_VERSION,
      urlContrato: OFFICIAL_CONTRACT_URL,
      aceptado: true,
      fechaAceptacion: verifiedFechaIso
    }
  };
}

export async function handleAccountRequest(
  context: CloudflarePagesContext,
  deps: AccountEndpointDeps = {}
): Promise<Response> {
  const { request, env = {} } = context;
  const origin = request.headers.get('origin') ?? undefined;
  const host = getRequestHost(request);
  const corsHeaders = buildBloggerCorsHeaders(origin, host, env);

  if (origin && !isOriginAllowedForBlogger(origin, host, env)) {
    return jsonResponse(
      403,
      {
        success: false,
        error: 'Origen no autorizado por la política CORS de VEL.'
      },
      {
        'Content-Type': 'application/json',
        Vary: 'Origin'
      }
    );
  }

  if (request.method === 'OPTIONS') {
    return emptyResponse(204, corsHeaders);
  }

  if (request.method !== 'GET' && request.method !== 'POST' && request.method !== 'DELETE') {
    return jsonResponse(
      405,
      {
        success: false,
        error: 'Método no permitido. Utilizar GET, POST o DELETE.'
      },
      corsHeaders
    );
  }

  const authHeader = request.headers.get('authorization') ?? undefined;
  const verifyTokenFn = deps.verifyToken || ((hdr?: string) => verifyUserTokenStrict(hdr, env));
  const tokenCheck = await verifyTokenFn(authHeader, env);

  if (!tokenCheck.authenticated) {
    if (tokenCheck.reason === 'pending_config') {
      return jsonResponse(
        503,
        {
          success: false,
          pendingConfig: true,
          configReason: tokenCheck.configReason,
          missingVariables: tokenCheck.missingVariables ?? [],
          error: tokenCheck.message
        },
        corsHeaders
      );
    }

    return jsonResponse(
      401,
      {
        success: false,
        error: tokenCheck.message
      },
      corsHeaders
    );
  }

  if (!isNonAnonymousFirebaseToken(tokenCheck.claims)) {
    return jsonResponse(
      403,
      {
        success: false,
        code:
          tokenCheck.claims?.firebase?.sign_in_provider && tokenCheck.claims.firebase.sign_in_provider !== 'anonymous'
            ? 'EMAIL_NOT_VERIFIED'
            : 'ANONYMOUS_NOT_ALLOWED',
        error:
          tokenCheck.claims?.firebase?.sign_in_provider && tokenCheck.claims.firebase.sign_in_provider !== 'anonymous'
            ? 'Debes verificar tu correo electrónico mediante el enlace enviado antes de operar con tu cuenta VEL.'
            : 'Las operaciones de cuenta VEL requieren una sesión autenticada con correo electrónico (no anónima).'
      },
      corsHeaders
    );
  }

  const checkDbCreds = deps.hasDbCredentials || hasFirebaseAdminCredentials;
  if (!checkDbCreds(env)) {
    const pending = getFirebaseAdminPendingConfigResponse(env);
    return jsonResponse(
      503,
      {
        success: false,
        pendingConfig: true,
        configReason: pending.configReason,
        missingVariables: pending.missingVariables,
        error: pending.error
      },
      corsHeaders
    );
  }

  const store = deps.getDeviceStore
    ? deps.getDeviceStore(env)
    : createFirestoreRestDeviceStore(createFirestoreRestClient(env), env.VEL_DB ?? env.D1_DEV_BINDING);
  const now = deps.nowProvider ? deps.nowProvider() : new Date();

  try {
    if (request.method === 'GET') {
      const [subscriber, linkedDevices, contractAccepted] = await Promise.all([
        store.getSubscriber ? store.getSubscriber(tokenCheck.uid) : Promise.resolve(null),
        store.listDevicesBySubscriptionUid
          ? store.listDevicesBySubscriptionUid(tokenCheck.uid)
          : Promise.resolve([]),
        store.hasAcceptedContract
          ? store.hasAcceptedContract(tokenCheck.uid, OFFICIAL_CONTRACT_VERSION)
          : Promise.resolve(false)
      ]);

      if (subscriber && store.deleteLegacyAccountEmails) {
        await store.deleteLegacyAccountEmails(tokenCheck.uid);
      }

      const evaluation = evaluateSubscriberAccess(subscriber, now);
      if (
        subscriber &&
        evaluation.shouldPersistEstado &&
        store.updateSubscriberStatus
      ) {
        try {
          await store.updateSubscriberStatus(tokenCheck.uid, {
            estado: evaluation.shouldPersistEstado,
            ultimaActualizacion: now.toISOString()
          });
        } catch {}
      }

      return jsonResponse(
        200,
        {
          success: true,
          registered: Boolean(subscriber),
          account: subscriber
            ? {
                uid: subscriber.uid,
                email: tokenCheck.email || '',
                estado: evaluation.estado,
                plan: subscriber.plan,
                venceEl: subscriber.venceEl,
                modalidadComercial: subscriber.modalidadComercial ?? 'manual_30d',
                altaCompletadaEl: subscriber.altaCompletadaEl ?? subscriber.fechaAlta ?? null,
                bajaSolicitadaEl: subscriber.bajaSolicitadaEl ?? null,
                contratoV12Aceptado: contractAccepted
              }
            : {
                uid: tokenCheck.uid,
                email: tokenCheck.email || '',
                estado: 'no_registrado',
                plan: null,
                venceEl: null,
                modalidadComercial: 'manual_30d',
                altaCompletadaEl: null,
                bajaSolicitadaEl: null,
                contratoV12Aceptado: contractAccepted
              },
          subscriptionStatus: {
            linked: Boolean(subscriber),
            active: evaluation.active,
            estado: evaluation.estado,
            venceEl: evaluation.venceEl,
            reason: evaluation.reason
          },
          devices: linkedDevices.map(toAccountDeviceSummary)
        },
        {
          ...corsHeaders,
          'Cache-Control': 'no-store'
        }
      );
    }

    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(
        400,
        {
          success: false,
          error: 'Cuerpo JSON inválido.'
        },
        corsHeaders
      );
    }

    const body = parsed.data || {};
    const action =
      request.method === 'DELETE' ? 'deactivate' : String(body.action || 'register').trim();

    if (action === 'register') {
      const outcome = await ensureSubscriberAccountAtomic(
        store,
        {
          uid: tokenCheck.uid,
          email: tokenCheck.email || ''
        },
        now
      );

      if (!outcome.ok || !outcome.subscriber) {
        return jsonResponse(
          outcome.statusCode,
          {
            success: false,
            code: outcome.code,
            error: outcome.reason
          },
          {
            ...corsHeaders,
            'Cache-Control': 'no-store'
          }
        );
      }

      const [linkedDevices, contractAccepted] = await Promise.all([
        store.listDevicesBySubscriptionUid
          ? store.listDevicesBySubscriptionUid(tokenCheck.uid)
          : Promise.resolve([]),
        store.hasAcceptedContract
          ? store.hasAcceptedContract(tokenCheck.uid, OFFICIAL_CONTRACT_VERSION)
          : Promise.resolve(false)
      ]);
      const evaluation = evaluateSubscriberAccess(outcome.subscriber, now);

      return jsonResponse(
        outcome.statusCode,
        {
          success: true,
          created: Boolean(outcome.created),
          alreadyExisted: Boolean(outcome.alreadyExisted),
          account: {
            uid: outcome.subscriber.uid,
            email: tokenCheck.email || '',
            estado: evaluation.estado,
            plan: outcome.subscriber.plan,
            venceEl: outcome.subscriber.venceEl,
            modalidadComercial: outcome.subscriber.modalidadComercial ?? 'manual_30d',
            altaCompletadaEl: outcome.subscriber.altaCompletadaEl ?? outcome.subscriber.fechaAlta ?? null,
            bajaSolicitadaEl: outcome.subscriber.bajaSolicitadaEl ?? null,
            contratoV12Aceptado: contractAccepted
          },
          subscriptionStatus: {
            linked: true,
            active: evaluation.active,
            estado: evaluation.estado,
            venceEl: evaluation.venceEl,
            reason: evaluation.reason
          },
          devices: linkedDevices.map(toAccountDeviceSummary)
        },
        {
          ...corsHeaders,
          'Cache-Control': 'no-store'
        }
      );
    }

    if (action === 'accept_contract') {
      if (body.accepted !== true && body.aceptado !== true) {
        return jsonResponse(
          400,
          {
            success: false,
            code: 'CONTRACT_ACCEPTANCE_REQUIRED',
            error: 'Debes aceptar expresamente los Términos y Condiciones de VEL para registrar la aceptación.'
          },
          corsHeaders
        );
      }

      const rawVersion = body.versionContrato ?? body.contractVersion ?? body.version;
      if (rawVersion !== undefined && rawVersion !== null && String(rawVersion).trim() !== '') {
        if (String(rawVersion).trim() !== OFFICIAL_CONTRACT_VERSION) {
          return jsonResponse(
            400,
            {
              success: false,
              code: 'CONTRACT_VERSION_MISMATCH',
              officialVersion: OFFICIAL_CONTRACT_VERSION,
              error: `La versión de contrato indicada no corresponde a la versión oficial vigente (${OFFICIAL_CONTRACT_VERSION}).`
            },
            {
              ...corsHeaders,
              'Cache-Control': 'no-store'
            }
          );
        }
      }

      const rawUrl = body.urlContrato ?? body.contractUrl;
      if (rawUrl !== undefined && rawUrl !== null && String(rawUrl).trim() !== '') {
        if (String(rawUrl).trim() !== OFFICIAL_CONTRACT_URL) {
          return jsonResponse(
            400,
            {
              success: false,
              code: 'CONTRACT_URL_MISMATCH',
              officialUrl: OFFICIAL_CONTRACT_URL,
              error: 'La URL de contrato indicada no corresponde al contrato oficial vigente de VEL.'
            },
            {
              ...corsHeaders,
              'Cache-Control': 'no-store'
            }
          );
        }
      }

      if (body.uid !== undefined && body.uid !== null && String(body.uid).trim() !== '') {
        if (String(body.uid).trim() !== tokenCheck.uid) {
          return jsonResponse(
            403,
            {
              success: false,
              code: 'UID_MISMATCH',
              error: 'El UID enviado no coincide con la sesión autenticada de Firebase.'
            },
            {
              ...corsHeaders,
              'Cache-Control': 'no-store'
            }
          );
        }
      }

      const existingSub = store.getSubscriber
        ? await store.getSubscriber(tokenCheck.uid)
        : null;
      if (existingSub?.estado === 'cancelado' && existingSub?.bajaSolicitadaEl) {
        return jsonResponse(
          403,
          {
            success: false,
            code: 'ACCOUNT_DEACTIVATED',
            error: 'Esta cuenta fue dada de baja previamente y no puede registrar nuevas aceptaciones.'
          },
          corsHeaders
        );
      }

      const recordContractFn =
        deps.recordContractAcceptance ||
        ((uid: string, ts: Date) => defaultRecordContractAcceptance(uid, ts, env));
      const contractResult = await recordContractFn(tokenCheck.uid, now, env);
      const acceptance = contractResult?.acceptance;

      if (
        !acceptance ||
        acceptance.uid !== tokenCheck.uid ||
        acceptance.versionContrato !== OFFICIAL_CONTRACT_VERSION ||
        acceptance.urlContrato !== OFFICIAL_CONTRACT_URL ||
        acceptance.aceptado !== true ||
        !resolveValidAcceptanceDateIso(acceptance.fechaAceptacion)
      ) {
        return jsonResponse(
          500,
          {
            success: false,
            code: 'CONTRACT_PERSISTENCE_UNCONFIRMED',
            error: 'No se pudo confirmar la persistencia válida de la aceptación del contrato.'
          },
          {
            ...corsHeaders,
            'Cache-Control': 'no-store'
          }
        );
      }

      return jsonResponse(
        contractResult.alreadyExisted ? 200 : 201,
        {
          success: true,
          accepted: true,
          alreadyExisted: contractResult.alreadyExisted,
          acceptance: {
            uid: acceptance.uid,
            versionContrato: OFFICIAL_CONTRACT_VERSION,
            urlContrato: OFFICIAL_CONTRACT_URL,
            aceptado: true,
            fechaAceptacion: acceptance.fechaAceptacion
          }
        },
        {
          ...corsHeaders,
          'Cache-Control': 'no-store'
        }
      );
    }

    if (action === 'deactivate' || action === 'baja') {
      const query = getQueryParams(request);
      const confirmText = String(body.confirmText || '').trim().toUpperCase();
      const confirmed =
        body.confirm === true ||
        confirmText === ACCOUNT_DELETION_CONFIRM_KEYWORD ||
        query.confirm === 'true';

      if (!confirmed) {
        return jsonResponse(
          400,
          {
            success: false,
            code: 'CONFIRMATION_REQUIRED',
            error: `Debes confirmar explícitamente la baja enviando confirmText="${ACCOUNT_DELETION_CONFIRM_KEYWORD}".`
          },
          corsHeaders
        );
      }

      const existingSub = store.getSubscriber
        ? await store.getSubscriber(tokenCheck.uid)
        : null;

      // If a previous attempt already confirmed Mercado Pago cancellation and
      // staged D1 as suspended, retry only the Firestore revocation/finalization.
      const deactivationAlreadyStaged =
        Boolean(existingSub?.bajaSolicitadaEl) &&
        (existingSub?.estado === 'suspendido' || existingSub?.estado === 'cancelado');
      let mpSubscriptionCancelled = deactivationAlreadyStaged && Boolean(existingSub?.mpPreapprovalId);
      if (existingSub?.mpPreapprovalId && !deactivationAlreadyStaged) {
        const cancelMpFn =
          deps.cancelMpPreapproval || ((id: string) => cancelPreapproval(id, env));
        const mpRes = await cancelMpFn(existingSub.mpPreapprovalId, env);
        if (!mpRes.success) {
          return jsonResponse(
            502,
            {
              success: false,
              code: 'MP_CANCELLATION_FAILED',
              error:
                mpRes.error ||
                'No se pudo confirmar la cancelación de la suscripción recurrente en Mercado Pago. La baja quedó detenida para evitar cobros futuros.'
            },
            corsHeaders
          );
        }
        mpSubscriptionCancelled = true;
      }

      const reason = String(body.reason || 'Baja de cuenta solicitada por el titular').trim();
      const deactivation = await deactivateAccountAndDevicesAtomic(
        store,
        tokenCheck.uid,
        reason,
        now
      );

      if (!deactivation.ok) {
        return jsonResponse(
          deactivation.statusCode,
          {
            success: false,
            code: deactivation.code,
            error: deactivation.reason
          },
          corsHeaders
        );
      }

      const deleteAuthFn =
        deps.deleteAuthUser || ((uid: string) => deleteFirebaseAuthUser(env, uid));
      const authDel = await deleteAuthFn(tokenCheck.uid, env);

      return jsonResponse(
        200,
        {
          success: true,
          accountDeactivated: true,
          mpSubscriptionCancelled,
          revokedDeviceIds: deactivation.revokedDeviceIds,
          revokedLinkIds: deactivation.revokedLinkIds,
          authAccountDeleted: authDel.deleted,
          authPropagationError: authDel.deleted ? null : authDel.error || null,
          localVaultNotice:
            'Las copias guardadas localmente en tu teléfono VEL CORE permanecen intactas bajo tu control y no fueron borradas automáticamente.'
        },
        {
          ...corsHeaders,
          'Cache-Control': 'no-store'
        }
      );
    }

    return jsonResponse(
      400,
      {
        success: false,
        error: 'Acción no reconocida para /api/account.'
      },
      corsHeaders
    );
  } catch (err: any) {
    return jsonResponse(
      500,
      {
        success: false,
        error: `Error procesando cuenta VEL: ${err?.message || err}`
      },
      corsHeaders
    );
  }
}

export const onRequest = async (context: CloudflarePagesContext): Promise<Response> => {
  return handleAccountRequest(context);
};
