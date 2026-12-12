import type { FirestoreRestClient } from './firebaseRest';
import type {
  PagoProcesadoRecord,
  PreferenciaPagoRecord,
  PricingConfig,
  SuscriptorAdminRecord
} from './types';

export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
export const OFFICIAL_PLAN_NAME = 'Suscripción mensual VEL';

export interface VerifiedMercadoPagoPayment {
  id: string | number;
  status: string;
  status_detail?: string;
  external_reference?: string | null;
  transaction_amount?: number;
  transaction_amount_refunded?: number;
  currency_id?: string;
  payment_method_id?: string;
  payment_type_id?: string;
  date_approved?: string | null;
  preapproval_id?: string | null;
  preference_id?: string | null;
  metadata?: Record<string, any> | null;
  order?: { id?: string | number } | null;
}

export interface ProcessVerifiedPaymentOptions {
  resolvedPreferenceId?: string | null;
}

export interface PaymentRenewalOutcome {
  ok: boolean;
  grantedDays: number;
  duplicate?: boolean;
  ignored?: boolean;
  reverted?: boolean;
  reason?: string;
  uid?: string;
  paymentId?: string;
  paymentStatus?: string;
  preferenceId?: string | null;
  previousVenceEl?: string | null;
  newVenceEl?: string | null;
  newEstado?: SuscriptorAdminRecord['estado'];
}

export interface AtomicRenewalContext {
  getProcessedPayment: (paymentId: string) => Promise<PagoProcesadoRecord | null>;
  getSubscriber: (uid: string) => Promise<SuscriptorAdminRecord | null>;
  getSubscriberPayments: (uid: string) => Promise<PagoProcesadoRecord[]>;
  getPreference?: (preferenceId: string) => Promise<PreferenciaPagoRecord | null>;
  saveProcessedPayment: (record: PagoProcesadoRecord) => void;
  updateProcessedPayment: (paymentId: string, patch: Partial<PagoProcesadoRecord>) => void;
  updateSubscriber: (uid: string, patch: Partial<SuscriptorAdminRecord> & Record<string, any>) => void;
  markPreferenceStatus?: (preferenceId: string, status: 'paid' | 'reverted', paymentId: string) => void;
}

export interface PaymentTransactionStore {
  runTransaction: <T>(fn: (ctx: AtomicRenewalContext) => Promise<T>) => Promise<T>;
}

export function hasContractedHistoricalPrice(
  subscriber: Partial<SuscriptorAdminRecord> | null | undefined
): boolean {
  if (!subscriber) return false;
  if (typeof subscriber.precioContratado !== 'number' || subscriber.precioContratado <= 0) {
    return false;
  }

  const hasPaidHistory = Boolean(subscriber.fechaUltimoPago) || Boolean(subscriber.venceEl);
  const hasContractedState =
    subscriber.estado === 'activo' ||
    subscriber.estado === 'en_gracia' ||
    subscriber.estado === 'suspendido' ||
    subscriber.estado === 'vencido';

  return hasPaidHistory || hasContractedState;
}

export function resolveEffectiveSubscriberPricing(
  subscriber: Partial<SuscriptorAdminRecord> | null | undefined,
  currentPricing: PricingConfig
): { monto: number; moneda: string; isHistorical: boolean } {
  if (hasContractedHistoricalPrice(subscriber) && subscriber) {
    return {
      monto: Number(subscriber.precioContratado),
      moneda: String(subscriber.moneda || currentPricing.moneda || 'ARS').toUpperCase().trim(),
      isHistorical: true
    };
  }

  return {
    monto: Number(currentPricing.monto),
    moneda: String(currentPricing.moneda || 'ARS').toUpperCase().trim(),
    isHistorical: false
  };
}

export function calculateThirtyDayRenewal(
  currentVenceEl: string | null | undefined,
  now: Date = new Date()
): { newVenceEl: string; baseUsed: 'vigente' | 'fecha_actual' } {
  const nowMs = now.getTime();
  if (currentVenceEl) {
    const parsedMs = Date.parse(currentVenceEl);
    if (!Number.isNaN(parsedMs) && parsedMs > nowMs) {
      return {
        newVenceEl: new Date(parsedMs + THIRTY_DAYS_MS).toISOString(),
        baseUsed: 'vigente'
      };
    }
  }

  return {
    newVenceEl: new Date(nowMs + THIRTY_DAYS_MS).toISOString(),
    baseUsed: 'fecha_actual'
  };
}

export function recalculateVigenciaFromValidPayments(
  allTrackedPayments: PagoProcesadoRecord[],
  revertedPaymentId: string
): { newVenceEl: string | null; remainingValidPayments: PagoProcesadoRecord[] } {
  const sortedAll = [...allTrackedPayments].sort((a, b) => {
    const tA = Date.parse(a.appliedAt || a.dateApproved || a.processedAt || '');
    const tB = Date.parse(b.appliedAt || b.dateApproved || b.processedAt || '');
    return (Number.isNaN(tA) ? 0 : tA) - (Number.isNaN(tB) ? 0 : tB);
  });

  const baselineVenceEl = sortedAll.length > 0 ? sortedAll[0].previousVenceEl || null : null;

  const remainingValidPayments = sortedAll.filter(
    (p) => p.paymentId !== revertedPaymentId && !p.reverted && p.status === 'approved'
  );

  let runningVenceEl: string | null = baselineVenceEl;
  for (const validPayment of remainingValidPayments) {
    const eventTimeStr = validPayment.appliedAt || validPayment.dateApproved || validPayment.processedAt;
    const eventDate = new Date(eventTimeStr);
    const { newVenceEl } = calculateThirtyDayRenewal(
      runningVenceEl,
      Number.isNaN(eventDate.getTime()) ? new Date() : eventDate
    );
    runningVenceEl = newVenceEl;
  }

  return {
    newVenceEl: runningVenceEl,
    remainingValidPayments
  };
}

export async function processVerifiedPaymentAtomic(
  store: PaymentTransactionStore,
  payment: VerifiedMercadoPagoPayment,
  currentPricing: PricingConfig,
  now: Date = new Date(),
  options: ProcessVerifiedPaymentOptions = {}
): Promise<PaymentRenewalOutcome> {
  const paymentId = String(payment.id || '').trim();
  const paymentStatus = String(payment.status || '').toLowerCase().trim();
  const paymentStatusDetail = String(payment.status_detail || '').toLowerCase().trim();

  if (!paymentId) {
    return {
      ok: false,
      grantedDays: 0,
      reason: 'El pago consultado no contiene identificador válido.'
    };
  }

  if (payment.preapproval_id) {
    return {
      ok: true,
      ignored: true,
      grantedDays: 0,
      paymentId,
      paymentStatus,
      reason: 'Pago asociado a suscripción Preapproval histórica; ignorado por payment-webhook de Checkout Pro.'
    };
  }

  const externalRef = String(payment.external_reference || '').trim();
  if (!externalRef || externalRef.includes('@')) {
    if (paymentStatus !== 'approved') {
      return {
        ok: true,
        grantedDays: 0,
        paymentId,
        paymentStatus,
        reason: `Pago en estado '${paymentStatus}': no se conceden días de servicio.`
      };
    }

    return {
      ok: false,
      grantedDays: 0,
      paymentId,
      paymentStatus,
      reason: 'Referencia externa (external_reference) inválida o ausente.'
    };
  }

  const grossAmount = Number(payment.transaction_amount);
  const refundedAmountRaw = Number(payment.transaction_amount_refunded ?? 0);
  const refundedAmount = Number.isFinite(refundedAmountRaw) && refundedAmountRaw > 0 ? refundedAmountRaw : 0;
  const netAmount = Number.isFinite(grossAmount) ? grossAmount - refundedAmount : NaN;
  const currency = String(payment.currency_id || '').toUpperCase().trim();

  const resolvedFromOrder =
    typeof options.resolvedPreferenceId === 'string' && options.resolvedPreferenceId.trim()
      ? options.resolvedPreferenceId.trim()
      : null;
  const explicitPaymentPrefId =
    typeof payment.preference_id === 'string' && payment.preference_id.trim()
      ? payment.preference_id.trim()
      : typeof payment.metadata?.preference_id === 'string' &&
          String(payment.metadata.preference_id).trim()
        ? String(payment.metadata.preference_id).trim()
        : null;

  const candidatePreferenceId = resolvedFromOrder || explicitPaymentPrefId || null;

  const isExplicitReversalStatus =
    paymentStatus === 'refunded' ||
    paymentStatus === 'charged_back' ||
    paymentStatus === 'cancelled';

  const isPartialRefund =
    paymentStatusDetail === 'partially_refunded' ||
    (refundedAmount > 0 && Number.isFinite(grossAmount) && refundedAmount < grossAmount);

  return store.runTransaction(async (ctx) => {
    // Todas las lecturas deben ejecutarse antes de cualquier escritura en la transacción.
    const alreadyProcessed = await ctx.getProcessedPayment(paymentId);
    const subscriber = await ctx.getSubscriber(externalRef);
    const subscriberPayments = await ctx.getSubscriberPayments(externalRef);

    const preferenceIdsToRead = new Set<string>();
    if (candidatePreferenceId) {
      preferenceIdsToRead.add(candidatePreferenceId);
    }
    if (alreadyProcessed?.preferenceId && String(alreadyProcessed.preferenceId).trim()) {
      preferenceIdsToRead.add(String(alreadyProcessed.preferenceId).trim());
    }

    const loadedPreferences = new Map<string, PreferenciaPagoRecord | null>();
    if (ctx.getPreference && preferenceIdsToRead.size > 0) {
      for (const prefId of preferenceIdsToRead) {
        const prefDoc = await ctx.getPreference(prefId);
        loadedPreferences.set(prefId, prefDoc);
      }
    }

    if (isExplicitReversalStatus || isPartialRefund) {
      const revertReason = isExplicitReversalStatus ? paymentStatus : 'partially_refunded';

      if (alreadyProcessed) {
        const trackedUid = String(alreadyProcessed.uid || '').trim();
        const trackedPrefId = alreadyProcessed.preferenceId
          ? String(alreadyProcessed.preferenceId).trim()
          : null;

        // Una notificación de reversión solo puede modificar la cuenta y la
        // preferencia a las que quedó ligado originalmente este paymentId.
        // No confiar únicamente en el external_reference del webhook actual.
        if (
          trackedUid !== externalRef ||
          (candidatePreferenceId && trackedPrefId && candidatePreferenceId !== trackedPrefId)
        ) {
          return {
            ok: false,
            grantedDays: 0,
            uid: trackedUid || undefined,
            paymentId,
            paymentStatus,
            preferenceId: trackedPrefId,
            reason: 'La reversión no coincide con la cuenta o la preferencia del pago registrado. No se modificó ninguna suscripción.'
          };
        }

        if (alreadyProcessed.reverted || alreadyProcessed.status === 'reverted') {
          return {
            ok: true,
            duplicate: true,
            reverted: true,
            grantedDays: 0,
            uid: externalRef,
            paymentId,
            paymentStatus,
            preferenceId: trackedPrefId,
            previousVenceEl: subscriber?.venceEl || null,
            newVenceEl: subscriber?.venceEl || null,
            newEstado: subscriber?.estado,
            reason: `Reversión de pago ${paymentId} ya aplicada previamente. Idempotencia mantenida.`
          };
        }

        const nowIso = now.toISOString();
        const { newVenceEl, remainingValidPayments } = recalculateVigenciaFromValidPayments(
          subscriberPayments,
          paymentId
        );

        const stillActive = Boolean(newVenceEl && Date.parse(newVenceEl) > now.getTime());
        const nextEstado: SuscriptorAdminRecord['estado'] = stillActive ? 'activo' : 'suspendido';
        const latestValidPayment =
          remainingValidPayments.length > 0
            ? remainingValidPayments[remainingValidPayments.length - 1]
            : null;

        ctx.updateProcessedPayment(paymentId, {
          status: 'reverted',
          reverted: true,
          revertReason,
          revertedAt: nowIso,
          transactionAmountRefunded: refundedAmount,
          netAmount: Number.isFinite(netAmount) ? netAmount : 0,
          grantedDays: 0
        });

        if (subscriber) {
          ctx.updateSubscriber(externalRef, {
            estado: nextEstado,
            venceEl: newVenceEl,
            fechaProximoPago: newVenceEl,
            fechaUltimoPago: latestValidPayment ? latestValidPayment.dateApproved : null,
            ultimoPagoId: latestValidPayment ? latestValidPayment.paymentId : null,
            ultimoReembolsoEl: nowIso,
            ultimoMotivoReversion: revertReason,
            ultimaActualizacion: nowIso
          });
        }

        if (ctx.markPreferenceStatus && trackedPrefId) {
          const prefDoc = ctx.getPreference
            ? loadedPreferences.get(trackedPrefId) ?? null
            : undefined;
          if (
            prefDoc === undefined ||
            (prefDoc !== null && (!prefDoc.uid || prefDoc.uid === externalRef))
          ) {
            ctx.markPreferenceStatus(trackedPrefId, 'reverted', paymentId);
          }
        }

        return {
          ok: true,
          reverted: true,
          grantedDays: 0,
          uid: externalRef,
          paymentId,
          paymentStatus: revertReason,
          preferenceId: trackedPrefId,
          previousVenceEl: subscriber?.venceEl || null,
          newVenceEl,
          newEstado: nextEstado,
          reason: stillActive
            ? `Pago ${paymentId} revertido (${revertReason}). Vigencia recalculada conservando ${remainingValidPayments.length} pago(s) válido(s) posterior(es).`
            : `Pago ${paymentId} revertido (${revertReason}). Sin pagos válidos vigentes; acceso comercial suspendido.`
        };
      }

      return {
        ok: true,
        reverted: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus: revertReason,
        preferenceId: candidatePreferenceId,
        previousVenceEl: subscriber?.venceEl || null,
        newVenceEl: subscriber?.venceEl || null,
        newEstado: subscriber?.estado,
        reason: `Pago en estado '${revertReason}': no se acreditan días de servicio.`
      };
    }

    // A pending payment may arrive after the account has entered deactivation.
    // Never let an old Checkout Pro preference reactivate a suspended/cancelled account.
    if (
      paymentStatus === 'approved' &&
      subscriber &&
      (Boolean(subscriber.bajaSolicitadaEl) || subscriber.estado === 'cancelado')
    ) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: 'La cuenta tiene una baja solicitada o está cancelada. El pago recibido no puede reactivar la suscripción; requiere conciliación administrativa.'
      };
    }

    if (paymentStatus !== 'approved') {
      return {
        ok: true,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: `Pago en estado '${paymentStatus}': no se conceden días de servicio hasta su acreditación ('approved').`
      };
    }

    if (alreadyProcessed) {
      return {
        ok: true,
        duplicate: true,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: alreadyProcessed.preferenceId ?? null,
        previousVenceEl: alreadyProcessed.previousVenceEl,
        newVenceEl: alreadyProcessed.newVenceEl,
        newEstado: subscriber?.estado,
        reason: `Pago ${paymentId} ya procesado previamente. Idempotencia aplicada.`
      };
    }

    if (!subscriber) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: `Suscriptor ${externalRef} no localizado en el almacenamiento comercial del servidor.`
      };
    }

    const matchedPreference = candidatePreferenceId
      ? loadedPreferences.get(candidatePreferenceId) ?? null
      : null;

    if (candidatePreferenceId && matchedPreference && matchedPreference.uid !== externalRef) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: `La preferencia ${candidatePreferenceId} pertenece a otra cuenta y no puede aplicarse al suscriptor ${externalRef}.`
      };
    }

    const isCheckoutProPayment =
      Boolean(candidatePreferenceId) ||
      payment.metadata?.circuito === 'checkout_pro' ||
      subscriber.modalidadComercial === 'manual_30d' ||
      Boolean(subscriber.mpPreferenceId) ||
      !subscriber.mpPreapprovalId;

    if (!isCheckoutProPayment) {
      return {
        ok: true,
        ignored: true,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        reason: 'Pago perteneciente a suscripción Preapproval histórica; no modificado por Checkout Pro.'
      };
    }

    const effectivePricing = resolveEffectiveSubscriberPricing(subscriber, currentPricing);

    // Checkout Pro solo acredita una preferencia creada y registrada por VEL.
    // No basta con que el pago incluya un external_reference y un importe coincidente.
    if (!candidatePreferenceId || !ctx.getPreference || !matchedPreference) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: 'No existe una preferencia de pago VEL verificable para este pago. No se acredita la suscripción.'
      };
    }

    if (matchedPreference.uid !== externalRef) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: 'La preferencia de pago VEL pertenece a otra cuenta.'
      };
    }

    if (
      Number(matchedPreference.amount) !== effectivePricing.monto ||
      String(matchedPreference.currencyId || '').toUpperCase().trim() !== effectivePricing.moneda
    ) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: 'El importe o la moneda de la preferencia registrada no coincide con la tarifa contratada.'
      };
    }

    if (matchedPreference.status !== 'created') {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: 'Esta preferencia ya fue utilizada o cerrada. Crea una nueva preferencia para realizar otro pago.'
      };
    }

    if (Number.isFinite(grossAmount) && grossAmount !== Number(matchedPreference.amount)) {
      return {
        ok: false,
        grantedDays: 0,
        uid: externalRef,
        paymentId,
        paymentStatus,
        preferenceId: candidatePreferenceId,
        reason: 'El importe cobrado no coincide exactamente con la preferencia de pago registrada.'
      };
    }

    if (!currency || currency !== effectivePricing.moneda) {
      return {
        ok: false,
        grantedDays: 0,
        paymentId,
        paymentStatus,
        uid: externalRef,
        preferenceId: candidatePreferenceId,
        reason: `Moneda recibida (${currency || 'N/A'}) no coincide con la tarifa esperada (${effectivePricing.moneda}).`
      };
    }

    if (Number.isNaN(netAmount) || netAmount < effectivePricing.monto) {
      return {
        ok: false,
        grantedDays: 0,
        paymentId,
        paymentStatus,
        uid: externalRef,
        preferenceId: candidatePreferenceId,
        reason: `Importe neto acreditado (${netAmount}) inferior al precio aplicable (${effectivePricing.monto} ${effectivePricing.moneda}).`
      };
    }

    const previousVenceEl = subscriber.venceEl || null;
    const { newVenceEl } = calculateThirtyDayRenewal(previousVenceEl, now);
    const nowIso = now.toISOString();
    const dateApproved = payment.date_approved || nowIso;
    const preferenceId = candidatePreferenceId;

    const normalizedPlan =
      typeof subscriber.plan === 'string' && subscriber.plan.trim()
        ? subscriber.plan.trim()
        : OFFICIAL_PLAN_NAME;

    const preservedPrecioContratado = effectivePricing.isHistorical
      ? Number(subscriber.precioContratado)
      : grossAmount;
    const preservedMoneda = effectivePricing.isHistorical
      ? effectivePricing.moneda
      : currency;

    const paymentRecord: PagoProcesadoRecord = {
      paymentId,
      uid: externalRef,
      preferenceId,
      status: 'approved',
      reverted: false,
      revertReason: null,
      revertedAt: null,
      transactionAmountRefunded: refundedAmount,
      netAmount,
      grantedDays: 30,
      paymentMethodId: payment.payment_method_id || null,
      paymentTypeId: payment.payment_type_id || null,
      transactionAmount: grossAmount,
      currencyId: currency,
      dateApproved,
      appliedAt: nowIso,
      previousVenceEl,
      newVenceEl,
      processedAt: nowIso
    };

    ctx.saveProcessedPayment(paymentRecord);
    ctx.updateSubscriber(externalRef, {
      estado: 'activo',
      plan: normalizedPlan,
      modalidadComercial: 'manual_30d',
      venceEl: newVenceEl,
      fechaUltimoPago: dateApproved,
      fechaProximoPago: newVenceEl,
      fechaInicioGracia: null,
      precioContratado: preservedPrecioContratado,
      moneda: preservedMoneda,
      ultimoPagoId: paymentId,
      ultimoReembolsoEl: null,
      ultimoMotivoReversion: null,
      ultimaActualizacion: nowIso
    });

    const canMarkPreference =
      Boolean(ctx.markPreferenceStatus && preferenceId) &&
      (!ctx.getPreference || matchedPreference !== null);

    if (canMarkPreference && ctx.markPreferenceStatus && preferenceId) {
      ctx.markPreferenceStatus(preferenceId, 'paid', paymentId);
    }

    return {
      ok: true,
      duplicate: false,
      grantedDays: 30,
      uid: externalRef,
      paymentId,
      paymentStatus,
      preferenceId,
      previousVenceEl,
      newVenceEl,
      newEstado: 'activo'
    };
  });
}

export function createFirestoreRestPaymentStore(
  client: FirestoreRestClient
): PaymentTransactionStore {
  return {
    async runTransaction<T>(fn: (ctx: AtomicRenewalContext) => Promise<T>): Promise<T> {
      return client.runTransaction(async (tx) => {
        const ctx: AtomicRenewalContext = {
          async getProcessedPayment(paymentId: string): Promise<PagoProcesadoRecord | null> {
            return tx.getDocument<PagoProcesadoRecord>(`pagos_procesados/${paymentId}`);
          },
          async getSubscriber(uid: string): Promise<SuscriptorAdminRecord | null> {
            return tx.getDocument<SuscriptorAdminRecord>(`suscriptores/${uid}`);
          },
          async getSubscriberPayments(uid: string): Promise<PagoProcesadoRecord[]> {
            const rows = await tx.runQuery<PagoProcesadoRecord>('', {
              from: [{ collectionId: 'pagos_procesados' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'uid' },
                  op: 'EQUAL',
                  value: { stringValue: uid }
                }
              }
            });
            return rows.map((row) => row.data);
          },
          async getPreference(preferenceId: string): Promise<PreferenciaPagoRecord | null> {
            return tx.getDocument<PreferenciaPagoRecord>(`preferencias_pago/${preferenceId}`);
          },
          saveProcessedPayment(record: PagoProcesadoRecord): void {
            tx.setDocument(`pagos_procesados/${record.paymentId}`, record, false);
          },
          updateProcessedPayment(paymentId: string, patch: Partial<PagoProcesadoRecord>): void {
            tx.updateDocument(`pagos_procesados/${paymentId}`, patch);
          },
          updateSubscriber(uid: string, patch: Partial<SuscriptorAdminRecord> & Record<string, any>): void {
            tx.updateDocument(`suscriptores/${uid}`, patch);
          },
          markPreferenceStatus(preferenceId: string, status: 'paid' | 'reverted', paymentId: string): void {
            tx.updateDocument(`preferencias_pago/${preferenceId}`, {
              status,
              paymentId,
              updatedAt: new Date().toISOString()
            });
          }
        };

        return fn(ctx);
      });
    }
  };
}
