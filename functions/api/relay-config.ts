import { jsonResponse } from '../../cloudflare/shared/http';
import type { CloudflarePagesContext } from '../../cloudflare/shared/types';

/**
 * The relay endpoint is derived from the same Worker origin that serves the PWA.
 * Render/legacy relay environment variables are intentionally ignored.
 * The endpoint is advertised only after the Durable Object relay is explicitly enabled.
 */
export async function handleRelayConfig(context: CloudflarePagesContext): Promise<Response> {
  const { request, env = {} } = context;

  if (request.method !== 'GET') {
    return jsonResponse(405, {
      configured: false,
      wssUrl: null,
      error: 'Método no permitido. Utilizar GET.'
    }, { 'Cache-Control': 'no-store' });
  }

  if (env.VEL_DURABLE_RELAY_ENABLED !== 'true') {
    return jsonResponse(
      200,
      {
        configured: false,
        wssUrl: null,
        source: 'cloudflare_durable_object',
        code: 'DURABLE_RELAY_NOT_READY',
        message: 'El relay propio de Cloudflare todavía no está habilitado. No se utiliza un relay externo.'
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  const requestUrl = new URL(request.url);
  if (requestUrl.protocol !== 'https:' || !requestUrl.hostname) {
    return jsonResponse(
      503,
      {
        configured: false,
        wssUrl: null,
        source: 'cloudflare_durable_object',
        code: 'INVALID_WORKER_ORIGIN',
        message: 'No se pudo determinar un origen HTTPS válido para el relay de Cloudflare.'
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  return jsonResponse(
    200,
    {
      configured: true,
      wssUrl: `wss://${requestUrl.host}/api/relay`,
      source: 'cloudflare_durable_object'
    },
    { 'Cache-Control': 'no-store' }
  );
}

export const onRequest = async (context: CloudflarePagesContext): Promise<Response> => {
  return handleRelayConfig(context);
};
