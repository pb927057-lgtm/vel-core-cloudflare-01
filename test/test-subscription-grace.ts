import {
  evaluateSubscriberAccess,
  GRACE_PERIOD_MS
} from '../cloudflare/shared/subscriptionAccess';
import { calculateThirtyDayRenewal, THIRTY_DAYS_MS } from '../cloudflare/shared/paymentRenewalService';
import { evaluateSubscriberAccess as evaluateRelaySubscriberAccess } from '../server-vel-repo/shared/subscriptionAccess';
import type { SuscriptorAdminRecord } from '../cloudflare/shared/types';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[FAIL] ${message}`);
  console.log(`[PASS] ${message}`);
}

const expiry = new Date('2026-01-01T00:00:00.000Z');
const subscriber: SuscriptorAdminRecord = {
  uid: 'test-user',
  estado: 'activo',
  plan: 'Suscripción mensual VEL',
  fechaAlta: '2025-12-01T00:00:00.000Z',
  venceEl: expiry.toISOString(),
  modalidadComercial: 'manual_30d',
  fechaInicioGracia: null
};

assert(GRACE_PERIOD_MS === 10 * 24 * 60 * 60 * 1000, 'La tolerancia comercial de Cloudflare es de exactamente 10 días');
assert(evaluateRelaySubscriberAccess(subscriber, new Date(expiry.getTime() + 9 * 24 * 60 * 60 * 1000)).active, 'El Relay mantiene activo el servicio durante la tolerancia de 10 días');

const day9 = new Date(expiry.getTime() + 9 * 24 * 60 * 60 * 1000);
const accessDay9 = evaluateSubscriberAccess(subscriber, day9);
assert(accessDay9.active, 'El servicio permanece activo durante el día 9 de tolerancia');
assert(accessDay9.estado === 'en_gracia', 'El estado cambia a en_gracia al vencer el período abonado');
assert(accessDay9.shouldPersistEstado === 'en_gracia', 'La transición a en_gracia queda marcada para persistencia');

const day10 = new Date(expiry.getTime() + GRACE_PERIOD_MS);
const accessDay10 = evaluateSubscriberAccess(subscriber, day10);
assert(!accessDay10.active, 'El acceso se suspende al cumplirse los 10 días completos');
assert(accessDay10.estado === 'suspendido', 'El estado final tras la tolerancia es suspendido');

const previouslySuspended: SuscriptorAdminRecord = {
  ...subscriber,
  estado: 'suspendido'
};
assert(
  evaluateSubscriberAccess(previouslySuspended, day9).active,
  'Una cuenta suspendida por la regla anterior de 7 días recupera la tolerancia hasta el día 10'
);

const graceSubscriber: SuscriptorAdminRecord = {
  ...subscriber,
  estado: 'en_gracia'
};
assert(
  evaluateSubscriberAccess(graceSubscriber, day9).active,
  'Un suscriptor ya marcado en_gracia conserva el acceso dentro del plazo'
);
assert(
  !evaluateSubscriberAccess(graceSubscriber, day10).active,
  'Un suscriptor ya marcado en_gracia queda suspendido al finalizar el plazo'
);

const renewalDuringGrace = calculateThirtyDayRenewal(expiry.toISOString(), day9);
assert(
  renewalDuringGrace.newVenceEl === new Date(day9.getTime() + THIRTY_DAYS_MS).toISOString(),
  'El pago durante la tolerancia inicia 30 días completos desde la fecha del pago'
);
assert(
  renewalDuringGrace.baseUsed === 'fecha_actual',
  'La renovación durante tolerancia toma como base la fecha actual del pago'
);

const day11 = new Date(expiry.getTime() + 11 * 24 * 60 * 60 * 1000);
const renewalAfterSuspension = calculateThirtyDayRenewal(expiry.toISOString(), day11);
assert(
  renewalAfterSuspension.newVenceEl === new Date(day11.getTime() + THIRTY_DAYS_MS).toISOString(),
  'Un pago posterior a la suspensión inicia un nuevo período de 30 días desde el pago'
);
assert(
  renewalAfterSuspension.baseUsed === 'fecha_actual',
  'La renovación posterior a la tolerancia toma como base la fecha actual'
);

console.log('Pruebas de tolerancia VEL completadas correctamente.');
