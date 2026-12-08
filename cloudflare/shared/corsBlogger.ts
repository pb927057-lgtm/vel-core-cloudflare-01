import type { CloudflareEnv } from './types';

export const OFFICIAL_BLOGGER_ORIGIN = 'https://proyecto-vel.blogspot.com';
export const OFFICIAL_CLOUDFLARE_ORIGIN = 'https://vel-core-cloudflare-01.pb927057.workers.dev';

function normalizeStrictOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.includes('*')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.host) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Obtiene la lista estricta de orígenes externos autorizados de Blogger
 * y el mismo origen del portal VEL en Cloudflare Workers.
 * Nunca utiliza wildcard '*'.
 */
export function getAllowedBloggerOrigins(
  requestHost?: string,
  env: CloudflareEnv = {}
): string[] {
  const extra = env.BLOGGER_ORIGIN
    ? env.BLOGGER_ORIGIN.split(',')
        .map((o: string) => normalizeStrictOrigin(o))
        .filter((o: string | null): o is string => Boolean(o))
    : [];

  const samePortalOrigins: string[] = [OFFICIAL_CLOUDFLARE_ORIGIN];
  const envAppOrigin = normalizeStrictOrigin(env.APP_BASE_URL);
  if (envAppOrigin) {
    samePortalOrigins.push(envAppOrigin);
  }
  if (requestHost && requestHost.trim()) {
    const cleanHost = requestHost.trim().replace(/\/+$/, '');
    if (!cleanHost.includes('*')) {
      const protocol =
        cleanHost.includes('localhost') || cleanHost.startsWith('127.0.0.1') ? 'http' : 'https';
      const hostOrigin = normalizeStrictOrigin(`${protocol}://${cleanHost}`);
      if (hostOrigin) {
        samePortalOrigins.push(hostOrigin);
      }
    }
  }

  return Array.from(new Set([OFFICIAL_BLOGGER_ORIGIN, ...extra, ...samePortalOrigins]));
}

export function isOriginAllowedForBlogger(
  origin: string | undefined,
  requestHost?: string,
  env: CloudflareEnv = {}
): boolean {
  const normalized = normalizeStrictOrigin(origin);
  if (!normalized) return false;
  return getAllowedBloggerOrigins(requestHost, env).includes(normalized);
}

/**
 * Construye encabezados CORS exclusivamente para el origen de Blogger autorizado
 * o para el mismo origen del portal VEL en Cloudflare.
 */
export function buildBloggerCorsHeaders(
  origin: string | undefined,
  requestHost?: string,
  env: CloudflareEnv = {}
): Record<string, string> {
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Vary: 'Origin'
  };

  const normalized = normalizeStrictOrigin(origin);
  if (normalized && isOriginAllowedForBlogger(normalized, requestHost, env)) {
    return {
      ...baseHeaders,
      'Access-Control-Allow-Origin': normalized,
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400'
    };
  }

  return baseHeaders;
}
