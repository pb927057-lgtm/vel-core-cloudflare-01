import assert from 'node:assert/strict';
import {
  deactivateAccountAndDevicesAtomic,
  type DeviceTransactionContext,
  type DeviceTransactionStore
} from '../cloudflare/shared/deviceAuthService';
import type {
  AuthorizationRecord,
  DeviceLinkRecord,
  DeviceRecord,
  SuscriptorAdminRecord
} from '../cloudflare/shared/types';

const uid = 'firebase-uid-saga';
const linkId = 'link-saga-001';
const now = new Date('2026-12-11T15:00:00.000Z');

let subscriber: SuscriptorAdminRecord = {
  uid,
  estado: 'activo',
  plan: 'Suscripción mensual VEL',
  fechaAlta: '2026-12-01T00:00:00.000Z',
  venceEl: '2027-01-01T00:00:00.000Z',
  mpPreapprovalId: 'preapproval-saga'
};

const devices = new Map<string, DeviceRecord>();
const links = new Map<string, DeviceLinkRecord>();
const authorizations = new Map<string, AuthorizationRecord>();
let failNextFirestoreTransaction = true;

const core: DeviceRecord = {
  deviceId: 'VEL-CORE-AAAAAAAAAAAA',
  role: 'CORE',
  authUid: 'auth-core',
  publicKeySpkiBase64: 'public-core',
  signingPublicKeySpkiBase64: 'sign-core',
  fingerprint: 'CORE-FP',
  status: 'paired',
  activeLinkId: linkId,
  pairedPeerDeviceId: 'VEL-MOV-BBBBBBBBBBBB',
  subscriptionUid: uid,
  createdAt: now.toISOString(),
  lastSeenAt: now.toISOString(),
  updatedAt: now.toISOString(),
  revokedAt: null,
  revokedReason: null
};
const terminal: DeviceRecord = {
  ...core,
  deviceId: 'VEL-MOV-BBBBBBBBBBBB',
  role: 'TERMINAL',
  authUid: 'auth-terminal',
  publicKeySpkiBase64: 'public-terminal',
  signingPublicKeySpkiBase64: 'sign-terminal',
  fingerprint: 'TERMINAL-FP',
  pairedPeerDeviceId: core.deviceId
};
devices.set(core.deviceId, core);
devices.set(terminal.deviceId, terminal);

const link: DeviceLinkRecord = {
  linkId,
  coreDeviceId: core.deviceId,
  terminalDeviceId: terminal.deviceId,
  coreAuthUid: core.authUid,
  terminalAuthUid: terminal.authUid,
  coreFingerprint: core.fingerprint,
  terminalFingerprint: terminal.fingerprint,
  subscriptionUid: uid,
  status: 'active',
  sasVerified: true,
  createdAt: now.toISOString(),
  activatedAt: now.toISOString(),
  revokedAt: null,
  revokedByDeviceId: null,
  revocationReason: null
};
links.set(linkId, link);

const authorization: AuthorizationRecord = {
  authorizationId: linkId,
  linkId,
  coreDeviceId: core.deviceId,
  terminalDeviceId: terminal.deviceId,
  coreAuthUid: core.authUid,
  terminalAuthUid: terminal.authUid,
  subscriptionUid: uid,
  status: 'active',
  permissions: ['RELAY_CONNECT', 'E2EE_SESSION', 'SYNC_STATUS', 'REVOKE_PEER'],
  grantedAt: now.toISOString(),
  revokedAt: null,
  revokedByDeviceId: null,
  lastActivityAt: now.toISOString()
};
authorizations.set(linkId, authorization);

const store: DeviceTransactionStore = {
  async beginAccountDeactivation(targetUid, timestamp) {
    assert.equal(targetUid, uid);
    if (subscriber.estado === 'cancelado' && subscriber.bajaSolicitadaEl) return { ...subscriber };
    subscriber = {
      ...subscriber,
      estado: 'suspendido',
      bajaSolicitadaEl: subscriber.bajaSolicitadaEl || timestamp.toISOString(),
      ultimaActualizacion: timestamp.toISOString()
    };
    return { ...subscriber };
  },
  async completeAccountDeactivation(targetUid, timestamp) {
    assert.equal(targetUid, uid);
    assert.ok(subscriber.bajaSolicitadaEl);
    subscriber = {
      ...subscriber,
      estado: 'cancelado',
      venceEl: null,
      fechaProximoPago: null,
      mpPreferenceId: null,
      canceladoEl: subscriber.canceladoEl || timestamp.toISOString(),
      ultimaActualizacion: timestamp.toISOString()
    };
    return { ...subscriber };
  },
  async runTransaction<T>(fn: (ctx: DeviceTransactionContext) => Promise<T>): Promise<T> {
    if (failNextFirestoreTransaction) {
      failNextFirestoreTransaction = false;
      throw new Error('Firestore transaction failure injected.');
    }
    const ctx: DeviceTransactionContext = {
      async getDevice(id) { return devices.get(id) ? { ...devices.get(id)! } : null; },
      createDevice(record) { devices.set(record.deviceId, { ...record }); },
      updateDevice(id, patch) {
        const current = devices.get(id);
        if (current) devices.set(id, { ...current, ...patch });
      },
      async getLink(id) { return links.get(id) ? { ...links.get(id)! } : null; },
      createLink(record) { links.set(record.linkId, { ...record }); },
      updateLink(id, patch) {
        const current = links.get(id);
        if (current) links.set(id, { ...current, ...patch });
      },
      async getAuthorizationByLink(id) {
        return authorizations.get(id) ? { ...authorizations.get(id)! } : null;
      },
      createAuthorization(record) { authorizations.set(record.authorizationId, { ...record }); },
      updateAuthorization(id, patch) {
        const current = authorizations.get(id);
        if (current) authorizations.set(id, { ...current, ...patch });
      },
      async getSubscriberInTx() { return { ...subscriber }; },
      setSubscriberInTx() { throw new Error('D1 lifecycle state must not be written inside the Firestore transaction.'); },
      async findDevicesBySubscriptionUidInTx(targetUid) {
        return Array.from(devices.values())
          .filter((device) => device.subscriptionUid === targetUid)
          .map((device) => ({ ...device }));
      }
    };
    return fn(ctx);
  }
};

async function main() {
  await assert.rejects(
    () => deactivateAccountAndDevicesAtomic(store, uid, 'test_failure', now),
    /Firestore transaction failure injected/
  );

  assert.equal(subscriber.estado, 'suspendido', 'D1 must block subscription access before Firestore is attempted');
  assert.ok(subscriber.bajaSolicitadaEl, 'D1 must retain a retry marker');
  assert.equal(devices.get(core.deviceId)?.status, 'paired', 'uncommitted Firestore state must not be reported as revoked');
  assert.equal(links.get(linkId)?.status, 'active');

  const completed = await deactivateAccountAndDevicesAtomic(store, uid, 'test_failure', now);
  assert.equal(completed.ok, true);
  assert.equal(subscriber.estado, 'cancelado');
  assert.equal(subscriber.venceEl, null);
  assert.ok(subscriber.bajaSolicitadaEl);
  assert.equal(devices.get(core.deviceId)?.status, 'revoked');
  assert.equal(devices.get(terminal.deviceId)?.status, 'revoked');
  assert.equal(links.get(linkId)?.status, 'revoked');
  assert.equal(authorizations.get(linkId)?.status, 'revoked');

  const retried = await deactivateAccountAndDevicesAtomic(store, uid, 'test_repeat', now);
  assert.equal(retried.ok, true, 'a completed deactivation must be idempotent');
  assert.equal(subscriber.estado, 'cancelado');

  console.log('✓ D1 suspension is committed before Firestore revocation.');
  console.log('✓ Firestore failure leaves the account fail-closed and retryable.');
  console.log('✓ Retry revokes devices, links and authorizations, then finalizes D1.');
  console.log('✓ Repeating a completed deactivation is idempotent.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
