import {
  createFirestoreRestClient,
  FirestoreRestClient,
  hasFirebaseAdminCredentials
} from './firebaseRest';
import type { CloudflareEnv, PricingConfig, PricingHistoryEntry } from './types';

const PRICING_DOC_PATH = 'configuracion_comercial/precios';
const PRICING_PARENT_DOC_PATH = 'configuracion_comercial/precios';
const PRICING_HISTORY_COLLECTION = 'configuracion_comercial/precios/historial';

interface D1PricingRow {
  singleton_id?: number;
  amount: number | string;
  currency: string;
  periodicity?: string;
  updated_at: string;
  updated_by?: string | null;
  change_reason?: string | null;
}

interface D1PricingHistoryRow extends D1PricingRow {
  id: string;
  timestamp?: string;
}

/**
 * A D1 binding is authoritative whenever it is present. In particular, a broken
 * D1 binding must never silently fall back to production Firestore.
 */
export function hasD1PricingBinding(env: CloudflareEnv = {}): boolean {
  return env.VEL_DB !== undefined || env.D1_DEV_BINDING !== undefined;
}

/** Development D1 databases remain read-only until explicitly promoted. */
export function isD1PricingReadOnly(env: CloudflareEnv = {}): boolean {
  const flag = String(env.VEL_COMMERCIAL_D1_READ_ONLY ?? '').trim().toLowerCase();
  return flag === 'true' || env.D1_DEV_BINDING !== undefined;
}

function getD1PricingDatabase(env: CloudflareEnv) {
  const db = env.VEL_DB ?? env.D1_DEV_BINDING;
  if (!db || typeof db.prepare !== 'function') {
    throw new PricingUnavailableError(
      'El binding D1 de tarifas está presente pero no es válido.',
      'd1_error'
    );
  }
  return db;
}

function mapD1PricingRow(row: D1PricingRow): PricingConfig {
  const monto = Number(row.amount);
  const moneda = typeof row.currency === 'string' ? row.currency.trim().toUpperCase() : '';
  if (!Number.isFinite(monto) || monto <= 0 || !isValidCurrencyCode(moneda)) {
    throw new PricingUnavailableError(
      'La tarifa registrada en D1 es inválida o está incompleta.',
      'invalid_config'
    );
  }
  return {
    monto,
    moneda,
    periodicidad: 'mensual',
    actualizadoEl: row.updated_at || new Date().toISOString(),
    actualizadoPor: row.updated_by || 'administrador',
    motivoCambio: row.change_reason || undefined
  };
}

export const DEFAULT_PRICING: PricingConfig = {
  monto: 4500,
  moneda: 'ARS',
  periodicidad: 'mensual',
  actualizadoEl: '2026-11-12T00:00:00.000Z',
  actualizadoPor: 'sistema_inicial'
};

export type PricingUnavailableReason = 'firestore_error' | 'd1_error' | 'not_configured' | 'invalid_config';

export class PricingUnavailableError extends Error {
  public readonly code = 'PRICING_UNAVAILABLE';
  public readonly retryable = true;

  constructor(
    message: string,
    public readonly reason: PricingUnavailableReason = 'firestore_error',
    public readonly causeError?: unknown
  ) {
    super(message);
    this.name = 'PricingUnavailableError';
  }
}

export function isValidCurrencyCode(currency: string): boolean {
  return /^[A-Z]{3}$/.test(currency.trim().toUpperCase());
}

export async function getCurrentPricing(
  env: CloudflareEnv = {},
  clientOverride?: FirestoreRestClient
): Promise<PricingConfig> {
  if (hasD1PricingBinding(env)) {
    try {
      const db = getD1PricingDatabase(env);
      const row = await db
        .prepare(
          'SELECT amount, currency, periodicity, updated_at, updated_by, change_reason FROM commercial_pricing WHERE singleton_id = 1 LIMIT 1'
        )
        .first<D1PricingRow>();
      if (!row) {
        throw new PricingUnavailableError(
          'No existe una tarifa vigente inicializada en la base D1 de desarrollo.',
          'not_configured'
        );
      }
      return mapD1PricingRow(row);
    } catch (err: any) {
      if (err instanceof PricingUnavailableError) throw err;
      throw new PricingUnavailableError(
        `No se pudo consultar la tarifa vigente en D1: ${err?.message || err}`,
        'd1_error',
        err
      );
    }
  }

  if (!clientOverride && !hasFirebaseAdminCredentials(env)) {
    throw new PricingUnavailableError(
      'Credenciales de servidor Firebase no configuradas en Cloudflare para consultar la tarifa vigente.',
      'not_configured'
    );
  }

  let data: Partial<PricingConfig> | null;
  try {
    const client = clientOverride || createFirestoreRestClient(env);
    data = await client.getDocument<Partial<PricingConfig>>(PRICING_DOC_PATH);
  } catch (err: any) {
    throw new PricingUnavailableError(
      `No se pudo consultar la tarifa vigente en Firestore (${PRICING_DOC_PATH}): ${err?.message || err}`,
      'firestore_error',
      err
    );
  }

  if (!data) {
    throw new PricingUnavailableError(
      `No existe configuración de tarifa vigente en Firestore (${PRICING_DOC_PATH}).`,
      'not_configured'
    );
  }

  const monto = Number(data?.monto);
  const moneda = typeof data?.moneda === 'string' ? data.moneda.trim().toUpperCase() : '';

  if (!Number.isFinite(monto) || monto <= 0 || !isValidCurrencyCode(moneda)) {
    throw new PricingUnavailableError(
      `La tarifa vigente registrada en Firestore (${PRICING_DOC_PATH}) es inválida o está incompleta.`,
      'invalid_config'
    );
  }

  return {
    monto,
    moneda,
    periodicidad: 'mensual',
    actualizadoEl: data?.actualizadoEl || new Date().toISOString(),
    actualizadoPor: data?.actualizadoPor || 'administrador',
    motivoCambio: data?.motivoCambio
  };
}

export async function initializePricing(
  montoInicial: number,
  monedaInicial: string,
  adminEmail: string,
  motivoCambio?: string,
  env: CloudflareEnv = {},
  clientOverride?: FirestoreRestClient
): Promise<{ created: boolean; alreadyInitialized: boolean; pricing: PricingConfig }> {
  const monto = Number(montoInicial);
  const moneda = String(monedaInicial || '').toUpperCase().trim();

  if (!Number.isFinite(monto) || monto <= 0) {
    throw new Error('El monto inicial debe ser un número finito mayor a 0.');
  }
  if (!isValidCurrencyCode(moneda)) {
    throw new Error('La moneda inicial debe ser un código ISO de 3 letras válido (ej. ARS).');
  }

  if (hasD1PricingBinding(env)) {
    if (isD1PricingReadOnly(env)) {
      throw new Error('Las escrituras comerciales están deshabilitadas en el entorno D1 de desarrollo.');
    }
    const db = getD1PricingDatabase(env);
    const existingRow = await db.prepare(
      'SELECT amount, currency, periodicity, updated_at, updated_by, change_reason FROM commercial_pricing WHERE singleton_id = 1 LIMIT 1'
    ).first<D1PricingRow>();
    if (existingRow) {
      return {
        created: false,
        alreadyInitialized: true,
        pricing: mapD1PricingRow(existingRow)
      };
    }

    const nowIso = new Date().toISOString();
    const historyId = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const initialConfig: PricingConfig = {
      monto,
      moneda,
      periodicidad: 'mensual',
      actualizadoEl: nowIso,
      actualizadoPor: adminEmail,
      motivoCambio: motivoCambio || 'Inicialización comercial de tarifa vigente'
    };
    const results = await db.batch([
      db.prepare(`
        INSERT INTO commercial_pricing
          (singleton_id, amount, currency, periodicity, updated_at, updated_by, change_reason)
        VALUES (1, ?, ?, 'mensual', ?, ?, ?)
        ON CONFLICT(singleton_id) DO NOTHING
      `).bind(monto, moneda, nowIso, adminEmail, initialConfig.motivoCambio),
      db.prepare(`
        INSERT INTO commercial_pricing_history
          (id, amount, currency, periodicity, updated_at, updated_by, change_reason, timestamp)
        SELECT ?, amount, currency, periodicity, updated_at, updated_by, change_reason, ?
        FROM commercial_pricing
        WHERE singleton_id = 1 AND updated_at = ? AND updated_by = ?
      `).bind(historyId, nowIso, nowIso, adminEmail)
    ]);
    const changes = (results?.[0] as any)?.meta?.changes;
    if (changes === 0) {
      const winner = await db.prepare(
        'SELECT amount, currency, periodicity, updated_at, updated_by, change_reason FROM commercial_pricing WHERE singleton_id = 1 LIMIT 1'
      ).first<D1PricingRow>();
      if (!winner) throw new Error('No se pudo inicializar la tarifa comercial en D1.');
      return { created: false, alreadyInitialized: true, pricing: mapD1PricingRow(winner) };
    }
    return { created: true, alreadyInitialized: false, pricing: initialConfig };
  }

  const client = clientOverride || createFirestoreRestClient(env);
  const nowIso = new Date().toISOString();

  return client.runTransaction(async (tx) => {
    const existing = await tx.getDocument<Partial<PricingConfig>>(PRICING_DOC_PATH);

    if (existing) {
      const existingMonto = Number(existing.monto);
      const existingMoneda =
        typeof existing.moneda === 'string' ? existing.moneda.trim().toUpperCase() : '';

      if (Number.isFinite(existingMonto) && existingMonto > 0 && isValidCurrencyCode(existingMoneda)) {
        return {
          created: false,
          alreadyInitialized: true,
          pricing: {
            monto: existingMonto,
            moneda: existingMoneda,
            periodicidad: 'mensual',
            actualizadoEl: existing.actualizadoEl || nowIso,
            actualizadoPor: existing.actualizadoPor || 'administrador',
            motivoCambio: existing.motivoCambio
          }
        };
      }
    }

    const initialConfig: PricingConfig = {
      monto,
      moneda,
      periodicidad: 'mensual',
      actualizadoEl: nowIso,
      actualizadoPor: adminEmail,
      motivoCambio: motivoCambio || 'Inicialización comercial de tarifa vigente'
    };

    const historyId = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    tx.setDocument(PRICING_DOC_PATH, initialConfig, false);
    tx.createDocument(`${PRICING_HISTORY_COLLECTION}/${historyId}`, {
      ...initialConfig,
      timestamp: nowIso
    });

    return {
      created: true,
      alreadyInitialized: false,
      pricing: initialConfig
    };
  });
}

export async function updatePricing(
  nuevoMonto: number,
  nuevaMoneda: string,
  adminEmail: string,
  motivoCambio?: string,
  env: CloudflareEnv = {},
  clientOverride?: FirestoreRestClient
): Promise<PricingConfig> {
  const monto = Number(nuevoMonto);
  const moneda = String(nuevaMoneda || '').toUpperCase().trim();
  if (!Number.isFinite(monto) || monto <= 0) {
    throw new Error('El monto mensual debe ser un número finito mayor a 0.');
  }
  if (!isValidCurrencyCode(moneda)) {
    throw new Error('La moneda debe ser un código ISO de 3 letras válido (ej. ARS).');
  }

  if (hasD1PricingBinding(env)) {
    if (isD1PricingReadOnly(env)) {
      throw new Error('Las escrituras comerciales están deshabilitadas en el entorno D1 de desarrollo.');
    }
    const db = getD1PricingDatabase(env);
    const existing = await db.prepare(
      'SELECT singleton_id FROM commercial_pricing WHERE singleton_id = 1 LIMIT 1'
    ).first<{ singleton_id: number }>();
    if (!existing) {
      throw new PricingUnavailableError(
        'La tarifa D1 todavía no fue inicializada por un administrador.',
        'not_configured'
      );
    }

    const nowIso = new Date().toISOString();
    const historyId = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const reason = motivoCambio || 'Actualización comercial de tarifa';
    const results = await db.batch([
      db.prepare(`
        UPDATE commercial_pricing
        SET amount = ?, currency = ?, updated_at = ?, updated_by = ?, change_reason = ?
        WHERE singleton_id = 1
      `).bind(monto, moneda, nowIso, adminEmail, reason),
      db.prepare(`
        INSERT INTO commercial_pricing_history
          (id, amount, currency, periodicity, updated_at, updated_by, change_reason, timestamp)
        SELECT ?, amount, currency, periodicity, updated_at, updated_by, change_reason, ?
        FROM commercial_pricing
        WHERE singleton_id = 1 AND updated_at = ? AND updated_by = ? AND change_reason = ?
      `).bind(historyId, nowIso, nowIso, adminEmail, reason)
    ]);
    const changes = (results?.[0] as any)?.meta?.changes;
    if (changes === 0) {
      throw new PricingUnavailableError(
        'No se pudo confirmar la actualización de la tarifa en D1.',
        'd1_error'
      );
    }
    return {
      monto,
      moneda,
      periodicidad: 'mensual',
      actualizadoEl: nowIso,
      actualizadoPor: adminEmail,
      motivoCambio: reason
    };
  }

  const client = clientOverride || createFirestoreRestClient(env);
  const nowIso = new Date().toISOString();

  const newConfig: PricingConfig = {
    monto,
    moneda,
    periodicidad: 'mensual',
    actualizadoEl: nowIso,
    actualizadoPor: adminEmail,
    motivoCambio: motivoCambio || 'Actualización comercial de tarifa'
  };

  await client.setDocument(PRICING_DOC_PATH, newConfig, true);
  await client.addDocument(PRICING_HISTORY_COLLECTION, {
    ...newConfig,
    timestamp: nowIso
  });

  return newConfig;
}

export async function getPricingHistory(
  limitCount: number = 20,
  env: CloudflareEnv = {},
  clientOverride?: FirestoreRestClient
): Promise<PricingHistoryEntry[]> {
  try {
    if (hasD1PricingBinding(env)) {
      const db = getD1PricingDatabase(env);
      const result = await db
        .prepare(
          'SELECT id, amount, currency, periodicity, updated_at, updated_by, change_reason, timestamp FROM commercial_pricing_history ORDER BY updated_at DESC LIMIT ?'
        )
        .bind(Math.max(1, Math.min(100, Math.floor(limitCount))))
        .all<D1PricingHistoryRow>();
      return (result.results || []).map((row) => ({
        id: row.id,
        ...mapD1PricingRow(row)
      }));
    }

    if (!clientOverride && !hasFirebaseAdminCredentials(env)) {
      return [];
    }
    const client = clientOverride || createFirestoreRestClient(env);
    const rows = await client.runQuery<PricingConfig>(PRICING_PARENT_DOC_PATH, {
      from: [{ collectionId: 'historial' }],
      orderBy: [{ field: { fieldPath: 'actualizadoEl' }, direction: 'DESCENDING' }],
      limit: limitCount
    });

    return rows.map((row) => ({
      id: row.id,
      ...row.data
    }));
  } catch (err) {
    console.warn('Error al leer historial de precios:', err);
    return [];
  }
}
