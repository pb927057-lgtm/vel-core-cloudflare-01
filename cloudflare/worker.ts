import { onRequest as accountOnRequest } from '../functions/api/account';
import { onRequest as adminPricingOnRequest } from '../functions/api/admin-pricing';
import { onRequest as cancelSubscriptionOnRequest } from '../functions/api/cancel-subscription';
import { onRequest as createPreferenceOnRequest } from '../functions/api/create-preference';
import { onRequest as createSubscriptionOnRequest } from '../functions/api/create-subscription';
import { onRequest as deviceSessionOnRequest } from '../functions/api/device-session';
import { onRequest as downloadPackageOnRequest } from '../functions/api/download-package';
import { onRequest as getPricingOnRequest } from '../functions/api/get-pricing';
import { onRequest as mercadopagoWebhookOnRequest } from '../functions/api/mercadopago-webhook';
import { onRequest as pairingConfirmOnRequest } from '../functions/api/pairing-confirm';
import { onRequest as paymentWebhookOnRequest } from '../functions/api/payment-webhook';
import { onRequest as registerDeviceOnRequest } from '../functions/api/register-device';
import { onRequest as relayConfigOnRequest } from '../functions/api/relay-config';
import { onRequest as revokeDeviceOnRequest } from '../functions/api/revoke-device';
import { onRequest as verifyDeviceTokenOnRequest } from '../functions/api/verify-device-token';
import { jsonResponse } from './shared/http';
export { VelRelayDurableObject } from './relay/VelRelayDurableObject';
import type { CloudflareEnv, CloudflarePagesContext } from './shared/types';

export interface WorkerAssetsBinding {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface VelWorkerEnv {
  ASSETS?: WorkerAssetsBinding;
  VEL_RELAY?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  [key: string]: unknown;
}

export type PagesApiHandler = (context: CloudflarePagesContext) => Promise<Response>;

export const WORKER_API_ROUTES = new Map<string, PagesApiHandler>([
  ['/api/account', accountOnRequest],
  ['/api/admin-pricing', adminPricingOnRequest],
  ['/api/cancel-subscription', cancelSubscriptionOnRequest],
  ['/api/create-preference', createPreferenceOnRequest],
  ['/api/create-subscription', createSubscriptionOnRequest],
  ['/api/device-session', deviceSessionOnRequest],
  ['/api/download-package', downloadPackageOnRequest],
  ['/api/get-pricing', getPricingOnRequest],
  ['/api/mercadopago-webhook', mercadopagoWebhookOnRequest],
  ['/api/pairing-confirm', pairingConfirmOnRequest],
  ['/api/payment-webhook', paymentWebhookOnRequest],
  ['/api/register-device', registerDeviceOnRequest],
  ['/api/relay-config', relayConfigOnRequest],
  ['/api/revoke-device', revokeDeviceOnRequest],
  ['/api/verify-device-token', verifyDeviceTokenOnRequest]
]);

function normalizeApiPath(pathname: string): string {
  if (pathname.length > 1) {
    return pathname.replace(/\/+$/, '');
  }
  return pathname;
}

function toCloudflareEnv(env: VelWorkerEnv): CloudflareEnv {
  const stringEnv: CloudflareEnv = {};
  if (!env || typeof env !== 'object') {
    return stringEnv;
  }

  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      stringEnv[key] = value;
    }
  }
  return stringEnv;
}

export default {
  async fetch(request: Request, env: VelWorkerEnv = {}): Promise<Response> {
    const url = new URL(request.url);
    const normalizedPath = normalizeApiPath(url.pathname);

    if (normalizedPath === '/api/relay') {
      // Safe rollout gate: keep the Durable relay disabled until an operator
      // explicitly enables it after confirming the Cloudflare deployment and completing
      // the controlled two-device runtime checks in cloudflare/relay/DEPLOY_AND_TEST.md.
      if (env.VEL_DURABLE_RELAY_ENABLED !== 'true') {
        return jsonResponse(503, {
          success: false,
          error: 'El relay Durable Objects aún no está habilitado.',
          code: 'DURABLE_RELAY_NOT_READY'
        }, { 'Cache-Control': 'no-store' });
      }
      if (!env.VEL_RELAY) {
        return jsonResponse(503, {
          success: false,
          error: 'Durable Object VEL_RELAY no está configurado.',
          code: 'DURABLE_RELAY_NOT_CONFIGURED'
        }, { 'Cache-Control': 'no-store' });
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return jsonResponse(426, { success: false, error: 'Se requiere conexión WebSocket.' }, {
          Upgrade: 'websocket', 'Cache-Control': 'no-store'
        });
      }
      const shard = url.searchParams.get('shard') || '';
      if (!/^[a-f0-9]{64}$/i.test(shard)) {
        return jsonResponse(400, {
          success: false,
          error: 'Falta el identificador técnico de cuenta para distribuir la conexión.',
          code: 'SUBSCRIPTION_SHARD_REQUIRED'
        }, { 'Cache-Control': 'no-store' });
      }
      const id = env.VEL_RELAY.idFromName('vel-subscription-v1:' + shard.toLowerCase());
      return env.VEL_RELAY.get(id).fetch(request);
    }

    if (normalizedPath === '/share-target') {
      if (request.method === 'POST') {
        return jsonResponse(
          405,
          {
            success: false,
            error: 'La recepción compartida requiere el Service Worker local de VEL.',
            code: 'SHARE_TARGET_REQUIRES_LOCAL_SW'
          },
          { 'Cache-Control': 'no-store' }
        );
      }
      if (request.method === 'GET') {
        return Response.redirect(
          new URL('/?vel_share_error=local_sw_required', url.origin).toString(),
          302
        );
      }
    }

    if (normalizedPath === '/api' || normalizedPath.startsWith('/api/')) {
      const handler = WORKER_API_ROUTES.get(normalizedPath);
      if (!handler) {
        return jsonResponse(
          404,
          {
            success: false,
            error: `Ruta de API no encontrada: ${normalizedPath}`
          },
          { 'Cache-Control': 'no-store' }
        );
      }

      try {
        return await handler({
          request,
          env: toCloudflareEnv(env),
          params: {}
        });
      } catch (err: any) {
        return jsonResponse(
          500,
          {
            success: false,
            error: err?.message || 'Error interno ejecutando endpoint de VEL en Cloudflare Worker.'
          },
          { 'Cache-Control': 'no-store' }
        );
      }
    }

    if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse(
      500,
      {
        success: false,
        error: 'Binding ASSETS no configurado en el Worker.'
      },
      { 'Cache-Control': 'no-store' }
    );
  }
};
