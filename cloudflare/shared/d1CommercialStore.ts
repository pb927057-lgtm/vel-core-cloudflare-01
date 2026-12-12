import type {
  D1DatabaseBinding,
  D1PreparedStatementBinding,
  PagoProcesadoRecord,
  PreferenciaPagoRecord,
  SuscriptorAdminRecord,
  WebhookEventRecord
} from './types';
import type {
  AtomicRenewalContext,
  PaymentTransactionStore
} from './paymentRenewalService';

type D1Row = Record<string, unknown>;

const SUBSCRIBER_COLUMNS: Record<string, string> = {
  estado: 'status',
  plan: 'plan',
  fechaAlta: 'fecha_alta',
  venceEl: 'vence_el',
  modalidadComercial: 'modalidad_comercial',
  mpPreapprovalId: 'mp_preapproval_id',
  mpPreferenceId: 'mp_preference_id',
  mpExternalReference: 'mp_external_reference',
  mpPayerId: 'mp_payer_id',
  ultimoPagoId: 'ultimo_pago_id',
  ultimaTarifaConsultada: 'ultima_tarifa_consultada',
  ultimaSolicitudPagoEl: 'ultima_solicitud_pago_el',
  fechaUltimoPago: 'fecha_ultimo_pago',
  fechaProximoPago: 'fecha_proximo_pago',
  fechaInicioGracia: 'fecha_inicio_gracia',
  precioContratado: 'precio_contratado',
  moneda: 'moneda',
  canceladoEl: 'cancelado_el',
  bajaSolicitadaEl: 'baja_solicitada_el',
  altaCompletadaEl: 'alta_completada_el',
  ultimoReembolsoEl: 'ultimo_reembolso_el',
  ultimoMotivoReversion: 'ultimo_motivo_reversion',
  ultimaActualizacion: 'ultima_actualizacion'
};

const PAYMENT_COLUMNS: Record<string, string> = {
  status: 'status',
  reverted: 'reverted',
  revertReason: 'revert_reason',
  revertedAt: 'reverted_at',
  transactionAmountRefunded: 'transaction_amount_refunded',
  netAmount: 'net_amount',
  grantedDays: 'granted_days',
  paymentMethodId: 'payment_method_id',
  paymentTypeId: 'payment_type_id',
  transactionAmount: 'transaction_amount',
  currencyId: 'currency_id',
  dateApproved: 'date_approved',
  appliedAt: 'applied_at',
  previousVenceEl: 'previous_vence_el',
  newVenceEl: 'new_vence_el',
  processedAt: 'processed_at'
};

function mapSubscriber(row: D1Row | null): SuscriptorAdminRecord | null {
  if (!row) return null;
  return {
    uid: String(row.uid),
    estado: String(row.status) as SuscriptorAdminRecord['estado'],
    plan: row.plan == null ? null : String(row.plan),
    fechaAlta: row.fecha_alta ?? null,
    venceEl: row.vence_el == null ? null : String(row.vence_el),
    modalidadComercial: row.modalidad_comercial == null
      ? null
      : String(row.modalidad_comercial) as SuscriptorAdminRecord['modalidadComercial'],
    mpPreapprovalId: row.mp_preapproval_id == null ? null : String(row.mp_preapproval_id),
    mpPreferenceId: row.mp_preference_id == null ? null : String(row.mp_preference_id),
    mpExternalReference: row.mp_external_reference == null ? null : String(row.mp_external_reference),
    mpPayerId: row.mp_payer_id == null ? null : String(row.mp_payer_id),
    ultimoPagoId: row.ultimo_pago_id == null ? null : String(row.ultimo_pago_id),
    ultimaTarifaConsultada: row.ultima_tarifa_consultada == null ? null : Number(row.ultima_tarifa_consultada),
    ultimaSolicitudPagoEl: row.ultima_solicitud_pago_el == null ? null : String(row.ultima_solicitud_pago_el),
    fechaUltimoPago: row.fecha_ultimo_pago == null ? null : String(row.fecha_ultimo_pago),
    fechaProximoPago: row.fecha_proximo_pago == null ? null : String(row.fecha_proximo_pago),
    fechaInicioGracia: row.fecha_inicio_gracia == null ? null : String(row.fecha_inicio_gracia),
    precioContratado: row.precio_contratado == null ? null : Number(row.precio_contratado),
    moneda: row.moneda == null ? null : String(row.moneda),
    canceladoEl: row.cancelado_el == null ? null : String(row.cancelado_el),
    bajaSolicitadaEl: row.baja_solicitada_el == null ? null : String(row.baja_solicitada_el),
    altaCompletadaEl: row.alta_completada_el == null ? null : String(row.alta_completada_el),
    ultimoReembolsoEl: row.ultimo_reembolso_el == null ? null : String(row.ultimo_reembolso_el),
    ultimoMotivoReversion: row.ultimo_motivo_reversion == null ? null : String(row.ultimo_motivo_reversion),
    ultimaActualizacion: row.ultima_actualizacion == null ? undefined : String(row.ultima_actualizacion)
  };
}

function mapPayment(row: D1Row): PagoProcesadoRecord {
  return {
    paymentId: String(row.payment_id),
    uid: String(row.uid),
    preferenceId: row.preference_id == null ? null : String(row.preference_id),
    status: String(row.status) as PagoProcesadoRecord['status'],
    reverted: Number(row.reverted) === 1,
    revertReason: row.revert_reason == null ? null : String(row.revert_reason),
    revertedAt: row.reverted_at == null ? null : String(row.reverted_at),
    transactionAmountRefunded: Number(row.transaction_amount_refunded ?? 0),
    netAmount: row.net_amount == null ? undefined : Number(row.net_amount),
    grantedDays: Number(row.granted_days ?? 0),
    paymentMethodId: row.payment_method_id == null ? null : String(row.payment_method_id),
    paymentTypeId: row.payment_type_id == null ? null : String(row.payment_type_id),
    transactionAmount: Number(row.transaction_amount),
    currencyId: String(row.currency_id),
    dateApproved: String(row.date_approved),
    appliedAt: row.applied_at == null ? undefined : String(row.applied_at),
    previousVenceEl: row.previous_vence_el == null ? null : String(row.previous_vence_el),
    newVenceEl: String(row.new_vence_el),
    processedAt: String(row.processed_at)
  };
}

function mapPreference(row: D1Row | null): PreferenciaPagoRecord | null {
  if (!row) return null;
  return {
    preferenceId: String(row.preference_id),
    uid: String(row.uid),
    amount: Number(row.amount),
    currencyId: String(row.currency_id),
    isHistoricalPrice: Number(row.is_historical_price) === 1,
    modalidadComercial: 'manual_30d',
    status: String(row.status) as PreferenciaPagoRecord['status'],
    createdAt: String(row.created_at),
    paymentId: row.payment_id == null ? null : String(row.payment_id),
    updatedAt: row.updated_at == null ? undefined : String(row.updated_at)
  };
}

function toSqlValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function changesFrom(result: unknown): number | null {
  if (!result || typeof result !== 'object') return null;
  const meta = (result as { meta?: { changes?: unknown } }).meta;
  return typeof meta?.changes === 'number' ? meta.changes : null;
}

export class D1PaymentWriteConflictError extends Error {
  readonly code = 'D1_PAYMENT_WRITE_CONFLICT';
  readonly retryable = true;

  constructor() {
    super('La operación comercial concurrente no pudo confirmarse. Mercado Pago puede reintentar el webhook.');
    this.name = 'D1PaymentWriteConflictError';
  }
}

/**
 * D1-backed implementation of the existing payment transaction contract.
 *
 * Reads are performed before the write batch. All writes are then committed
 * together by D1.batch(). A per-attempt processing_token and conditional SQL
 * guards prevent a concurrent duplicate webhook from renewing a subscriber
 * when its payment insert/update lost the uniqueness race.
 */
export function createD1PaymentTransactionStore(db: D1DatabaseBinding): PaymentTransactionStore {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    throw new Error('El binding D1 no está disponible para procesar pagos.');
  }

  return {
    async runTransaction<T>(fn: (ctx: AtomicRenewalContext) => Promise<T>): Promise<T> {
      const processingToken = globalThis.crypto.randomUUID();
      const writes: D1PreparedStatementBinding[] = [];
      let guardedPaymentId: string | null = null;

      const ctx: AtomicRenewalContext = {
        async getProcessedPayment(paymentId) {
          const row = await db.prepare(
            'SELECT * FROM processed_payments WHERE payment_id = ? LIMIT 1'
          ).bind(paymentId).first<D1Row>();
          return row ? mapPayment(row) : null;
        },
        async getSubscriber(uid) {
          const row = await db.prepare(
            'SELECT * FROM vel_subscribers WHERE uid = ? LIMIT 1'
          ).bind(uid).first<D1Row>();
          return mapSubscriber(row);
        },
        async getSubscriberPayments(uid) {
          const result = await db.prepare(
            'SELECT * FROM processed_payments WHERE uid = ? ORDER BY COALESCE(applied_at, date_approved, processed_at) ASC'
          ).bind(uid).all<D1Row>();
          return (result.results || []).map(mapPayment);
        },
        async getPreference(preferenceId) {
          const row = await db.prepare(
            'SELECT * FROM payment_preferences WHERE preference_id = ? LIMIT 1'
          ).bind(preferenceId).first<D1Row>();
          return mapPreference(row);
        },
        saveProcessedPayment(record) {
          guardedPaymentId = record.paymentId;
          writes.push(db.prepare(`
            INSERT INTO processed_payments (
              payment_id, uid, preference_id, status, reverted, revert_reason,
              reverted_at, transaction_amount_refunded, net_amount, granted_days,
              payment_method_id, payment_type_id, transaction_amount, currency_id,
              date_approved, applied_at, previous_vence_el, new_vence_el,
              processed_at, processing_token
            ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              WHERE EXISTS (
                SELECT 1 FROM vel_subscribers
                WHERE uid = ? AND baja_solicitada_el IS NULL AND status != 'cancelado'
              )
            ON CONFLICT DO NOTHING
          `).bind(
            record.paymentId, record.uid, record.preferenceId ?? null, record.status,
            record.reverted ? 1 : 0, record.revertReason ?? null, record.revertedAt ?? null,
            record.transactionAmountRefunded ?? 0, record.netAmount ?? null, record.grantedDays,
            record.paymentMethodId ?? null, record.paymentTypeId ?? null,
            record.transactionAmount, record.currencyId, record.dateApproved,
            record.appliedAt ?? null, record.previousVenceEl, record.newVenceEl,
            record.processedAt, processingToken, record.uid
          ));
        },
        updateProcessedPayment(paymentId, patch) {
          guardedPaymentId = paymentId;
          const assignments: string[] = [];
          const values: unknown[] = [];
          for (const [key, column] of Object.entries(PAYMENT_COLUMNS)) {
            if (Object.prototype.hasOwnProperty.call(patch, key)) {
              assignments.push(`${column} = ?`);
              values.push(toSqlValue((patch as Record<string, unknown>)[key]));
            }
          }
          assignments.push('processing_token = ?');
          values.push(processingToken, paymentId);
          if (assignments.length === 1) return;
          writes.push(db.prepare(
            `UPDATE processed_payments SET ${assignments.join(', ')} WHERE payment_id = ? AND status = 'approved'`
          ).bind(...values));
        },
        updateSubscriber(uid, patch) {
          if (!guardedPaymentId) {
            throw new Error('No se puede actualizar un suscriptor sin una operación de pago protegida.');
          }
          const assignments: string[] = [];
          const values: unknown[] = [];
          for (const [key, column] of Object.entries(SUBSCRIBER_COLUMNS)) {
            if (Object.prototype.hasOwnProperty.call(patch, key)) {
              assignments.push(`${column} = ?`);
              values.push(toSqlValue((patch as Record<string, unknown>)[key]));
            }
          }
          if (!assignments.length) return;
          assignments.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
          values.push(uid, guardedPaymentId, processingToken);
          writes.push(db.prepare(`
            UPDATE vel_subscribers SET ${assignments.join(', ')}
            WHERE uid = ?
              AND baja_solicitada_el IS NULL
              AND status != 'cancelado'
              AND EXISTS (
                SELECT 1 FROM processed_payments
                WHERE payment_id = ? AND processing_token = ?
              )
          `).bind(...values));
        },
        markPreferenceStatus(preferenceId, status, paymentId) {
          writes.push(db.prepare(`
            UPDATE payment_preferences
            SET status = ?, payment_id = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE preference_id = ?
              AND EXISTS (
                SELECT 1 FROM processed_payments
                WHERE payment_id = ? AND processing_token = ?
                  AND preference_id = ?
              )
          `).bind(status, paymentId, preferenceId, paymentId, processingToken, preferenceId));
        }
      };

      const outcome = await fn(ctx);
      if (!writes.length) return outcome;

      const results = await db.batch(writes);
      const firstChanges = changesFrom(results?.[0]);
      if (firstChanges === 0) {
        throw new D1PaymentWriteConflictError();
      }
      return outcome;
    }
  };
}

/** Insert or merge a subscriber row while keeping the Firebase UID as its only account key. */
export async function upsertD1Subscriber(
  db: D1DatabaseBinding,
  uid: string,
  record: Partial<SuscriptorAdminRecord>,
  merge = true
): Promise<void> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) throw new Error('UID requerido para guardar el suscriptor en D1.');

  const insertRecord = {
    ...record,
    uid: cleanUid,
    estado: record.estado ?? 'pendiente_pago'
  };
  const columns = ['uid'];
  const values: unknown[] = [cleanUid];
  for (const [key, column] of Object.entries(SUBSCRIBER_COLUMNS)) {
    if (Object.prototype.hasOwnProperty.call(insertRecord, key)) {
      columns.push(column);
      values.push(toSqlValue((insertRecord as Record<string, unknown>)[key]));
    }
  }
  columns.push('created_at', 'updated_at');
  values.push(new Date().toISOString(), new Date().toISOString());

  // For merge updates, only fields explicitly present in the patch may change.
  // The insert-only default status must never reset an existing subscriber.
  const updates = Object.entries(SUBSCRIBER_COLUMNS)
    .filter(([key]) => Object.prototype.hasOwnProperty.call(record, key))
    .map(([, column]) => `${column} = excluded.${column}`);
  updates.push('updated_at = excluded.updated_at');
  const conflictClause = merge
    ? `ON CONFLICT(uid) DO UPDATE SET ${updates.join(', ')}`
    : 'ON CONFLICT(uid) DO NOTHING';

  await db.prepare(
    `INSERT INTO vel_subscribers (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ${conflictClause}`
  ).bind(...values).run();
}

/** Update an existing D1 subscriber without silently creating a partial account. */
export async function updateD1Subscriber(
  db: D1DatabaseBinding,
  uid: string,
  patch: Partial<SuscriptorAdminRecord>
): Promise<void> {
  const assignments: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of Object.entries(SUBSCRIBER_COLUMNS)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      assignments.push(`${column} = ?`);
      values.push(toSqlValue((patch as Record<string, unknown>)[key]));
    }
  }
  if (!assignments.length) return;
  assignments.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  values.push(uid);
  await db.prepare(
    `UPDATE vel_subscribers SET ${assignments.join(', ')} WHERE uid = ?`
  ).bind(...values).run();
}

/** Stage account deactivation in D1 before touching device authorization records in Firestore.
 * A suspended subscriber with bajaSolicitadaEl set is fail-closed and can be safely retried.
 */
export async function beginD1AccountDeactivation(
  db: D1DatabaseBinding,
  uid: string,
  now: Date = new Date()
): Promise<SuscriptorAdminRecord | null> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) throw new Error('UID requerido para iniciar la baja.');

  const existing = await getD1Subscriber(db, cleanUid);
  if (!existing) return null;
  if (existing.estado === 'cancelado' && existing.bajaSolicitadaEl) {
    return existing;
  }

  const requestedAt = existing.bajaSolicitadaEl || now.toISOString();
  await updateD1Subscriber(db, cleanUid, {
    estado: 'suspendido',
    bajaSolicitadaEl: requestedAt,
    ultimaActualizacion: now.toISOString()
  });

  const verified = await getD1Subscriber(db, cleanUid);
  if (
    !verified ||
    verified.estado !== 'suspendido' ||
    verified.bajaSolicitadaEl !== requestedAt
  ) {
    throw new Error('No se pudo confirmar el bloqueo preventivo de la cuenta en D1.');
  }
  return verified;
}

/** Finalize the D1 account state only after Firestore device/link revocation commits. */
export async function completeD1AccountDeactivation(
  db: D1DatabaseBinding,
  uid: string,
  now: Date = new Date()
): Promise<SuscriptorAdminRecord | null> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) throw new Error('UID requerido para completar la baja.');

  const existing = await getD1Subscriber(db, cleanUid);
  if (!existing) return null;
  if (!existing.bajaSolicitadaEl || (existing.estado !== 'suspendido' && existing.estado !== 'cancelado')) {
    throw new Error('La baja no tiene una etapa preventiva confirmada en D1.');
  }

  await updateD1Subscriber(db, cleanUid, {
    estado: 'cancelado',
    venceEl: null,
    fechaProximoPago: null,
    mpPreferenceId: null,
    canceladoEl: existing.canceladoEl || now.toISOString(),
    bajaSolicitadaEl: existing.bajaSolicitadaEl,
    ultimaActualizacion: now.toISOString()
  });

  const verified = await getD1Subscriber(db, cleanUid);
  if (
    !verified ||
    verified.estado !== 'cancelado' ||
    verified.venceEl !== null ||
    verified.bajaSolicitadaEl !== existing.bajaSolicitadaEl
  ) {
    throw new Error('No se pudo confirmar la baja definitiva de la cuenta en D1.');
  }
  return verified;
}

/** Read-only subscriber lookup used by authenticated commercial endpoints. */
export async function getD1Subscriber(
  db: D1DatabaseBinding,
  uid: string
): Promise<SuscriptorAdminRecord | null> {
  const row = await db.prepare(
    'SELECT * FROM vel_subscribers WHERE uid = ? LIMIT 1'
  ).bind(uid).first<D1Row>();
  return mapSubscriber(row);
}

/** Read-only contract acceptance check; email and other account PII are not stored. */
export async function hasD1ContractAcceptance(
  db: D1DatabaseBinding,
  uid: string,
  contractVersion: string,
  contractUrl: string
): Promise<boolean> {
  const row = await db.prepare(`
    SELECT accepted FROM contract_acceptances
    WHERE uid = ? AND contract_version = ? AND contract_url = ?
    LIMIT 1
  `).bind(uid, contractVersion, contractUrl).first<{ accepted: number }>();
  return Number(row?.accepted) === 1;
}

/** Record a Checkout Pro preference and its pending subscriber state atomically. */
export async function recordD1PreferenceIntent(
  db: D1DatabaseBinding,
  uid: string,
  preferenceId: string,
  effectivePricing: { monto: number; moneda: string; isHistorical: boolean },
  now: Date = new Date()
): Promise<void> {
  const nowIso = now.toISOString();
  const statements = [
    db.prepare(`
      INSERT INTO vel_subscribers (
        uid, status, plan, fecha_alta, modalidad_comercial, mp_preference_id,
        mp_external_reference, ultima_tarifa_consultada, ultima_solicitud_pago_el,
        moneda, vence_el, created_at, updated_at
      ) VALUES (?, 'pendiente_pago', 'Suscripción mensual VEL', ?, 'manual_30d',
                ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(uid) DO UPDATE SET
        modalidad_comercial = 'manual_30d',
        mp_preference_id = excluded.mp_preference_id,
        mp_external_reference = excluded.mp_external_reference,
        ultima_tarifa_consultada = excluded.ultima_tarifa_consultada,
        ultima_solicitud_pago_el = excluded.ultima_solicitud_pago_el,
        updated_at = excluded.updated_at
      WHERE vel_subscribers.baja_solicitada_el IS NULL
        AND vel_subscribers.status != 'cancelado'
    `).bind(
      uid, nowIso, preferenceId, uid, effectivePricing.monto,
      nowIso, effectivePricing.moneda, nowIso, nowIso
    ),
    db.prepare(`
      INSERT INTO payment_preferences (
        preference_id, uid, amount, currency_id, is_historical_price,
        commercial_modality, status, created_at
      )
      SELECT ?, ?, ?, ?, ?, 'manual_30d', 'created', ?
      WHERE EXISTS (
        SELECT 1 FROM vel_subscribers
        WHERE uid = ?
          AND mp_preference_id = ?
          AND baja_solicitada_el IS NULL
          AND status != 'cancelado'
      )
    `).bind(
      preferenceId, uid, effectivePricing.monto, effectivePricing.moneda,
      effectivePricing.isHistorical ? 1 : 0, nowIso, uid, preferenceId
    )
  ];
  const results = await db.batch(statements);
  if (changesFrom(results?.[0]) === 0) {
    throw new Error('La cuenta tiene una baja solicitada o está cancelada; no se puede registrar una nueva preferencia de pago.');
  }
}


/** Persist the current contract acceptance without storing account email or profile data. */
export async function recordD1ContractAcceptance(
  db: D1DatabaseBinding,
  uid: string,
  contractVersion: string,
  contractUrl: string,
  now: Date = new Date()
): Promise<{
  alreadyExisted: boolean;
  acceptedAt: string;
}> {
  const existing = await db.prepare(`
    SELECT accepted, contract_url, accepted_at
    FROM contract_acceptances
    WHERE uid = ? AND contract_version = ?
    LIMIT 1
  `).bind(uid, contractVersion).first<{
    accepted: number;
    contract_url: string;
    accepted_at: string;
  }>();

  if (
    Number(existing?.accepted) === 1 &&
    existing?.contract_url === contractUrl &&
    existing?.accepted_at &&
    !Number.isNaN(Date.parse(existing.accepted_at))
  ) {
    return { alreadyExisted: true, acceptedAt: existing.accepted_at };
  }

  const acceptedAt = now.toISOString();
  await db.prepare(`
    INSERT INTO contract_acceptances (
      uid, contract_version, contract_url, accepted, accepted_at, acceptance_method
    ) VALUES (?, ?, ?, 1, ?, 'web')
    ON CONFLICT(uid, contract_version) DO UPDATE SET
      contract_url = excluded.contract_url,
      accepted = 1,
      accepted_at = excluded.accepted_at,
      acceptance_method = excluded.acceptance_method
  `).bind(uid, contractVersion, contractUrl, acceptedAt).run();

  const verified = await db.prepare(`
    SELECT accepted, contract_url, accepted_at
    FROM contract_acceptances
    WHERE uid = ? AND contract_version = ?
    LIMIT 1
  `).bind(uid, contractVersion).first<{
    accepted: number;
    contract_url: string;
    accepted_at: string;
  }>();

  if (
    Number(verified?.accepted) !== 1 ||
    verified?.contract_url !== contractUrl ||
    !verified?.accepted_at ||
    Number.isNaN(Date.parse(verified.accepted_at))
  ) {
    throw new Error('No se pudo confirmar la persistencia de la aceptación contractual en D1.');
  }

  return { alreadyExisted: false, acceptedAt: verified.accepted_at };
}


/** Read a previously received Mercado Pago event from D1. */
export async function getD1WebhookEvent(
  db: D1DatabaseBinding,
  eventId: string
): Promise<WebhookEventRecord | null> {
  const row = await db.prepare(`
    SELECT event_id, received_at, event_type, action, resource_id,
           processed, resolved_status, external_reference
    FROM payment_webhook_events WHERE event_id = ? LIMIT 1
  `).bind(eventId).first<D1Row>();
  if (!row) return null;
  return {
    eventId: String(row.event_id),
    receivedAt: String(row.received_at),
    type: String(row.event_type),
    action: row.action == null ? undefined : String(row.action),
    resourceId: String(row.resource_id),
    processed: Number(row.processed) === 1,
    statusResolved: row.resolved_status == null ? undefined : String(row.resolved_status),
    externalReference: row.external_reference == null ? null : String(row.external_reference)
  };
}

/** Check whether a payment has already been handled by the Checkout Pro webhook. */
export async function hasD1ProcessedPayment(
  db: D1DatabaseBinding,
  paymentId: string
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT payment_id FROM processed_payments WHERE payment_id = ? LIMIT 1'
  ).bind(paymentId).first<{ payment_id: string }>();
  return Boolean(row?.payment_id);
}

/**
 * Atomically records a legacy Preapproval event and its optional subscriber
 * update. The event token prevents duplicate concurrent deliveries from
 * applying a stale status update twice.
 */
export async function recordD1PreapprovalWebhookEvent(
  db: D1DatabaseBinding,
  event: WebhookEventRecord,
  subscriberUid: string | null,
  subscriberPatch: Partial<SuscriptorAdminRecord> | null
): Promise<boolean> {
  const token = globalThis.crypto.randomUUID();
  const statements: D1PreparedStatementBinding[] = [
    db.prepare(`
      INSERT INTO payment_webhook_events (
        event_id, received_at, event_type, action, resource_id, processed,
        resolved_status, external_reference, processing_token
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO NOTHING
    `).bind(
      event.eventId, event.receivedAt, event.type, event.action ?? null,
      event.resourceId, event.processed ? 1 : 0, event.statusResolved ?? null,
      event.externalReference ?? null, token
    )
  ];

  if (subscriberUid && subscriberPatch) {
    const assignments: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(SUBSCRIBER_COLUMNS)) {
      if (Object.prototype.hasOwnProperty.call(subscriberPatch, key)) {
        assignments.push(`${column} = ?`);
        values.push(toSqlValue((subscriberPatch as Record<string, unknown>)[key]));
      }
    }
    if (assignments.length) {
      assignments.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      values.push(
        subscriberUid,
        event.eventId,
        token
      );
      statements.push(db.prepare(`
        UPDATE vel_subscribers SET ${assignments.join(', ')}
        WHERE uid = ?
          AND baja_solicitada_el IS NULL
          AND status != 'cancelado'
          AND EXISTS (
            SELECT 1 FROM payment_webhook_events
            WHERE event_id = ? AND processing_token = ?
          )
      `).bind(...values));
    }
  }

  const results = await db.batch(statements);
  return changesFrom(results?.[0]) !== 0;
}
