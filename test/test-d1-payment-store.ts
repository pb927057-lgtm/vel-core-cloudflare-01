import assert from 'node:assert/strict';
import {
  createD1PaymentTransactionStore,
  D1PaymentWriteConflictError,
  upsertD1Subscriber,
  beginD1AccountDeactivation,
  completeD1AccountDeactivation,
  recordD1PreferenceIntent,
  recordD1PreapprovalWebhookEvent
} from '../cloudflare/shared/d1CommercialStore';
import {
  processVerifiedPaymentAtomic,
  type VerifiedMercadoPagoPayment
} from '../cloudflare/shared/paymentRenewalService';
import type { D1DatabaseBinding, D1PreparedStatementBinding } from '../cloudflare/shared/types';

interface CapturedStatement {
  query: string;
  values: unknown[];
}

function makeD1Mock(firstWriteChanges = 1, subscriberOverrides: Record<string, unknown> = {}) {
  const statements: CapturedStatement[] = [];
  const subscriberRow = {
    uid: 'firebase-uid-d1',
    status: 'pendiente_pago',
    plan: 'Suscripción mensual VEL',
    fecha_alta: '2026-12-11T00:00:00.000Z',
    vence_el: null,
    modalidad_comercial: 'manual_30d',
    mp_preference_id: 'pref-d1-001',
    mp_external_reference: 'firebase-uid-d1',
    precio_contratado: null,
    moneda: 'ARS'
  };
  let currentSubscriberRow = { ...subscriberRow, ...subscriberOverrides };
  const preferenceRow = {
    preference_id: 'pref-d1-001',
    uid: 'firebase-uid-d1',
    amount: 500,
    currency_id: 'ARS',
    is_historical_price: 0,
    commercial_modality: 'manual_30d',
    status: 'created',
    created_at: '2026-12-11T00:00:00.000Z'
  };

  const db: D1DatabaseBinding = {
    prepare(query: string): D1PreparedStatementBinding {
      const captured: CapturedStatement = { query, values: [] };
      const statement: any = {
        bind(...values: unknown[]) {
          captured.values = values;
          return statement;
        },
        async first<T>() {
          if (query.includes('FROM vel_subscribers')) return currentSubscriberRow as unknown as T;
          if (query.includes('FROM payment_preferences')) return preferenceRow as unknown as T;
          return null;
        },
        async all<T>() {
          return { results: [] as T[], success: true };
        },
        async run<T>() {
          if (query.includes('UPDATE vel_subscribers')) {
            const setClause = query.split(/\bSET\b/i)[1]?.split(/\bWHERE\b/i)[0] || '';
            let valueIndex = 0;
            for (const assignment of setClause.split(',')) {
              const match = assignment.trim().match(/^([a-z_]+)\s*=\s*\?/i);
              if (match) {
                (currentSubscriberRow as Record<string, unknown>)[match[1]] = captured.values[valueIndex++];
              }
            }
          }
          return { success: true, meta: { changes: 1 } };
        }
      };
      statements.push(captured);
      return statement;
    },
    async batch<T>(batchStatements: D1PreparedStatementBinding[]) {
      return batchStatements.map((_, index) => ({
        success: true,
        meta: { changes: index === 0 ? firstWriteChanges : 1 }
      })) as T[];
    },
    async exec() {
      return { count: 0 };
    }
  };

  return { db, statements };
}

const payment: VerifiedMercadoPagoPayment = {
  id: 'mp-payment-d1-001',
  status: 'approved',
  external_reference: 'firebase-uid-d1',
  transaction_amount: 500,
  transaction_amount_refunded: 0,
  currency_id: 'ARS',
  payment_method_id: 'visa',
  payment_type_id: 'credit_card',
  date_approved: '2026-12-11T12:00:00.000Z',
  preference_id: 'pref-d1-001'
};

const pricing = {
  monto: 500,
  moneda: 'ARS',
  periodicidad: 'mensual' as const,
  actualizadoEl: '2026-12-11T00:00:00.000Z'
};

async function main() {
  const mock = makeD1Mock(1);
  const store = createD1PaymentTransactionStore(mock.db);
  const result = await processVerifiedPaymentAtomic(
    store,
    payment,
    pricing,
    new Date('2026-12-11T12:01:00.000Z')
  );

  assert.equal(result.ok, true);
  assert.equal(result.grantedDays, 30);
  assert.equal(result.newEstado, 'activo');
  const paymentWrites = mock.statements.filter((statement) => /^(INSERT|UPDATE)/i.test(statement.query.trim()));
  assert.equal(paymentWrites.length, 3, 'D1 must queue payment, subscriber and preference writes');
  assert.match(paymentWrites[0].query, /INSERT INTO processed_payments/);
  assert.match(paymentWrites[0].query, /processing_token/);
  assert.match(paymentWrites[1].query, /UPDATE vel_subscribers/);
  assert.match(paymentWrites[1].query, /processing_token/);
  assert.match(paymentWrites[2].query, /UPDATE payment_preferences/);
  assert.match(paymentWrites[0].query, /baja_solicitada_el IS NULL/);
  assert.match(paymentWrites[1].query, /baja_solicitada_el IS NULL/);

  await recordD1PreferenceIntent(
    mock.db,
    'firebase-uid-d1',
    'pref-d1-second',
    { monto: 500, moneda: 'ARS', isHistorical: false },
    new Date('2026-12-11T12:02:00.000Z')
  );
  const preferenceIntentQuery = mock.statements.find((statement) =>
    statement.query.includes('INSERT INTO vel_subscribers')
  );
  assert.match(preferenceIntentQuery?.query || '', /WHERE vel_subscribers\.baja_solicitada_el IS NULL/);
  const preferenceInsert = mock.statements.find((statement) =>
    statement.query.includes('INSERT INTO payment_preferences')
  );
  assert.match(preferenceInsert?.query || '', /SELECT \?, \?, \?, \?, \?, 'manual_30d', 'created', \?/);
  assert.match(preferenceInsert?.query || '', /mp_preference_id = \?/);
  assert.match(preferenceInsert?.query || '', /baja_solicitada_el IS NULL/);
  assert.match(preferenceInsert?.query || '', /status != 'cancelado'/);

  await recordD1PreapprovalWebhookEvent(
    mock.db,
    {
      eventId: 'ev_subscription_preapproval_1',
      receivedAt: '2026-12-11T12:03:00.000Z',
      type: 'subscription_preapproval',
      action: 'updated',
      resourceId: 'preapproval-1',
      processed: true,
      statusResolved: 'activo',
      externalReference: 'firebase-uid-d1'
    },
    'firebase-uid-d1',
    { estado: 'activo' }
  );
  const preapprovalUpdate = mock.statements.find((statement) =>
    statement.query.includes('UPDATE vel_subscribers') && statement.query.includes('payment_webhook_events')
  );
  assert.match(preapprovalUpdate?.query || '', /baja_solicitada_el IS NULL/);
  assert.match(preapprovalUpdate?.query || '', /status != 'cancelado'/);

  await upsertD1Subscriber(mock.db, 'firebase-uid-d1', {
    bajaSolicitadaEl: '2026-12-11T13:00:00.000Z'
  }, true);
  const mergeQuery = mock.statements[mock.statements.length - 1].query;
  const mergeAssignments = mergeQuery.split('DO UPDATE SET')[1] || '';
  assert.doesNotMatch(
    mergeAssignments,
    /status\s*=/,
    'A partial subscriber merge must not reset the existing commercial status'
  );

  const staged = await beginD1AccountDeactivation(
    mock.db,
    'firebase-uid-d1',
    new Date('2026-12-11T14:00:00.000Z')
  );
  assert.equal(staged?.estado, 'suspendido');
  assert.equal(staged?.bajaSolicitadaEl, '2026-12-11T14:00:00.000Z');

  const finalized = await completeD1AccountDeactivation(
    mock.db,
    'firebase-uid-d1',
    new Date('2026-12-11T14:01:00.000Z')
  );
  assert.equal(finalized?.estado, 'cancelado');
  assert.equal(finalized?.venceEl, null);
  assert.equal(finalized?.bajaSolicitadaEl, '2026-12-11T14:00:00.000Z');

  const deactivationWrites = mock.statements.filter((statement) =>
    statement.query.includes('UPDATE vel_subscribers')
  );
  assert.ok(deactivationWrites.length >= 2, 'D1 deactivation must stage suspension and then finalize cancellation');

  const deactivatedMock = makeD1Mock(1, {
    status: 'suspendido',
    baja_solicitada_el: '2026-12-11T13:30:00.000Z'
  });
  const deactivatedStore = createD1PaymentTransactionStore(deactivatedMock.db);
  const latePayment = await processVerifiedPaymentAtomic(
    deactivatedStore,
    payment,
    pricing,
    new Date('2026-12-11T14:00:00.000Z')
  );
  assert.equal(latePayment.ok, false, 'A payment approved after account deactivation must not reactivate the subscriber');
  assert.match(latePayment.reason || '', /baja solicitada/);
  assert.equal(
    deactivatedMock.statements.some((statement) => /INSERT INTO processed_payments|UPDATE vel_subscribers/.test(statement.query)),
    false,
    'A late approved payment must not queue payment or subscriber writes'
  );

  const conflictMock = makeD1Mock(0);
  const conflictStore = createD1PaymentTransactionStore(conflictMock.db);
  await assert.rejects(
    () => processVerifiedPaymentAtomic(
      conflictStore,
      payment,
      pricing,
      new Date('2026-12-11T12:01:00.000Z')
    ),
    (error: unknown) =>
      error instanceof D1PaymentWriteConflictError &&
      error.code === 'D1_PAYMENT_WRITE_CONFLICT'
  );

  console.log('✓ D1 payment transaction writes are batched and guarded by processing_token.');
  console.log('✓ A concurrent duplicate write is rejected for safe webhook retry.');
  console.log('✓ A late approved payment cannot reactivate an account with a pending deactivation.');
  console.log('✓ Account deactivation stages a fail-closed suspension before final cancellation in D1.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
