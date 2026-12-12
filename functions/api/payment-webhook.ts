import {
  createFirestoreRestClient,
  getFirebaseAdminPendingConfigResponse,
  hasFirebaseAdminCredentials
} from '../../cloudflare/shared/firebaseRest';
import { getQueryParams, jsonResponse, parseJsonBody } from '../../cloudflare/shared/http';
import {
  getMerchantOrder,
  getPayment,
  MercadoPagoMerchantOrder,
  verifyMpWebhookSignature,
  VerifyWebhookSignatureOptions
} from '../../cloudflare/shared/mercadopago';
import {
  createFirestoreRestPaymentStore,
  PaymentTransactionStore,
  processVerifiedPaymentAtomic,
  VerifiedMercadoPagoPayment
} from '../../cloudflare/shared/paymentRenewalService';
import { createD1PaymentTransactionStore } from '../../cloudflare/shared/d1CommercialStore';
import { getCurrentPricing, PricingUnavailableError } from '../../cloudflare/shared/pricingService';
import type { CloudflareEnv, CloudflarePagesContext, PricingConfig } from '../../cloudflare/shared/types';

export interface PaymentWebhookDeps {
  verifySignature?: (
    xSignatureHeader: string | undefined,
    xRequestIdHeader: string | undefined,
    dataId: string | undefined,
    options?: VerifyWebhookSignatureOptions,
    env?: CloudflareEnv
  ) => Promise<{ isValid: boolean; pendingConfig?: boolean; reason?: string }> | {
    isValid: boolean;
    pendingConfig?: boolean;
    reason?: string;
  };
  fetchPayment?: (
    paymentId: string,
    env?: CloudflareEnv
  ) => Promise<{ success: boolean; pendingConfig?: boolean; httpStatus?: number; data?: any; error?: string }>;
  fetchMerchantOrder?: (
    orderId: string,
    env?: CloudflareEnv
  ) => Promise<{
    success: boolean;
    pendingConfig?: boolean;
    httpStatus?: number;
    data?: MercadoPagoMerchantOrder;
    error?: string;
  }>;
  getPricing?: (env?: CloudflareEnv) => Promise<PricingConfig>;
  hasDbCredentials?: (env?: CloudflareEnv) => boolean;
  getPaymentStore?: (env: CloudflareEnv) => PaymentTransactionStore;
  nowProvider?: () => Date;
}

export async function handlePaymentWebhook(
  context: CloudflarePagesContext,
  deps: PaymentWebhookDeps = {}
): Promise<Response> {
  const { request, env = {} } = context;

  if (request.method !== 'POST') {
    return jsonResponse(405, {
      error: 'Método no permitido. Utilizar POST para webhooks.'
    });
  }

  const parsed = await parseJsonBody(request);
  const body = parsed.ok ? parsed.data : {};
  const queryParams = getQueryParams(request);

  const dataId = String(
    queryParams['data.id'] || body?.data?.id || queryParams.id || body?.id || ''
  ).trim();
  const notificationType = String(
    body?.type || queryParams?.type || body?.topic || queryParams?.topic || ''
  )
    .toLowerCase()
    .trim();

  if (notificationType !== 'payment') {
    return jsonResponse(200, {
      received: true,
      ignored: true,
      grantedDays: 0,
      reason: `Notificación de tipo '${notificationType || 'desconocido'}' ignorada (solo se procesan notificaciones 'payment').`
    });
  }

  if (!dataId) {
    return jsonResponse(400, {
      error: 'Notificación payment sin identificador de pago (data.id).'
    });
  }

  const now = deps.nowProvider ? deps.nowProvider() : new Date();
  const xSignature = request.headers.get('x-signature') ?? undefined;
  const xRequestId = request.headers.get('x-request-id') ?? undefined;

  const verifySigFn =
    deps.verifySignature ||
    ((sig?: string, reqId?: string, id?: string, opts?: VerifyWebhookSignatureOptions) =>
      verifyMpWebhookSignature(sig, reqId, id, env, opts));

  const sigCheck = await verifySigFn(xSignature, xRequestId, dataId, { nowMs: now.getTime() }, env);

  if (!sigCheck.isValid) {
    if (sigCheck.pendingConfig) {
      return jsonResponse(503, {
        pendingConfig: true,
        missingVariables: ['MP_WEBHOOK_SECRET'],
        error: sigCheck.reason
      });
    }

    return jsonResponse(401, {
      error: sigCheck.reason || 'Firma de webhook inválida.'
    });
  }

  const d1Db = env.VEL_DB ?? env.D1_DEV_BINDING;
  const hasD1CommercialStore = Boolean(d1Db);
  const checkDbCreds = deps.hasDbCredentials || hasFirebaseAdminCredentials;
  if (!hasD1CommercialStore && !deps.getPaymentStore && !checkDbCreds(env)) {
    const pending = getFirebaseAdminPendingConfigResponse(env);
    return jsonResponse(503, {
      pendingConfig: true,
      configReason: pending.configReason,
      missingVariables: pending.missingVariables,
      error: pending.error
    });
  }

  const fetchPaymentFn = deps.fetchPayment || ((pid: string) => getPayment(pid, env));
  const mpPayment = await fetchPaymentFn(dataId, env);

  if (!mpPayment.success || !mpPayment.data) {
    if (mpPayment.pendingConfig) {
      return jsonResponse(503, {
        pendingConfig: true,
        missingVariables: ['MP_ACCESS_TOKEN'],
        error: mpPayment.error || 'MP_ACCESS_TOKEN pendiente de configuración en Cloudflare.'
      });
    }

    if (body?.live_mode === false && mpPayment.httpStatus === 404) {
      return jsonResponse(200, {
        received: true,
        processed: false,
        ignored: true,
        simulated: true,
        grantedDays: 0,
        paymentId: dataId,
        httpStatus: 404,
        reason:
          'Notificación simulada de Mercado Pago (live_mode=false) cuyo pago no existe en la API (HTTP 404). Ignorada sin acreditar días ni modificar Firestore.'
      });
    }

    return jsonResponse(502, {
      error: mpPayment.error || 'No se pudo verificar el pago en la API de Mercado Pago.'
    });
  }

  const paymentData = mpPayment.data as VerifiedMercadoPagoPayment;
  const orderIdRaw = paymentData?.order?.id;
  const orderId = orderIdRaw !== undefined && orderIdRaw !== null ? String(orderIdRaw).trim() : '';
  const paymentStatusLower = String(paymentData?.status || '').toLowerCase().trim();
  const paymentStatusDetailLower = String(paymentData?.status_detail || '').toLowerCase().trim();
  const isReversalCandidate =
    paymentStatusLower === 'refunded' ||
    paymentStatusLower === 'charged_back' ||
    paymentStatusLower === 'cancelled' ||
    paymentStatusDetailLower === 'partially_refunded' ||
    Number(paymentData?.transaction_amount_refunded ?? 0) > 0;

  let resolvedPreferenceId: string | null = null;

  if (!paymentData?.preapproval_id && orderId && (paymentStatusLower === 'approved' || isReversalCandidate)) {
    const fetchOrderFn =
      deps.fetchMerchantOrder || ((oid: string) => getMerchantOrder(oid, env));
    const orderRes = await fetchOrderFn(orderId, env);

    if (!orderRes.success || !orderRes.data) {
      if (orderRes.pendingConfig) {
        return jsonResponse(503, {
          pendingConfig: true,
          missingVariables: ['MP_ACCESS_TOKEN'],
          error: orderRes.error || 'MP_ACCESS_TOKEN pendiente de configuración en Cloudflare.'
        });
      }

      return jsonResponse(502, {
        received: true,
        processed: false,
        retryable: true,
        grantedDays: 0,
        error:
          orderRes.error ||
          'No se pudo verificar la Merchant Order asociada al pago en la API de Mercado Pago.'
      });
    }

    const merchantOrder = orderRes.data;
    const paymentExtRef = String(paymentData.external_reference || '').trim();
    const orderExtRef = String(merchantOrder.external_reference || '').trim();
    if (orderExtRef && paymentExtRef && orderExtRef !== paymentExtRef) {
      return jsonResponse(422, {
        received: true,
        processed: false,
        grantedDays: 0,
        reason: `Inconsistencia entre external_reference del pago (${paymentExtRef}) y la Merchant Order (${orderExtRef}).`
      });
    }

    const paymentIdStr = String(paymentData.id || '').trim();
    const orderPayments = Array.isArray(merchantOrder.payments) ? merchantOrder.payments : null;
    if (
      !orderPayments ||
      !orderPayments.some((item) => item && String(item.id ?? '').trim() === paymentIdStr)
    ) {
      return jsonResponse(422, {
        received: true,
        processed: false,
        grantedDays: 0,
        reason: `El pago ${paymentIdStr} no figura asociado dentro de la Merchant Order ${orderId}.`
      });
    }

    const orderPrefId = String(merchantOrder.preference_id || '').trim();
    if (orderPrefId) {
      resolvedPreferenceId = orderPrefId;
    }
  }

  try {
    const getPricingFn = deps.getPricing || (() => getCurrentPricing(env));
    const expectedPricing = await getPricingFn(env);

    const firestoreClient = deps.getPaymentStore || hasD1CommercialStore
      ? null
      : createFirestoreRestClient(env);
    const store = deps.getPaymentStore
      ? deps.getPaymentStore(env)
      : hasD1CommercialStore
        ? createD1PaymentTransactionStore(d1Db!)
        : createFirestoreRestPaymentStore(firestoreClient!);

    const outcome = await processVerifiedPaymentAtomic(
      store,
      paymentData,
      expectedPricing,
      now,
      { resolvedPreferenceId }
    );

    if (!outcome.ok) {
      return jsonResponse(422, {
        received: true,
        processed: false,
        grantedDays: 0,
        reason: outcome.reason
      });
    }

    if (firestoreClient && outcome.uid) {
      try {
        const cleanupTasks = [
          firestoreClient.deleteDocumentFields(`suscriptores/${outcome.uid}`, ['email'])
        ];
        if (outcome.preferenceId) {
          cleanupTasks.push(
            firestoreClient.deleteDocumentFields(
              `preferencias_pago/${outcome.preferenceId}`,
              ['email']
            )
          );
        }
        await Promise.all(cleanupTasks);
      } catch (cleanupError: any) {
        return jsonResponse(503, {
          received: true,
          processed: false,
          retryable: true,
          grantedDays: 0,
          error:
            cleanupError?.message ||
            'No se pudo completar la limpieza de datos personales de la cuenta. Mercado Pago podrá reintentar la notificación.'
        });
      }
    }

    return jsonResponse(200, {
      received: true,
      processed: !outcome.ignored,
      ignored: Boolean(outcome.ignored),
      reverted: Boolean(outcome.reverted),
      duplicate: Boolean(outcome.duplicate),
      grantedDays: outcome.grantedDays,
      paymentId: outcome.paymentId,
      paymentStatus: outcome.paymentStatus,
      uid: outcome.uid,
      estado: outcome.newEstado,
      venceEl: outcome.newVenceEl,
      preferenceId: outcome.preferenceId ?? null,
      reason: outcome.reason
    });
  } catch (err: any) {
    console.error('Error en payment-webhook:', err);

    if (
      err instanceof PricingUnavailableError ||
      err?.name === 'PricingUnavailableError' ||
      err?.code === 'PRICING_UNAVAILABLE'
    ) {
      return jsonResponse(503, {
        received: true,
        processed: false,
        retryable: true,
        grantedDays: 0,
        error:
          err?.message ||
          'No se pudo determinar la tarifa comercial vigente. Notificación diferida para reintento.'
      });
    }

    return jsonResponse(500, {
      received: true,
      processed: false,
      retryable: true,
      grantedDays: 0,
      error: `Error interno procesando notificación de pago: ${err?.message || err}`
    });
  }
}

export const onRequest = async (context: CloudflarePagesContext): Promise<Response> => {
  return handlePaymentWebhook(context);
};
