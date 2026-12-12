import assert from 'node:assert/strict';
import {
  clearFirebaseJwksCacheForTests,
  clearOAuthTokenCacheForTests,
  FirestoreRestClient,
  isNonAnonymousFirebaseToken,
  isUserAdmin,
  normalizePemPrivateKey,
  verifyUserTokenStrict
} from '../cloudflare/shared/firebaseRest';
import {
  ConsumedSubscriptionPassRecord,
  createFirestoreRestDeviceStore,
  deactivateAccountAndDevicesAtomic,
  DeviceTransactionStore
} from '../cloudflare/shared/deviceAuthService';
import { createFirestoreRestPaymentStore, processVerifiedPaymentAtomic } from '../cloudflare/shared/paymentRenewalService';
import { verifyMpWebhookSignature } from '../cloudflare/shared/mercadopago';
import {
  createSubscriptionPass,
  verifySubscriptionPass
} from '../cloudflare/shared/subscriptionAccess';
import {
  OFFICIAL_CONTRACT_URL,
  OFFICIAL_CONTRACT_VERSION,
  type AuthorizationRecord,
  type CloudflareEnv,
  type DeviceLinkRecord,
  type DeviceRecord,
  type PagoProcesadoRecord,
  type PricingConfig,
  type SuscriptorAdminRecord
} from '../cloudflare/shared/types';
import {
  bytesToBase64,
  bytesToBase64Url,
  bytesToHex,
  hmacSha256Bytes,
  sha256Bytes,
  toExactArrayBuffer,
  utf8ToBytes
} from '../cloudflare/shared/webCrypto';

import { handleRelayConfig } from '../functions/api/relay-config';
import { handleRegisterDevice } from '../functions/api/register-device';
import { handleDeviceSession } from '../functions/api/device-session';
import { handlePairingConfirm } from '../functions/api/pairing-confirm';
import { handleRevokeDevice } from '../functions/api/revoke-device';
import { handleVerifyDeviceToken } from '../functions/api/verify-device-token';
import { handleGetPricing } from '../functions/api/get-pricing';
import { handleAdminPricing } from '../functions/api/admin-pricing';
import { getPricingHistory, updatePricing } from '../cloudflare/shared/pricingService';
import {
  defaultHasAcceptedContract,
  handleCreatePreference
} from '../functions/api/create-preference';
import { handlePaymentWebhook } from '../functions/api/payment-webhook';
import { handleCreateSubscription } from '../functions/api/create-subscription';
import { handleLegacyPreapprovalWebhook } from '../functions/api/mercadopago-webhook';
import { handleCancelSubscription } from '../functions/api/cancel-subscription';
import { handleDownloadPackage } from '../functions/api/download-package';
import {
  defaultRecordContractAcceptance,
  handleAccountRequest
} from '../functions/api/account';
import {
  bindCommercialAccountToDevice,
  SUBSCRIPTION_PASS_CONFIG_KEY,
  syncPersistedDeviceSession
} from '../src/services/deviceIdentityService';

let passed = 0;
let total = 0;

async function runCheck(name: string, fn: () => Promise<void> | void): Promise<void> {
  total++;
  try {
    await fn();
    passed++;
    console.log(`✓ [PASS] ${name}`);
  } catch (err: any) {
    console.error(`✗ [FAIL] ${name}: ${err?.stack || err?.message || err}`);
    process.exitCode = 1;
  }
}

function createMemoryDeviceStore(initialSub?: SuscriptorAdminRecord): DeviceTransactionStore {
  const devices = new Map<string, DeviceRecord>();
  const links = new Map<string, DeviceLinkRecord>();
  const auths = new Map<string, AuthorizationRecord>();
  const subs = new Map<string, SuscriptorAdminRecord>();
  const consumedPasses = new Map<string, ConsumedSubscriptionPassRecord>();
  if (initialSub) subs.set(initialSub.uid, { ...initialSub });

  return {
    async runTransaction(fn) {
      let hasWritten = false;
      const assertReadBeforeWrite = () => {
        if (hasWritten) throw new Error('Firestore transaction attempted a read after its first write.');
      };
      return fn({
        async getDevice(id) {
          assertReadBeforeWrite();
          const d = devices.get(id);
          return d ? { ...d } : null;
        },
        createDevice(record) {
          hasWritten = true;
          devices.set(record.deviceId, { ...record });
        },
        updateDevice(id, patch) {
          hasWritten = true;
          const cur = devices.get(id);
          if (cur) devices.set(id, { ...cur, ...patch });
        },
        async getLink(linkId) {
          assertReadBeforeWrite();
          const l = links.get(linkId);
          return l ? { ...l } : null;
        },
        createLink(record) {
          hasWritten = true;
          links.set(record.linkId, { ...record });
        },
        updateLink(linkId, patch) {
          hasWritten = true;
          const cur = links.get(linkId);
          if (cur) links.set(linkId, { ...cur, ...patch });
        },
        async getAuthorizationByLink(linkId) {
          assertReadBeforeWrite();
          const a = auths.get(linkId);
          return a ? { ...a } : null;
        },
        createAuthorization(record) {
          hasWritten = true;
          auths.set(record.authorizationId, { ...record });
        },
        updateAuthorization(authId, patch) {
          hasWritten = true;
          const cur = auths.get(authId);
          if (cur) auths.set(authId, { ...cur, ...patch });
        },
        async getConsumedSubscriptionPass(passId) {
          assertReadBeforeWrite();
          const p = consumedPasses.get(passId);
          return p ? { ...p } : null;
        },
        createConsumedSubscriptionPass(record) {
          hasWritten = true;
          consumedPasses.set(record.passId, { ...record });
        },
        async getSubscriberInTx(uid) {
          assertReadBeforeWrite();
          const s = subs.get(uid);
          return s ? { ...s } : null;
        },
        setSubscriberInTx(uid, record, merge) {
          hasWritten = true;
          const cur = subs.get(uid);
          subs.set(uid, merge && cur ? ({ ...cur, ...record } as SuscriptorAdminRecord) : ({ ...record } as SuscriptorAdminRecord));
        },
        async findDevicesBySubscriptionUidInTx(subscriptionUid) {
          assertReadBeforeWrite();
          return Array.from(devices.values())
            .filter((d) => d.subscriptionUid === subscriptionUid)
            .map((d) => ({ ...d }));
        }
      });
    },
    async getSubscriber(uid) {
      const s = subs.get(uid);
      return s ? { ...s } : null;
    },
    async updateSubscriberStatus(uid, patch) {
      const s = subs.get(uid);
      if (s) subs.set(uid, { ...s, ...patch });
    },
    async deleteLegacyAccountEmails(uid) {
      const s = subs.get(uid);
      if (s) {
        const clean = { ...s };
        delete clean.email;
        subs.set(uid, clean);
      }
    },
    async listDevicesBySubscriptionUid(subscriptionUid) {
      return Array.from(devices.values())
        .filter((d) => d.subscriptionUid === subscriptionUid)
        .map((d) => ({ ...d }));
    },
    async hasAcceptedContract() {
      return false;
    }
  };
}

async function makeSignedFirebaseToken(
  privateKey: CryptoKey,
  kid: string,
  payloadOverrides: Record<string, any> = {},
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<string> {
  const header = { alg: 'RS256', kid, typ: 'JWT' };
  const payload = {
    aud: 'proyecto-vel',
    iss: 'https://securetoken.google.com/proyecto-vel',
    sub: 'USR_CF_TEST_01',
    email: 'suscriptor@vel.test',
    iat: nowSec - 10,
    auth_time: nowSec - 10,
    exp: nowSec + 3600,
    ...payloadOverrides
  };
  const hB64 = bytesToBase64Url(utf8ToBytes(JSON.stringify(header)));
  const pB64 = bytesToBase64Url(utf8ToBytes(JSON.stringify(payload)));
  const unsigned = `${hB64}.${pB64}`;
  const sig = await globalThis.crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    toExactArrayBuffer(utf8ToBytes(unsigned))
  );
  return `${unsigned}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

async function generateDeviceSpkiAndFingerprint(): Promise<{
  spkiBase64: string;
  signingSpkiBase64: string;
  fingerprint: string;
}> {
  const kp1 = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const kp2 = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spki1 = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', kp1.publicKey));
  const spki2 = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', kp2.publicKey));
  const digest = await sha256Bytes(spki1);
  const fingerprint = Array.from(digest)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');
  return {
    spkiBase64: bytesToBase64(spki1),
    signingSpkiBase64: bytesToBase64(spki2),
    fingerprint
  };
}

function derPkcs8ToPem(pkcs8Bytes: Uint8Array): string {
  const b64 = bytesToBase64(pkcs8Bytes);
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
}

async function main() {
  console.log('====================================================');
  console.log('PRUEBAS DE MIGRACIÓN CLOUDFLARE PAGES + FUNCTIONS (VEL 0.1)');
  console.log('====================================================\n');

  const rsaPair = await globalThis.crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  );
  const pubJwk = (await globalThis.crypto.subtle.exportKey('jwk', rsaPair.publicKey)) as JsonWebKey & {
    kid?: string;
  };
  pubJwk.kid = 'vel-test-kid-1';
  const pkcs8ServiceBytes = new Uint8Array(
    await globalThis.crypto.subtle.exportKey('pkcs8', rsaPair.privateKey)
  );
  const servicePem = derPkcs8ToPem(pkcs8ServiceBytes);

  const mockJwksFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify({ keys: [pubJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' }
      });
    }
    throw new Error(`Fetch inesperado en mockJwksFetch: ${url}`);
  };

  await runCheck('1. verifyUserTokenStrict con RS256 Web Crypto + JWKS valida token legítimo y rechaza alterados/expirados', async () => {
    clearFirebaseJwksCacheForTests();
    const nowSec = Math.floor(Date.now() / 1000);
    const validJwt = await makeSignedFirebaseToken(rsaPair.privateKey, 'vel-test-kid-1', { admin: true }, nowSec);
    const okRes = await verifyUserTokenStrict(`Bearer ${validJwt}`, { FIREBASE_PROJECT_ID: 'proyecto-vel' }, {
      nowMs: nowSec * 1000,
      fetchFn: mockJwksFetch
    });
    assert.equal(okRes.authenticated, true);
    if (okRes.authenticated) {
      assert.equal(okRes.uid, 'USR_CF_TEST_01');
      assert.equal(okRes.email, 'suscriptor@vel.test');
      assert.equal(okRes.claims.admin, true);
    }

    const expiredJwt = await makeSignedFirebaseToken(
      rsaPair.privateKey,
      'vel-test-kid-1',
      { exp: nowSec - 60 },
      nowSec
    );
    const expRes = await verifyUserTokenStrict(`Bearer ${expiredJwt}`, { FIREBASE_PROJECT_ID: 'proyecto-vel' }, {
      nowMs: nowSec * 1000,
      fetchFn: mockJwksFetch
    });
    assert.equal(expRes.authenticated, false);

    const wrongAudJwt = await makeSignedFirebaseToken(
      rsaPair.privateKey,
      'vel-test-kid-1',
      { aud: 'otro-proyecto' },
      nowSec
    );
    const audRes = await verifyUserTokenStrict(`Bearer ${wrongAudJwt}`, { FIREBASE_PROJECT_ID: 'proyecto-vel' }, {
      nowMs: nowSec * 1000,
      fetchFn: mockJwksFetch
    });
    assert.equal(audRes.authenticated, false);

    const parts = validJwt.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -4)}AAAA`;
    const tamperedRes = await verifyUserTokenStrict(`Bearer ${tampered}`, { FIREBASE_PROJECT_ID: 'proyecto-vel' }, {
      nowMs: nowSec * 1000,
      fetchFn: mockJwksFetch
    });
    assert.equal(tamperedRes.authenticated, false);
  });

  await runCheck('2. normalizePemPrivateKey + FirestoreRestClient ejecuta transacción atómica (beginTransaction, read, query, commit, rollback y retry 409)', async () => {
    clearOAuthTokenCacheForTests();
    const canonical = normalizePemPrivateKey(servicePem.replace(/\n/g, '\\n'));
    assert.ok(canonical.startsWith('-----BEGIN PRIVATE KEY-----\n'));

    let commitCalls = 0;
    let rollbackCalls = 0;
    let deleteFieldCalls = 0;
    let lastCommitBody: any = null;
    const mockFirestoreFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock-oauth-token', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.endsWith(':beginTransaction')) {
        return new Response(JSON.stringify({ transaction: `tx_${commitCalls + 1}` }), { status: 200 });
      }
      if (url.includes('/documents/suscriptores/USR_TX?transaction=')) {
        return new Response(
          JSON.stringify({
            name: 'projects/proyecto-vel/databases/(default)/documents/suscriptores/USR_TX',
            fields: {
              uid: { stringValue: 'USR_TX' },
              estado: { stringValue: 'activo' },
              venceEl: { stringValue: '2026-12-20T00:00:00.000Z' }
            }
          }),
          { status: 200 }
        );
      }
      if (url.endsWith(':runQuery')) {
        const queryBody = JSON.parse(String(init?.body || '{}'));
        const collectionId = queryBody?.structuredQuery?.from?.[0]?.collectionId;
        const isPreferenceQuery = collectionId === 'preferencias_pago';
        return new Response(
          JSON.stringify([
            {
              document: {
                name: isPreferenceQuery
                  ? 'projects/proyecto-vel/databases/(default)/documents/preferencias_pago/PRF_1'
                  : 'projects/proyecto-vel/databases/(default)/documents/pagos_procesados/PAY_1',
                fields: isPreferenceQuery
                  ? { uid: { stringValue: 'USR_TX' }, email: { stringValue: 'legacy@vel.test' } }
                  : {
                      paymentId: { stringValue: 'PAY_1' },
                      uid: { stringValue: 'USR_TX' },
                      status: { stringValue: 'approved' },
                      grantedDays: { integerValue: '30' }
                    }
              }
            }
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith(':commit')) {
        commitCalls++;
        lastCommitBody = JSON.parse(String(init?.body || '{}'));
        if (commitCalls === 1) {
          return new Response(JSON.stringify({ error: { message: 'ABORTED' } }), { status: 409 });
        }
        return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
      }
      if (url.endsWith(':rollback')) {
        rollbackCalls++;
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (
        url.includes('/documents/suscriptores/USR_TX?currentDocument.exists=true') ||
        url.includes('/documents/preferencias_pago/PRF_1?currentDocument.exists=true')
      ) {
        deleteFieldCalls++;
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: `Not mocked: ${url}` } }), { status: 404 });
    };

    const client = new FirestoreRestClient(
      {
        projectId: 'proyecto-vel',
        clientEmail: 'firebase-adminsdk@proyecto-vel.iam.gserviceaccount.com',
        privateKey: canonical
      },
      mockFirestoreFetch
    );

    const paymentStore = createFirestoreRestPaymentStore(client);
    const txOut = await paymentStore.runTransaction(async (ctx) => {
      const sub = await ctx.getSubscriber('USR_TX');
      const pays = await ctx.getSubscriberPayments('USR_TX');
      ctx.updateSubscriber('USR_TX', { ultimaActualizacion: '2026-11-24T12:00:00.000Z' });
      return { sub, pays };
    });
    assert.equal(commitCalls, 2); // reintentó una vez ante HTTP 409
    assert.equal(txOut.sub?.estado, 'activo');
    assert.equal(txOut.pays.length, 1);
    assert.equal(txOut.pays[0].grantedDays, 30);
    assert.ok(Array.isArray(lastCommitBody.writes) && lastCommitBody.writes.length === 1);

    const deviceStore = createFirestoreRestDeviceStore(client);
    assert.ok(deviceStore);
    await client.deleteDocumentFields('suscriptores/USR_TX', ['email']);
    assert.equal(deleteFieldCalls, 1, 'Firestore debe poder borrar el campo email existente');
    await deviceStore.deleteLegacyAccountEmails?.('USR_TX');
    assert.equal(
      deleteFieldCalls,
      3,
      'La limpieza de cuenta elimina email del suscriptor y de sus preferencias de pago heredadas'
    );

    await assert.rejects(
      () =>
        client.runTransaction(async () => {
          throw new Error('Falla controlada');
        }),
      /Falla controlada/
    );
    assert.equal(rollbackCalls, 1);
  });

  await runCheck('3. Web Crypto HMAC-SHA256 para Mercado Pago x-signature y pase vel_pass', async () => {
    const env: CloudflareEnv = {
      MP_WEBHOOK_SECRET: 'cf_mp_secret_1234567890',
      VEL_ACTIVATION_SECRET: 'cf_vel_activation_secret_01'
    };
    const nowMs = Date.UTC(2026, 10, 24, 10, 0, 0);
    const tsSec = Math.floor(nowMs / 1000).toString();
    const manifest = `id:pay_9988;request-id:req-cf-1;ts:${tsSec};`;
    const sigHex = bytesToHex(await hmacSha256Bytes(env.MP_WEBHOOK_SECRET!, manifest));

    const valid = await verifyMpWebhookSignature(`ts=${tsSec},v1=${sigHex}`, 'req-cf-1', 'PAY_9988', env, { nowMs });
    assert.equal(valid.isValid, true);

    const invalid = await verifyMpWebhookSignature(`ts=${tsSec},v1=${'0'.repeat(64)}`, 'req-cf-1', 'PAY_9988', env, { nowMs });
    assert.equal(invalid.isValid, false);

    const pass = await createSubscriptionPass('USR_SUB_1', new Date(nowMs), undefined, undefined, env);
    assert.ok(pass);
    const verifiedPass = await verifySubscriptionPass(pass!, new Date(nowMs + 1000), undefined, env);
    assert.equal(verifiedPass.valid, true);
    assert.equal(verifiedPass.uid, 'USR_SUB_1');
  });

  await runCheck('4. /api/relay-config (handleRelayConfig)', async () => {
    const unconf = await handleRelayConfig({
      request: new Request('https://proyecto-vel.pages.dev/api/relay-config', { method: 'GET' }),
      env: {}
    });
    assert.equal(unconf.status, 200);
    assert.equal((await unconf.json()).configured, false);

    const disabledLegacy = await handleRelayConfig({
      request: new Request('https://proyecto-vel.pages.dev/api/relay-config', { method: 'GET' }),
      env: { VEL_RELAY_WSS_URL: 'wss://server-vel.onrender.com' }
    });
    assert.equal(disabledLegacy.status, 200);
    assert.equal((await disabledLegacy.json()).configured, false);

    const conf = await handleRelayConfig({
      request: new Request('https://proyecto-vel.pages.dev/api/relay-config', { method: 'GET' }),
      env: { VEL_DURABLE_RELAY_ENABLED: 'true' }
    });
    const confBody = await conf.json();
    assert.equal(conf.status, 200);
    assert.equal(confBody.configured, true);
    assert.equal(confBody.wssUrl, 'wss://proyecto-vel.pages.dev/api/relay');
    assert.equal(confBody.source, 'cloudflare_durable_object');

    const badMethod = await handleRelayConfig({
      request: new Request('https://proyecto-vel.pages.dev/api/relay-config', { method: 'POST' }),
      env: {}
    });
    assert.equal(badMethod.status, 405);
  });

  await runCheck('5. /api/register-device, /api/device-session, /api/pairing-confirm, /api/verify-device-token, /api/revoke-device', async () => {
    const env: CloudflareEnv = { VEL_ACTIVATION_SECRET: 'cf_vel_activation_secret_01' };
    const now = new Date('2026-11-24T12:00:00.000Z');
    const subPassCore = await createSubscriptionPass('USR_OWNER_1', now, undefined, undefined, env, {
      deviceId: 'VEL-CORE-AABBCCDDEEFF'
    });
    const subPassMov = await createSubscriptionPass('USR_OWNER_1', now, undefined, undefined, env, {
      deviceId: 'VEL-MOV-112233445566'
    });
    const store = createMemoryDeviceStore({
      uid: 'USR_OWNER_1',
      email: 'owner@vel.test',
      estado: 'activo',
      plan: 'Suscripción mensual VEL',
      fechaAlta: '2026-11-01T00:00:00.000Z',
      venceEl: '2026-12-20T00:00:00.000Z'
    });

    const coreKeys = await generateDeviceSpkiAndFingerprint();
    const movKeys = await generateDeviceSpkiAndFingerprint();

    const regCore = await handleRegisterDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/register-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'VEL-CORE-AABBCCDDEEFF',
            role: 'CORE',
            publicKeySpkiBase64: coreKeys.spkiBase64,
            signingPublicKeySpkiBase64: coreKeys.signingSpkiBase64,
            fingerprint: coreKeys.fingerprint,
            subscriptionPass: subPassCore
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(regCore.status, 201);
    const regCoreBody = await regCore.json();
    assert.equal(regCoreBody.device.subscriptionUid, 'USR_OWNER_1');

    // Intento duplicado debe dar 409
    const dupCore = await handleRegisterDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/register-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'VEL-CORE-AABBCCDDEEFF',
            role: 'CORE',
            publicKeySpkiBase64: coreKeys.spkiBase64,
            signingPublicKeySpkiBase64: coreKeys.signingSpkiBase64,
            fingerprint: coreKeys.fingerprint
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store
      }
    );
    assert.equal(dupCore.status, 409);

    // Registro TERMINAL con su propio pase único de la misma cuenta
    const regMov = await handleRegisterDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/register-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok2', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'VEL-MOV-112233445566',
            role: 'TERMINAL',
            publicKeySpkiBase64: movKeys.spkiBase64,
            signingPublicKeySpkiBase64: movKeys.signingSpkiBase64,
            fingerprint: movKeys.fingerprint,
            subscriptionPass: subPassMov
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_MOV_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(regMov.status, 201);
    assert.equal((await regMov.json()).device.subscriptionUid, 'USR_OWNER_1');

    // Un pase firmado no debe vincular ni consumirse antes de que el webhook acredite el pago.
    const pendingUid = 'USR_PENDING_PASS_1';
    const pendingPass = await createSubscriptionPass(pendingUid, now, undefined, undefined, env);
    const pendingStore = createMemoryDeviceStore({
      uid: pendingUid,
      email: 'pending@vel.test',
      estado: 'pendiente_pago',
      plan: 'Suscripción mensual VEL',
      fechaAlta: now.toISOString(),
      venceEl: null
    });
    const pendingKeys = await generateDeviceSpkiAndFingerprint();
    const pendingReg = await handleRegisterDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/register-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer pending-device-token', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'VEL-CORE-998877665544',
            role: 'CORE',
            publicKeySpkiBase64: pendingKeys.spkiBase64,
            signingPublicKeySpkiBase64: pendingKeys.signingSpkiBase64,
            fingerprint: pendingKeys.fingerprint,
            subscriptionPass: pendingPass
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_PENDING_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => pendingStore,
        nowProvider: () => now
      }
    );
    assert.equal(pendingReg.status, 201);
    assert.equal((await pendingReg.json()).device.subscriptionUid, null);

    const pendingBind = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session', {
          method: 'POST',
          headers: { Authorization: 'Bearer pending-device-token', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bind_subscription',
            deviceId: 'VEL-CORE-998877665544',
            subscriptionPass: pendingPass
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_PENDING_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => pendingStore,
        nowProvider: () => now
      }
    );
    assert.equal(pendingBind.status, 403);
    assert.equal((await pendingBind.json()).code, 'SUBSCRIPTION_NOT_ACTIVE');

    // Tras la acreditación del webhook, el mismo pase pendiente debe poder canjearse.
    await pendingStore.runTransaction(async (tx) => {
      const current = await tx.getSubscriberInTx?.(pendingUid);
      assert.ok(current);
      tx.setSubscriberInTx?.(pendingUid, {
        ...current!,
        estado: 'activo',
        venceEl: '2026-12-24T12:00:00.000Z'
      }, true);
    });
    const approvedBind = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session', {
          method: 'POST',
          headers: { Authorization: 'Bearer pending-device-token', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bind_subscription',
            deviceId: 'VEL-CORE-998877665544',
            subscriptionPass: pendingPass
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_PENDING_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => pendingStore,
        nowProvider: () => now
      }
    );
    assert.equal(approvedBind.status, 200);
    assert.equal((await approvedBind.json()).device.subscriptionUid, pendingUid);

    // Un pase canjeado no puede volver a utilizarse en otro intento.
    const noLedgerStore: DeviceTransactionStore = {
      ...pendingStore,
      runTransaction: async (fn: any) =>
        pendingStore.runTransaction((ctx: any) =>
          fn({
            ...ctx,
            getConsumedSubscriptionPass: undefined,
            createConsumedSubscriptionPass: undefined
          })
        )
    };
    const unavailableLedgerBind = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session', {
          method: 'POST',
          headers: { Authorization: 'Bearer pending-device-token', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bind_subscription',
            deviceId: 'VEL-CORE-998877665544',
            subscriptionPass: pendingPass
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_PENDING_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => noLedgerStore,
        nowProvider: () => now
      }
    );
    assert.equal(unavailableLedgerBind.status, 503);
    assert.equal((await unavailableLedgerBind.json()).code, 'SUBSCRIPTION_PASS_LEDGER_UNAVAILABLE');

    const duplicateBind = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session', {
          method: 'POST',
          headers: { Authorization: 'Bearer pending-device-token', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bind_subscription',
            deviceId: 'VEL-CORE-998877665544',
            subscriptionPass: pendingPass
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_PENDING_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => pendingStore,
        nowProvider: () => now
      }
    );
    assert.equal(duplicateBind.status, 403);
    assert.equal((await duplicateBind.json()).code, 'PASS_ALREADY_USED');

    // Emparejamiento atómico con SAS verificado
    const pairRes = await handlePairingConfirm(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/pairing-confirm', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            linkId: 'LNK-CF-01',
            coreDeviceId: 'VEL-CORE-AABBCCDDEEFF',
            terminalDeviceId: 'VEL-MOV-112233445566',
            corePublicKeySpkiBase64: coreKeys.spkiBase64,
            terminalPublicKeySpkiBase64: movKeys.spkiBase64,
            sasVerified: true
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(pairRes.status, 200);
    const pairBody = await pairRes.json();
    assert.equal(pairBody.authorization.status, 'active');

    // device-session GET con estado de suscripción
    const sessRes = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session?deviceId=VEL-CORE-AABBCCDDEEFF', {
          method: 'GET',
          headers: { Authorization: 'Bearer tok' }
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(sessRes.status, 200);
    const sessBody = await sessRes.json();
    assert.equal(sessBody.subscriptionStatus.active, true);

    // verify-device-token para Relay
    const verRes = await handleVerifyDeviceToken(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/verify-device-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            firebaseIdToken: 'tok',
            deviceId: 'VEL-CORE-AABBCCDDEEFF',
            peerDeviceId: 'VEL-MOV-112233445566'
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(verRes.status, 200);
    assert.equal((await verRes.json()).valid, true);

    // Un CORE no puede revocar un terminal ajeno indicando un ID arbitrario.
    const foreignRevRes = await handleRevokeDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/revoke-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            coreDeviceId: 'VEL-CORE-AABBCCDDEEFF',
            targetTerminalId: 'VEL-MOV-999988887777'
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(foreignRevRes.status, 403);
    assert.equal((await foreignRevRes.json()).code, 'PEER_MISMATCH');

    // revoke-device revoca TERMINAL pero preserva CORE
    const revRes = await handleRevokeDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/revoke-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            coreDeviceId: 'VEL-CORE-AABBCCDDEEFF',
            targetTerminalId: 'VEL-MOV-112233445566'
          })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_CORE_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(revRes.status, 200);
    const revBody = await revRes.json();
    assert.equal(revBody.coreDevice.status, 'registered');

    // TERMINAL revocado es rechazado por verify-device-token
    const verMovAfterRevoke = await handleVerifyDeviceToken(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/verify-device-token', {
          method: 'POST',
          headers: { Authorization: 'Bearer tok2', 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: 'VEL-MOV-112233445566' })
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'AUTH_MOV_UID', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(verMovAfterRevoke.status, 403);
    assert.equal((await verMovAfterRevoke.json()).code, 'DEVICE_REVOKED');
  });

  await runCheck('6. /api/get-pricing y /api/admin-pricing', async () => {
    const pricing: PricingConfig = {
      monto: 4500,
      moneda: 'ARS',
      periodicidad: 'mensual',
      actualizadoEl: '2026-11-24T00:00:00.000Z'
    };
    const pubPrice = await handleGetPricing(
      { request: new Request('https://proyecto-vel.pages.dev/api/get-pricing'), env: {} },
      { getPricing: async () => pricing }
    );
    assert.equal(pubPrice.status, 200);
    assert.equal((await pubPrice.json()).pricing.monto, 4500);

    const noCredsPrice = await handleGetPricing({
      request: new Request('https://proyecto-vel.pages.dev/api/get-pricing'),
      env: {}
    });
    assert.equal(noCredsPrice.status, 503);

    const deniedAdmin = await handleAdminPricing(
      { request: new Request('https://proyecto-vel.pages.dev/api/admin-pricing'), env: {} },
      { verifyToken: async () => ({ uid: 'u1', email: 'normal@user.com', claims: {} }) }
    );
    assert.equal(deniedAdmin.status, 403);

    const unverifiedAdmin = await handleAdminPricing(
      { request: new Request('https://proyecto-vel.pages.dev/api/admin-pricing'), env: {} },
      {
        verifyToken: async () => ({
          uid: 'adm-unverified',
          email: 'admin@vel.com',
          claims: {
            email: 'admin@vel.com',
            email_verified: false,
            firebase: { sign_in_provider: 'emailLink' },
            admin: true
          }
        })
      }
    );
    assert.equal(unverifiedAdmin.status, 403);
    assert.equal((await unverifiedAdmin.json()).code, 'EMAIL_NOT_VERIFIED');

    const validAdminClaims = {
      email: 'admin@vel.com',
      email_verified: true,
      firebase: { sign_in_provider: 'emailLink' },
      admin: true
    };
    assert.equal(isNonAnonymousFirebaseToken(validAdminClaims), true);
    assert.equal(isUserAdmin('admin@vel.com', validAdminClaims), true);

    const initAdmin = await handleAdminPricing(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/admin-pricing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'initialize', monto: 5000, moneda: 'ARS' })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({ uid: 'adm1', email: 'admin@vel.com', claims: { email: 'admin@vel.com', email_verified: true, firebase: { sign_in_provider: 'emailLink' }, admin: true } }),
        initPricing: async (monto, moneda, adminEmail) => ({
          created: true,
          alreadyInitialized: false,
          pricing: { monto, moneda, periodicidad: 'mensual', actualizadoEl: '2026-11-24T00:00:00.000Z', actualizadoPor: adminEmail }
        })
      }
    );
    assert.equal(initAdmin.status, 201, JSON.stringify(await initAdmin.clone().json()));

    const d1CurrentRow = {
      singleton_id: 1,
      amount: 500,
      currency: 'ARS',
      periodicity: 'mensual',
      updated_at: '2026-12-10T10:00:00.000Z',
      updated_by: 'seed-dev',
      change_reason: 'Tarifa temporal de pruebas'
    };
    const d1HistoryRows = [{
      id: 'history-dev-001',
      ...d1CurrentRow,
      timestamp: '2026-12-10T10:00:00.000Z'
    }];
    const makeD1PricingMock = (currentRow: any, historyRows: any[] = []) => ({
      prepare(_query: string) {
        const statement: any = {
          bind(..._values: unknown[]) { return statement; },
          async first() { return currentRow; },
          async all() { return { results: historyRows, success: true }; },
          async run() { return { success: true }; }
        };
        return statement;
      }
    });
    const d1Env: CloudflareEnv = {
      VEL_DB: makeD1PricingMock(d1CurrentRow, d1HistoryRows) as any,
      VEL_D1_PRICING_READ_ONLY: 'true'
    };

    const d1PublicPrice = await handleGetPricing({
      request: new Request('https://vel-dev-build.pb927057.workers.dev/api/get-pricing'),
      env: d1Env
    });
    assert.equal(d1PublicPrice.status, 200, 'D1 pricing read must not require Firebase Admin service credentials');
    assert.equal((await d1PublicPrice.json()).pricing.monto, 500);

    const d1History = await getPricingHistory(10, d1Env);
    assert.equal(d1History.length, 1);
    assert.equal(d1History[0].id, 'history-dev-001');
    assert.equal(d1History[0].monto, 500);

    const d1AdminGet = await handleAdminPricing(
      {
        request: new Request('https://vel-dev-build.pb927057.workers.dev/api/admin-pricing'),
        env: d1Env
      },
      {
        verifyToken: async () => ({
          uid: 'adm-d1',
          email: 'admin@vel.com',
          claims: validAdminClaims
        })
      }
    );
    assert.equal(d1AdminGet.status, 200);
    const d1AdminBody = await d1AdminGet.json();
    assert.equal(d1AdminBody.current.monto, 500);
    assert.equal(d1AdminBody.history[0].id, 'history-dev-001');

    let d1WriteAttempted = false;
    const d1AdminPost = await handleAdminPricing(
      {
        request: new Request('https://vel-dev-build.pb927057.workers.dev/api/admin-pricing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update', monto: 900, moneda: 'ARS' })
        }),
        env: d1Env
      },
      {
        verifyToken: async () => ({
          uid: 'adm-d1',
          email: 'admin@vel.com',
          claims: validAdminClaims
        }),
        savePricing: async () => {
          d1WriteAttempted = true;
          throw new Error('No debe ejecutarse');
        }
      }
    );
    assert.equal(d1AdminPost.status, 409);
    assert.equal((await d1AdminPost.json()).code, 'D1_DEVELOPMENT_READ_ONLY');
    assert.equal(d1WriteAttempted, false, 'D1 development writes must remain disabled');

    let productionD1BatchCalls = 0;
    const productionD1Env: CloudflareEnv = {
      VEL_DB: {
        prepare(query: string) {
          const statement: any = {
            bind(..._values: unknown[]) { return statement; },
            async first() { return query.includes('SELECT singleton_id') ? { singleton_id: 1 } : null; },
            async all() { return { results: [], success: true }; },
            async run() { return { success: true, meta: { changes: 1 } }; }
          };
          return statement;
        },
        async batch(statements: unknown[]) {
          productionD1BatchCalls++;
          return statements.map(() => ({ success: true, meta: { changes: 1 } }));
        }
      } as any
    };
    const productionD1Pricing = await updatePricing(
      900,
      'ARS',
      'admin@vel.com',
      'Validación de escritura D1 en entorno promovido',
      productionD1Env
    );
    assert.equal(productionD1Pricing.monto, 900);
    assert.equal(productionD1BatchCalls, 1, 'Promoted D1 must write current pricing and history atomically');

    const emptyD1Env: CloudflareEnv = {
      D1_DEV_BINDING: makeD1PricingMock(null) as any
    };
    const emptyD1Price = await handleGetPricing({
      request: new Request('https://vel-dev-build.pb927057.workers.dev/api/get-pricing'),
      env: emptyD1Env
    });
    assert.equal(emptyD1Price.status, 503);
    assert.match((await emptyD1Price.json()).error, /D1 de desarrollo/);
  });

  await runCheck('7. /api/create-preference usa /api/payment-webhook en Cloudflare y CORS estricto de Blogger', async () => {
    let capturedNotificationUrl = '';
    let capturedSuccessUrl = '';
    const env: CloudflareEnv = {
      VEL_ACTIVATION_SECRET: 'cf_vel_activation_secret_01',
      APP_BASE_URL: 'https://proyecto-vel.pages.dev'
    };

    const badOrigin = await handleCreatePreference({
      request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/create-preference', {
        method: 'POST',
        headers: { Origin: 'https://sitio-no-autorizado.com' }
      }),
      env
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.headers.get('access-control-allow-origin'), null);

    // Preflight OPTIONS desde Blogger hacia el Worker de Cloudflare
    const bloggerPreflight = await handleCreatePreference({
      request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/create-preference', {
        method: 'OPTIONS',
        headers: { Origin: 'https://proyecto-vel.blogspot.com' }
      }),
      env: { ...env, BLOGGER_ORIGIN: '*' }
    });
    assert.equal(bloggerPreflight.status, 204);
    assert.equal(
      bloggerPreflight.headers.get('access-control-allow-origin'),
      'https://proyecto-vel.blogspot.com'
    );

    // Preflight OPTIONS desde la PWA en Cloudflare Workers
    const pwaPreflight = await handleCreatePreference({
      request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/create-preference', {
        method: 'OPTIONS',
        headers: { Origin: 'https://vel-core-cloudflare-01.pb927057.workers.dev' }
      }),
      env
    });
    assert.equal(pwaPreflight.status, 204);
    assert.equal(
      pwaPreflight.headers.get('access-control-allow-origin'),
      'https://vel-core-cloudflare-01.pb927057.workers.dev'
    );

    const blockedNoContract = await handleCreatePreference(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/create-preference', {
          method: 'POST',
          headers: {
            Origin: 'https://proyecto-vel.blogspot.com',
            Authorization: 'Bearer tok',
            'Content-Type': 'application/json'
          },
          body: '{}'
        }),
        env
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_MP_1',
          email: 'cliente@vel.test',
          claims: { email: 'cliente@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        getPricing: async () => ({
          monto: 4500,
          moneda: 'ARS',
          periodicidad: 'mensual',
          actualizadoEl: '2026-11-24T00:00:00.000Z'
        }),
        getSubscriber: async () => null,
        hasAcceptedContract: async () => false
      }
    );
    assert.equal(blockedNoContract.status, 403);
    assert.equal((await blockedNoContract.json()).code, 'CONTRACT_NOT_ACCEPTED');

    const okPref = await handleCreatePreference(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/create-preference', {
          method: 'POST',
          headers: {
            Origin: 'https://proyecto-vel.blogspot.com',
            Authorization: 'Bearer tok',
            'Content-Type': 'application/json'
          },
          body: '{}'
        }),
        env
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_MP_1',
          email: 'cliente@vel.test',
          claims: { email: 'cliente@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        getPricing: async () => ({
          monto: 4500,
          moneda: 'ARS',
          periodicidad: 'mensual',
          actualizadoEl: '2026-11-24T00:00:00.000Z'
        }),
        getSubscriber: async () => null,
        hasAcceptedContract: async () => true,
        createPreference: async (params) => {
          capturedNotificationUrl = params.notificationUrl;
          capturedSuccessUrl = params.backUrls.success;
          return {
            success: true,
            data: { id: 'PREF_CF_01', init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=PREF_CF_01' }
          };
        },
        recordPreferenceIntent: async () => {}
      }
    );

    assert.equal(okPref.status, 200);
    assert.equal(okPref.headers.get('access-control-allow-origin'), 'https://proyecto-vel.blogspot.com');
    assert.notEqual(okPref.headers.get('access-control-allow-origin'), '*');
    assert.equal(capturedNotificationUrl, 'https://proyecto-vel.pages.dev/api/payment-webhook?source_news=webhooks');
    assert.ok(!capturedNotificationUrl.includes('netlify'));
    assert.ok(capturedSuccessUrl.includes('vel_pass='));
  });

  await runCheck('8. /api/payment-webhook acredita 30 días atómicamente, aplica idempotencia y recalcula reembolsos', async () => {
    const env: CloudflareEnv = { MP_WEBHOOK_SECRET: 'cf_mp_secret_1234567890' };
    const now = new Date('2026-11-24T12:00:00.000Z');
    const ts = Math.floor(now.getTime() / 1000).toString();

    const paymentsMap = new Map<string, PagoProcesadoRecord>();
    const preferencesMap = new Map<string, any>([
      ['PREF_1', {
        preferenceId: 'PREF_1',
        uid: 'USR_PAY_1',
        amount: 4500,
        currencyId: 'ARS',
        status: 'created'
      }]
    ]);
    const subsMap = new Map<string, SuscriptorAdminRecord>([
      [
        'USR_PAY_1',
        {
          uid: 'USR_PAY_1',
          email: 'payer@vel.test',
          estado: 'pendiente_pago',
          plan: 'Suscripción mensual VEL',
          fechaAlta: '2026-11-24T11:00:00.000Z',
          venceEl: null,
          modalidadComercial: 'manual_30d',
          mpPreferenceId: 'PREF_1'
        }
      ]
    ]);
    const store = {
      async runTransaction<T>(fn: any): Promise<T> {
        return fn({
          getProcessedPayment: async (id: string) => paymentsMap.get(id) || null,
          getSubscriber: async (uid: string) => subsMap.get(uid) || null,
          getSubscriberPayments: async (uid: string) =>
            Array.from(paymentsMap.values()).filter((p) => p.uid === uid),
          getPreference: async (id: string) => preferencesMap.get(id) || null,
          markPreferenceStatus: (id: string, status: 'paid' | 'reverted', paymentId: string) => {
            const pref = preferencesMap.get(id);
            if (pref) preferencesMap.set(id, { ...pref, status, paymentId });
          },
          saveProcessedPayment: (rec: PagoProcesadoRecord) => paymentsMap.set(rec.paymentId, { ...rec }),
          updateProcessedPayment: (id: string, patch: any) => {
            const cur = paymentsMap.get(id);
            if (cur) paymentsMap.set(id, { ...cur, ...patch });
          },
          updateSubscriber: (uid: string, patch: any) => {
            const cur = subsMap.get(uid);
            if (cur) subsMap.set(uid, { ...cur, ...patch });
          }
        });
      }
    };

    const payId = '99112233';
    const manifest = `id:${payId};request-id:req-wh-1;ts:${ts};`;
    const sigHex = bytesToHex(await hmacSha256Bytes(env.MP_WEBHOOK_SECRET!, manifest));

    const makeReq = () =>
      new Request(`https://proyecto-vel.pages.dev/api/payment-webhook?data.id=${payId}&type=payment`, {
        method: 'POST',
        headers: {
          'x-signature': `ts=${ts},v1=${sigHex}`,
          'x-request-id': 'req-wh-1',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ type: 'payment', data: { id: payId } })
      });

    let mpPayStatus = 'approved';
    const deps = {
      hasDbCredentials: () => true,
      getPricing: async () => ({
        monto: 4500,
        moneda: 'ARS',
        periodicidad: 'mensual' as const,
        actualizadoEl: '2026-11-01T00:00:00.000Z'
      }),
      getPaymentStore: () => store,
      nowProvider: () => now,
      fetchPayment: async () => ({
        success: true,
        data: {
          id: payId,
          status: mpPayStatus,
          external_reference: 'USR_PAY_1',
          transaction_amount: 4500,
          currency_id: 'ARS',
          metadata: { circuito: 'checkout_pro', preference_id: 'PREF_1' }
        }
      })
    };

    const first = await handlePaymentWebhook({ request: makeReq(), env }, deps);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.grantedDays, 30);
    assert.equal(firstBody.estado, 'activo');

    // Un pago aprobado con referencia externa correcta pero sin preferencia
    // VEL registrada no puede activar ni renovar la cuenta.
    const untrackedPayment = await processVerifiedPaymentAtomic(
      store as any,
      {
        id: 'PAY_UNTRACKED',
        status: 'approved',
        external_reference: 'USR_PAY_1',
        transaction_amount: 4500,
        currency_id: 'ARS',
        metadata: { circuito: 'checkout_pro', preference_id: 'PREF_NOT_CREATED_BY_VEL' }
      },
      { monto: 4500, moneda: 'ARS', periodicidad: 'mensual', actualizadoEl: '2026-11-01T00:00:00.000Z' },
      now
    );
    assert.equal(untrackedPayment.ok, false);
    assert.equal(paymentsMap.has('PAY_UNTRACKED'), false);

    // Una preferencia ya pagada no puede acreditar un segundo ID de pago.
    const secondPaymentForSamePreference = await processVerifiedPaymentAtomic(
      store as any,
      {
        id: 'PAY_SECOND_FOR_PREF',
        status: 'approved',
        external_reference: 'USR_PAY_1',
        transaction_amount: 4500,
        currency_id: 'ARS',
        metadata: { circuito: 'checkout_pro', preference_id: 'PREF_1' }
      },
      { monto: 4500, moneda: 'ARS', periodicidad: 'mensual', actualizadoEl: '2026-11-01T00:00:00.000Z' },
      now
    );
    assert.equal(secondPaymentForSamePreference.ok, false);
    assert.equal(paymentsMap.has('PAY_SECOND_FOR_PREF'), false);

    const dup = await handlePaymentWebhook({ request: makeReq(), env }, deps);
    assert.equal(dup.status, 200);
    const dupBody = await dup.json();
    assert.equal(dupBody.duplicate, true);
    assert.equal(dupBody.grantedDays, 0);

    mpPayStatus = 'refunded';
    const rev = await handlePaymentWebhook({ request: makeReq(), env }, deps);
    assert.equal(rev.status, 200);
    const revBody = await rev.json();
    assert.equal(revBody.reverted, true);
    assert.equal(revBody.estado, 'suspendido');

    // Una notificación de reembolso del mismo paymentId no puede cambiar
    // otra cuenta alterando external_reference en los datos recibidos.
    subsMap.set('USR_PAY_ATTACKER', {
      uid: 'USR_PAY_ATTACKER',
      estado: 'activo',
      plan: 'Suscripción mensual VEL',
      fechaAlta: '2026-11-20T11:00:00.000Z',
      venceEl: '2027-01-01T00:00:00.000Z',
      modalidadComercial: 'manual_30d'
    });
    deps.fetchPayment = async () => ({
      success: true,
      data: {
        id: payId,
        status: 'refunded',
        external_reference: 'USR_PAY_ATTACKER',
        transaction_amount: 4500,
        currency_id: 'ARS',
        metadata: { circuito: 'checkout_pro', preference_id: 'PREF_1' }
      }
    });
    const attackerBefore = { ...subsMap.get('USR_PAY_ATTACKER')! };
    const crossAccountReversal = await handlePaymentWebhook({ request: makeReq(), env }, deps);
    assert.equal(crossAccountReversal.status, 422);
    assert.deepEqual(subsMap.get('USR_PAY_ATTACKER'), attackerBefore);
    assert.equal(paymentsMap.get(payId)?.uid, 'USR_PAY_1');
  });

  await runCheck('9. /api/create-subscription (410), /api/mercadopago-webhook, /api/cancel-subscription, /api/download-package', async () => {
    const depSub = await handleCreateSubscription({
      request: new Request('https://proyecto-vel.pages.dev/api/create-subscription', { method: 'POST' }),
      env: {}
    });
    assert.equal(depSub.status, 410);
    assert.equal((await depSub.json()).officialEndpoint, '/api/create-preference');

    // mercadopago-webhook ignora pagos de Checkout Pro
    const env: CloudflareEnv = {
      VEL_ACTIVATION_SECRET: 'cf_vel_activation_secret_01',
      APP_BASE_URL: 'https://proyecto-vel.pages.dev'
    };
    const fakeClient = {
      getDocument: async (path: string) => (path.startsWith('pagos_procesados/') ? { paymentId: '1' } : null),
      setDocument: async () => {},
      updateDocument: async () => {}
    } as any;
    const legWh = await handleLegacyPreapprovalWebhook(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/mercadopago-webhook?data.id=1&type=payment', {
          method: 'POST',
          body: JSON.stringify({ type: 'payment', data: { id: '1' } })
        }),
        env
      },
      {
        verifySignature: async () => ({ isValid: true }),
        hasDbCredentials: () => true,
        getClient: () => fakeClient
      }
    );
    assert.equal(legWh.status, 200);
    assert.equal((await legWh.json()).ignored, true);

    // Una notificación Preapproval atrasada no puede reactivar una cuenta cancelada.
    let stalePreapprovalUpdated = false;
    let stalePreapprovalEventSaved = false;
    const stalePreapproval = await handleLegacyPreapprovalWebhook(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/mercadopago-webhook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'subscription_preapproval',
            action: 'updated',
            data: { id: 'PREAPP_CANCELLED_1' }
          })
        }),
        env
      },
      {
        verifySignature: async () => ({ isValid: true }),
        hasDbCredentials: () => true,
        getPreapprovalFn: async () => ({
          success: true,
          data: {
            id: 'PREAPP_CANCELLED_1',
            external_reference: 'USR_PREAPP_CANCELLED',
            status: 'authorized'
          }
        }),
        getClient: () => ({
          getDocument: async (path: string) => path === 'suscriptores/USR_PREAPP_CANCELLED'
            ? {
                uid: 'USR_PREAPP_CANCELLED',
                estado: 'cancelado',
                modalidadComercial: 'preapproval',
                mpPreapprovalId: 'PREAPP_CANCELLED_1'
              }
            : null,
          updateDocument: async () => { stalePreapprovalUpdated = true; },
          setDocument: async () => { stalePreapprovalEventSaved = true; }
        } as any)
      }
    );
    assert.equal(stalePreapproval.status, 200);
    assert.equal(stalePreapprovalUpdated, false);
    assert.equal(stalePreapprovalEventSaved, true);

    const cancelUnverified = await handleCancelSubscription(
      { request: new Request('https://proyecto-vel.pages.dev/api/cancel-subscription', { method: 'POST' }), env },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_UNVERIFIED_CANCEL',
          email: 'a@b.c',
          claims: { email: 'a@b.c', email_verified: false, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getSubscriber: async () => { throw new Error('No debe consultar la ficha sin correo verificado'); }
      }
    );
    assert.equal(cancelUnverified.status, 403);
    assert.equal((await cancelUnverified.json()).code, 'EMAIL_NOT_VERIFIED');

    // cancel-subscription bloquea cuentas manual_30d
    const cancelManual = await handleCancelSubscription(
      { request: new Request('https://proyecto-vel.pages.dev/api/cancel-subscription', { method: 'POST' }), env },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'USR_1', email: 'a@b.c', claims: { email: 'a@b.c', email_verified: true, firebase: { sign_in_provider: 'emailLink' } } }),
        hasDbCredentials: () => true,
        getSubscriber: async () => ({
          uid: 'USR_1',
          email: 'a@b.c',
          estado: 'activo',
          plan: 'Suscripción mensual VEL',
          fechaAlta: '2026-11-01T00:00:00.000Z',
          venceEl: '2026-12-10T00:00:00.000Z',
          modalidadComercial: 'manual_30d'
        })
      }
    );
    assert.equal(cancelManual.status, 400);

    // Si Mercado Pago no confirma la cancelación, VEL no debe marcarla como completada.
    let cancelUpdatedAfterMpFailure = false;
    const cancelMpFailure = await handleCancelSubscription(
      { request: new Request('https://proyecto-vel.pages.dev/api/cancel-subscription', { method: 'POST' }), env },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_PREAPP_CANCEL_FAIL',
          claims: { email: 'a@b.c', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getSubscriber: async () => ({
          uid: 'USR_PREAPP_CANCEL_FAIL',
          estado: 'activo',
          modalidadComercial: 'preapproval',
          mpPreapprovalId: 'PREAPP_CANCEL_FAIL'
        }),
        cancelMpPreapproval: async () => ({ success: false, error: 'Mercado Pago no disponible' }),
        updateSubscriber: async () => { cancelUpdatedAfterMpFailure = true; }
      }
    );
    assert.equal(cancelMpFailure.status, 502);
    assert.equal((await cancelMpFailure.json()).retryable, true);
    assert.equal(cancelUpdatedAfterMpFailure, false);

    const dlUnverified = await handleDownloadPackage(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/download-package', {
          method: 'GET',
          headers: { Origin: 'https://proyecto-vel.blogspot.com', Authorization: 'Bearer unverified-token' }
        }),
        env
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_UNVERIFIED_DOWNLOAD',
          email: 'a@b.c',
          claims: { email: 'a@b.c', email_verified: false, firebase: { sign_in_provider: 'emailLink' } }
        })
      }
    );
    assert.equal(dlUnverified.status, 403);
    assert.equal((await dlUnverified.json()).code, 'EMAIL_NOT_VERIFIED');

    // download-package redirige con vel_pass al sitio Cloudflare
    const dlRes = await handleDownloadPackage(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/download-package', {
          method: 'GET',
          headers: { Origin: 'https://proyecto-vel.blogspot.com', Authorization: 'Bearer tok' }
        }),
        env
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'USR_ACTIVE', email: 'a@b.c', claims: { email: 'a@b.c', email_verified: true, firebase: { sign_in_provider: 'emailLink' } } }),
        nowProvider: () => new Date('2026-11-24T12:00:00.000Z'),
        getSubscriber: async () => ({
          uid: 'USR_ACTIVE',
          email: 'a@b.c',
          estado: 'activo',
          plan: 'Suscripción mensual VEL',
          fechaAlta: '2026-11-01T00:00:00.000Z',
          venceEl: '2026-12-20T00:00:00.000Z'
        })
      }
    );
    assert.equal(dlRes.status, 302);
    assert.equal(dlRes.headers.get('referrer-policy'), 'no-referrer');
    const location = dlRes.headers.get('location') || '';
    assert.ok(location.startsWith('https://proyecto-vel.pages.dev/?vel_pass='));
  });

  await runCheck('10. /api/account (Alta, bloqueo anónimo, CORE y MÓVIL bajo una cuenta y Baja con propagación)', async () => {
    const store = createMemoryDeviceStore();
    const coreKeys = await generateDeviceSpkiAndFingerprint();
    const now = new Date('2026-11-25T10:00:00.000Z');

    const anonDenied = await handleAccountRequest(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/account', {
          method: 'POST',
          headers: { Origin: 'https://proyecto-vel.blogspot.com', Authorization: 'Bearer anon', 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'register' })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'ANON_UID',
          email: '',
          claims: { firebase: { sign_in_provider: 'anonymous' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store
      }
    );
    assert.equal(anonDenied.status, 403);
    assert.equal((await anonDenied.json()).code, 'ANONYMOUS_NOT_ALLOWED');

    const unverifiedAlta = await handleAccountRequest(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/account', {
          method: 'POST',
          headers: { Origin: 'https://proyecto-vel.blogspot.com', Authorization: 'Bearer unverified-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'register' })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_UNVERIFIED',
          email: 'sin-verificar@vel.test',
          claims: { email: 'sin-verificar@vel.test', email_verified: false, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store
      }
    );
    assert.equal(unverifiedAlta.status, 403);
    assert.equal((await unverifiedAlta.json()).code, 'EMAIL_NOT_VERIFIED');
    assert.equal(await store.getSubscriber?.('USR_UNVERIFIED'), null);

    const altaRes = await handleAccountRequest(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/account', {
          method: 'POST',
          headers: { Origin: 'https://proyecto-vel.blogspot.com', Authorization: 'Bearer email-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'register' })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_UNICO_1',
          email: 'unico@vel.test',
          claims: { email: 'unico@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(altaRes.status, 201);
    assert.equal(altaRes.headers.get('access-control-allow-origin'), 'https://proyecto-vel.blogspot.com');
    const registeredSubscriber = await store.getSubscriber?.('USR_UNICO_1');
    assert.equal(registeredSubscriber?.email, undefined, 'Firestore no debe conservar el correo del titular');

    await handleRegisterDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/register-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer dev-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'VEL-CORE-AABBCCDDEEFF',
            role: 'CORE',
            publicKeySpkiBase64: coreKeys.spkiBase64,
            signingPublicKeySpkiBase64: coreKeys.signingSpkiBase64,
            fingerprint: coreKeys.fingerprint
          })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'ANON_DEV_1', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );

    const bindRes = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session', {
          method: 'POST',
          headers: { Authorization: 'Bearer dev-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bind_subscription',
            deviceId: 'VEL-CORE-AABBCCDDEEFF',
            commercialIdToken: 'commercial-email-tok'
          })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'ANON_DEV_1', email: '', claims: {} }),
        verifyCommercialToken: async () => ({
          authenticated: true,
          uid: 'USR_UNICO_1',
          email: 'unico@vel.test',
          claims: { email: 'unico@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(bindRes.status, 200);
    assert.equal((await bindRes.json()).device.subscriptionUid, 'USR_UNICO_1');

    // El segundo teléfono conserva su propia identidad técnica, pero usa la misma
    // cuenta comercial. No necesita reutilizar el pase de activación del primer móvil.
    const terminalKeys = await generateDeviceSpkiAndFingerprint();
    const terminalRegister = await handleRegisterDevice(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/register-device', {
          method: 'POST',
          headers: { Authorization: 'Bearer dev-tok-2', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'VEL-MOV-112233445566',
            role: 'TERMINAL',
            publicKeySpkiBase64: terminalKeys.spkiBase64,
            signingPublicKeySpkiBase64: terminalKeys.signingSpkiBase64,
            fingerprint: terminalKeys.fingerprint
          })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'ANON_DEV_2', email: '', claims: {} }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(terminalRegister.status, 201);

    const terminalBind = await handleDeviceSession(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/device-session', {
          method: 'POST',
          headers: { Authorization: 'Bearer dev-tok-2', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bind_subscription',
            deviceId: 'VEL-MOV-112233445566',
            commercialIdToken: 'commercial-email-tok'
          })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({ authenticated: true, uid: 'ANON_DEV_2', email: '', claims: {} }),
        verifyCommercialToken: async () => ({
          authenticated: true,
          uid: 'USR_UNICO_1',
          email: 'unico@vel.test',
          claims: { email: 'unico@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(terminalBind.status, 200);
    const terminalBindBody = await terminalBind.json();
    assert.equal(terminalBindBody.device.deviceId, 'VEL-MOV-112233445566');
    assert.equal(terminalBindBody.device.subscriptionUid, 'USR_UNICO_1');

    const accountDevicesRes = await handleAccountRequest(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/account', {
          method: 'GET',
          headers: { Origin: 'https://proyecto-vel.blogspot.com', Authorization: 'Bearer email-tok' }
        }),
        env: {}
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_UNICO_1',
          email: 'unico@vel.test',
          claims: { email: 'unico@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        nowProvider: () => now
      }
    );
    assert.equal(accountDevicesRes.status, 200);
    const accountDevicesBody = await accountDevicesRes.json();
    assert.equal(accountDevicesBody.devices.length, 2);
    assert.deepEqual(
      accountDevicesBody.devices.map((device: any) => device.deviceId).sort(),
      ['VEL-CORE-AABBCCDDEEFF', 'VEL-MOV-112233445566']
    );

    const bajaRes = await handleAccountRequest(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/account', {
          method: 'DELETE',
          headers: { Origin: 'https://proyecto-vel.pages.dev', Authorization: 'Bearer email-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmText: 'ELIMINAR CUENTA' })
        }),
        env: {}
      },
      {
        verifyToken: async () => ({
          authenticated: true,
          uid: 'USR_UNICO_1',
          email: 'unico@vel.test',
          claims: { email: 'unico@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
        }),
        hasDbCredentials: () => true,
        getDeviceStore: () => store,
        deleteAuthUser: async () => ({ deleted: true }),
        nowProvider: () => now
      }
    );
    assert.equal(bajaRes.status, 200);
    const bajaBody = await bajaRes.json();
    assert.equal(bajaBody.accountDeactivated, true);
    assert.deepEqual(bajaBody.revokedDeviceIds.sort(), ['VEL-CORE-AABBCCDDEEFF', 'VEL-MOV-112233445566']);
    assert.equal(bajaBody.authAccountDeleted, true);
  });

  await runCheck('11. Contrato 1.2 end-to-end (/api/account accept_contract, hasAcceptedContract estricto, recarga y bloqueo de pago)', async () => {
    clearOAuthTokenCacheForTests();
    const docFieldsStore = new Map<string, Record<string, any>>();
    let failFirestoreWrites = false;

    const fsEnv: CloudflareEnv = {
      FIREBASE_PROJECT_ID: 'proyecto-vel',
      FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
        type: 'service_account',
        project_id: 'proyecto-vel',
        client_email: 'firebase-adminsdk-vel@proyecto-vel.iam.gserviceaccount.com',
        private_key: servicePem
      }),
      APP_BASE_URL: 'https://vel-core-cloudflare-01.pb927057.workers.dev',
      VEL_ACTIVATION_SECRET: 'vel_contract_e2e_secret_01'
    };

    const docPrefix = 'projects/proyecto-vel/databases/(default)/documents/';
    const originalFetch = globalThis.fetch;

    const extractRelPath = (urlStr: string): string => {
      const noQuery = urlStr.split('?')[0];
      const idx = noQuery.indexOf('/documents/');
      return idx >= 0 ? decodeURIComponent(noQuery.slice(idx + '/documents/'.length)) : '';
    };

    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method || 'GET').toUpperCase();

        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({ access_token: 'mock-oauth-contract-tok', expires_in: 3600 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (failFirestoreWrites && url.includes('firestore.googleapis.com')) {
          return new Response(
            JSON.stringify({ error: { code: 503, message: 'Firestore unavailable simulated' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (url.endsWith(':beginTransaction')) {
          return new Response(JSON.stringify({ transaction: 'tx_contract_1' }), { status: 200 });
        }

        if (url.endsWith(':rollback')) {
          return new Response(JSON.stringify({}), { status: 200 });
        }

        if (url.endsWith(':runQuery')) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (url.endsWith(':commit')) {
          const parsedBody = JSON.parse(String(init?.body || '{}'));
          for (const write of parsedBody.writes || []) {
            const update = write.update;
            if (update && update.name) {
              const rel = String(update.name).slice(docPrefix.length);
              docFieldsStore.set(rel, update.fields || {});
            }
          }
          return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
        }

        if (url.includes('/documents/') && method === 'GET') {
          const rel = extractRelPath(url);
          const fields = docFieldsStore.get(rel);
          if (!fields) {
            return new Response(JSON.stringify({ error: { code: 404, message: 'NOT_FOUND' } }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return new Response(
            JSON.stringify({
              name: `${docPrefix}${rel}`,
              fields
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        throw new Error(`Fetch inesperado en Check 11: ${method} ${url}`);
      }) as typeof fetch;

      const restClient = new FirestoreRestClient({
        projectId: 'proyecto-vel',
        clientEmail: 'firebase-adminsdk-vel@proyecto-vel.iam.gserviceaccount.com',
        privateKey: servicePem
      });
      const deviceStore = createFirestoreRestDeviceStore(restClient);

      const authHeaders = {
        Origin: 'https://proyecto-vel.blogspot.com',
        Authorization: 'Bearer contract-user-tok',
        'Content-Type': 'application/json'
      };
      const verifyUser = async () => ({
        authenticated: true as const,
        uid: 'USR_CONTRATO_12',
        email: 'contrato@vel.test',
        claims: { email: 'unico@vel.test', email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
      });

      // 1. Usuario sin aceptación no pasa contrato ni create-preference
      assert.equal(await deviceStore.hasAcceptedContract!('USR_CONTRATO_12', '1.2'), false);
      assert.equal(await defaultHasAcceptedContract('USR_CONTRATO_12', fsEnv), false);

      const getBefore = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'GET',
            headers: authHeaders
          }),
          env: fsEnv
        },
        { verifyToken: verifyUser, getDeviceStore: () => deviceStore }
      );
      assert.equal(getBefore.status, 200);
      assert.equal((await getBefore.json()).account.contratoV12Aceptado, false);

      const blockedPrefBefore = await handleCreatePreference(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/create-preference', {
            method: 'POST',
            headers: authHeaders,
            body: '{}'
          }),
          env: fsEnv
        },
        {
          verifyToken: verifyUser,
          getPricing: async () => ({
            monto: 500,
            moneda: 'ARS',
            periodicidad: 'mensual',
            actualizadoEl: '2026-12-01T00:00:00.000Z'
          }),
          getSubscriber: async () => null
        }
      );
      assert.equal(blockedPrefBefore.status, 403);
      assert.equal((await blockedPrefBefore.json()).code, 'CONTRACT_NOT_ACCEPTED');

      // 2. Versión distinta / URL distinta / UID manipulado son rechazados explícitamente
      const wrongVerRes = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              action: 'accept_contract',
              accepted: true,
              versionContrato: '1.0-draft'
            })
          }),
          env: fsEnv
        },
        { verifyToken: verifyUser, getDeviceStore: () => deviceStore }
      );
      assert.equal(wrongVerRes.status, 400);
      assert.equal((await wrongVerRes.json()).code, 'CONTRACT_VERSION_MISMATCH');

      const wrongUrlRes = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              action: 'accept_contract',
              accepted: true,
              urlContrato: 'https://proyecto-vel.blogspot.com/2026/11/terminos-y-condiciones-y-contrato-de-uso.html'
            })
          }),
          env: fsEnv
        },
        { verifyToken: verifyUser, getDeviceStore: () => deviceStore }
      );
      assert.equal(wrongUrlRes.status, 400);
      assert.equal((await wrongUrlRes.json()).code, 'CONTRACT_URL_MISMATCH');

      const wrongUidRes = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              action: 'accept_contract',
              accepted: true,
              uid: 'OTRO_USUARIO_MALICIOSO'
            })
          }),
          env: fsEnv
        },
        { verifyToken: verifyUser, getDeviceStore: () => deviceStore }
      );
      assert.equal(wrongUidRes.status, 403);
      assert.equal((await wrongUidRes.json()).code, 'UID_MISMATCH');

      // 3. Documento inválido en Firestore (URL vieja o versión draft o sin fecha) NO es considerado válido
      docFieldsStore.set('suscriptores/USR_CONTRATO_12/historial_contratos/1.2', {
        uid: { stringValue: 'USR_CONTRATO_12' },
        versionContrato: { stringValue: '1.2' },
        urlContrato: { stringValue: 'https://proyecto-vel.blogspot.com/2026/11/terminos-y-condiciones-y-contrato-de-uso.html' },
        aceptado: { booleanValue: true },
        fechaAceptacion: { timestampValue: '2026-12-05T10:00:00.000Z' }
      });
      assert.equal(await deviceStore.hasAcceptedContract!('USR_CONTRATO_12', '1.2'), false);
      assert.equal(await deviceStore.hasAcceptedContract!('USR_CONTRATO_12', '1.0-draft'), false);

      docFieldsStore.clear();

      // 4. Error de servidor / offline en Firestore falla cerrado sin avanzar
      failFirestoreWrites = true;
      const errServerRes = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ action: 'accept_contract', accepted: true })
          }),
          env: fsEnv
        },
        { verifyToken: verifyUser, getDeviceStore: () => deviceStore }
      );
      assert.equal(errServerRes.status, 500);
      assert.equal(docFieldsStore.size, 0);
      failFirestoreWrites = false;

      // 5. Aceptación válida -> persiste en servidor vinculada al UID con versión 1.2 y URL oficial
      const fixedNow = new Date('2026-12-05T12:00:00.000Z');
      const acceptRes = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ action: 'accept_contract', accepted: true })
          }),
          env: fsEnv
        },
        {
          verifyToken: verifyUser,
          getDeviceStore: () => deviceStore,
          nowProvider: () => fixedNow
        }
      );
      assert.equal(acceptRes.status, 201);
      const acceptBody = await acceptRes.json();
      assert.equal(acceptBody.success, true);
      assert.equal(acceptBody.accepted, true);
      assert.equal(acceptBody.acceptance.uid, 'USR_CONTRATO_12');
      assert.equal(acceptBody.acceptance.versionContrato, OFFICIAL_CONTRACT_VERSION);
      assert.equal(acceptBody.acceptance.urlContrato, OFFICIAL_CONTRACT_URL);
      assert.equal(acceptBody.acceptance.aceptado, true);
      assert.equal(acceptBody.acceptance.fechaAceptacion, fixedNow.toISOString());

      // 6. Recarga de página -> GET /api/account recupera estado desde el servidor
      assert.equal(await deviceStore.hasAcceptedContract!('USR_CONTRATO_12', '1.2'), true);
      assert.equal(await defaultHasAcceptedContract('USR_CONTRATO_12', fsEnv), true);

      const getAfterReload = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'GET',
            headers: authHeaders
          }),
          env: fsEnv
        },
        { verifyToken: verifyUser, getDeviceStore: () => deviceStore }
      );
      assert.equal(getAfterReload.status, 200);
      assert.equal((await getAfterReload.json()).account.contratoV12Aceptado, true);

      // Reenvío idempotente retorna 200 sin alterar fecha original
      const reAcceptRes = await handleAccountRequest(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/account', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ action: 'accept_contract', accepted: true })
          }),
          env: fsEnv
        },
        {
          verifyToken: verifyUser,
          getDeviceStore: () => deviceStore,
          nowProvider: () => new Date('2026-12-06T12:00:00.000Z')
        }
      );
      assert.equal(reAcceptRes.status, 200);
      const reAcceptBody = await reAcceptRes.json();
      assert.equal(reAcceptBody.alreadyExisted, true);
      assert.equal(reAcceptBody.acceptance.fechaAceptacion, fixedNow.toISOString());

      // 7. Paso 4 habilitado tras aceptación real y sin activar servicio sin backend
      const okPrefAfter = await handleCreatePreference(
        {
          request: new Request('https://vel-core-cloudflare-01.pb927057.workers.dev/api/create-preference', {
            method: 'POST',
            headers: authHeaders,
            body: '{}'
          }),
          env: fsEnv
        },
        {
          verifyToken: verifyUser,
          getPricing: async () => ({
            monto: 500,
            moneda: 'ARS',
            periodicidad: 'mensual',
            actualizadoEl: '2026-12-01T00:00:00.000Z'
          }),
          getSubscriber: async () => null,
          createPreference: async (params) => {
            assert.equal(params.amount, 500);
            assert.equal(params.externalReference, 'USR_CONTRATO_12');
            return {
              success: true,
              data: {
                id: 'PREF_CONTRACT_12',
                init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=PREF_CONTRACT_12'
              }
            };
          },
          recordPreferenceIntent: async () => {}
        }
      );
      assert.equal(okPrefAfter.status, 200);
      assert.equal((await okPrefAfter.json()).preference_id, 'PREF_CONTRACT_12');
      // Verificación directa de defaultRecordContractAcceptance
      const directAcceptance = await defaultRecordContractAcceptance('USR_CONTRATO_12', fixedNow, fsEnv);
      assert.equal(directAcceptance.alreadyExisted, true);
      assert.equal(directAcceptance.acceptance.versionContrato, '1.2');
    } finally {
      globalThis.fetch = originalFetch;
      clearOAuthTokenCacheForTests();
    }
  });

  await runCheck('12. syncPersistedDeviceSession elimina el pase local cuando el servidor ya confirma la vinculación', async () => {
    const config = new Map<string, string>([[SUBSCRIPTION_PASS_CONFIG_KEY, 'pase-consumido-respuesta-perdida']]);
    let identity: any = {
      deviceId: 'VEL-CORE-SYNC-1234567890',
      role: 'CORE',
      fingerprint: 'AA:BB',
      publicKeySpkiBase64: 'public-key',
      signingPublicKeySpkiBase64: 'signing-key',
      firebaseAuthUid: 'AUTH_SYNC',
      registrationStatus: 'registered',
      activeLinkId: null,
      pairedPeerDeviceId: null,
      pairedPeerPublicKeySpkiBase64: null,
      subscriptionUid: null,
      lastServerError: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const storage: any = {
      getIdentity: async () => identity,
      saveIdentity: async (next: any) => { identity = next; },
      getConfig: async (key: string) => config.get(key) ?? null,
      deleteConfig: async (key: string) => { config.delete(key); }
    };
    const fetchFn = (async () => new Response(JSON.stringify({
      success: true,
      device: {
        deviceId: identity.deviceId,
        role: 'CORE',
        status: 'registered',
        activeLinkId: null,
        pairedPeerDeviceId: null,
        subscriptionUid: 'USR_SYNC_CONFIRMED'
      },
      subscriptionStatus: {
        linked: true,
        active: true,
        estado: 'activo',
        venceEl: '2027-01-01T00:00:00.000Z',
        verification: 'verified',
        reason: 'Suscripción mensual vigente.'
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

    const result = await syncPersistedDeviceSession({
      storage,
      getFreshToken: async () => 'technical-device-token',
      fetchFn
    });
    assert.equal(result?.synced, true);
    assert.equal(result?.identity.subscriptionUid, 'USR_SYNC_CONFIRMED');
    assert.equal(config.has(SUBSCRIPTION_PASS_CONFIG_KEY), false);
  });

  await runCheck('13. bindCommercialAccountToDevice elimina cualquier pase pendiente tras confirmar la cuenta', async () => {
    const config = new Map<string, string>([[SUBSCRIPTION_PASS_CONFIG_KEY, 'pase-obsoleto']]);
    let identity: any = {
      deviceId: 'VEL-CORE-COMMERCIAL-123456',
      role: 'CORE',
      fingerprint: 'AA:CC',
      publicKeySpkiBase64: 'public-key',
      signingPublicKeySpkiBase64: 'signing-key',
      firebaseAuthUid: 'AUTH_COMMERCIAL',
      registrationStatus: 'registered',
      activeLinkId: null,
      pairedPeerDeviceId: null,
      pairedPeerPublicKeySpkiBase64: null,
      subscriptionUid: null,
      lastServerError: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const storage: any = {
      getIdentity: async () => identity,
      saveIdentity: async (next: any) => { identity = next; },
      getConfig: async (key: string) => config.get(key) ?? null,
      deleteConfig: async (key: string) => { config.delete(key); }
    };
    const fetchFn = (async () => new Response(JSON.stringify({
      success: true,
      device: { subscriptionUid: 'USR_COMMERCIAL_CONFIRMED' },
      subscriptionStatus: { linked: true, active: true, verification: 'verified' }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

    const result = await bindCommercialAccountToDevice('verified-commercial-token', {
      storage,
      getFreshToken: async () => 'technical-device-token',
      fetchFn
    });
    assert.equal(result.success, true);
    assert.equal(result.identity?.subscriptionUid, 'USR_COMMERCIAL_CONFIRMED');
    assert.equal(config.has(SUBSCRIPTION_PASS_CONFIG_KEY), false);
  });

  await runCheck('14. deactivateAccountAndDevicesAtomic completa todas las lecturas Firestore antes de revocar', async () => {
    const subscriptionUid = 'USR_DEACTIVATION_TX_TEST';
    const store = createMemoryDeviceStore({
      uid: subscriptionUid,
      estado: 'activo',
      plan: 'mensual',
      fechaAlta: '2026-12-01T00:00:00.000Z',
      venceEl: '2027-01-01T00:00:00.000Z',
      modalidadComercial: 'manual_30d',
      altaCompletadaEl: '2026-12-01T00:00:00.000Z',
      ultimaActualizacion: '2026-12-01T00:00:00.000Z'
    } as SuscriptorAdminRecord);

    const core = {
      deviceId: 'VEL-CORE-DEACTIVATE1',
      role: 'CORE',
      authUid: 'AUTH_DEACTIVATION',
      publicKeySpkiBase64: 'core-public-key',
      signingPublicKeySpkiBase64: 'core-signing-key',
      fingerprint: 'AA:BB',
      status: 'paired',
      activeLinkId: 'LINK_DEACTIVATION_TX',
      pairedPeerDeviceId: 'VEL-MOV-DEACTIVATE1',
      subscriptionUid,
      createdAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      revokedAt: null,
      revokedReason: null
    } as DeviceRecord;
    const terminal = {
      ...core,
      deviceId: 'VEL-MOV-DEACTIVATE1',
      role: 'TERMINAL',
      authUid: 'AUTH_TERMINAL_DEACTIVATION',
      activeLinkId: 'LINK_DEACTIVATION_TX',
      pairedPeerDeviceId: core.deviceId
    } as DeviceRecord;
    const link = {
      linkId: 'LINK_DEACTIVATION_TX',
      coreDeviceId: core.deviceId,
      terminalDeviceId: terminal.deviceId,
      coreAuthUid: core.authUid,
      terminalAuthUid: terminal.authUid,
      coreFingerprint: core.fingerprint,
      terminalFingerprint: terminal.fingerprint,
      corePublicKeySpkiBase64: core.publicKeySpkiBase64,
      terminalPublicKeySpkiBase64: terminal.publicKeySpkiBase64,
      subscriptionUid,
      status: 'active',
      sasVerified: true,
      createdAt: '2026-12-01T00:00:00.000Z',
      activatedAt: '2026-12-01T00:00:00.000Z',
      revokedAt: null,
      revokedByDeviceId: null,
      revocationReason: null
    } as DeviceLinkRecord;
    const authorization = {
      authorizationId: link.linkId,
      linkId: link.linkId,
      coreDeviceId: core.deviceId,
      terminalDeviceId: terminal.deviceId,
      coreAuthUid: core.authUid,
      terminalAuthUid: terminal.authUid,
      subscriptionUid,
      status: 'active',
      permissions: ['RELAY_CONNECT'],
      grantedAt: '2026-12-01T00:00:00.000Z',
      revokedAt: null,
      revokedByDeviceId: null,
      lastActivityAt: '2026-12-01T00:00:00.000Z'
    } as AuthorizationRecord;

    await store.runTransaction(async (ctx) => {
      ctx.createDevice(core);
      ctx.createDevice(terminal);
      ctx.createLink?.(link);
      ctx.createAuthorization?.(authorization);
    });

    const outcome = await deactivateAccountAndDevicesAtomic(
      store,
      subscriptionUid,
      'test_account_deactivation',
      new Date('2026-12-07T12:00:00.000Z')
    );
    assert.equal(outcome.ok, true);
    assert.deepEqual(new Set(outcome.revokedDeviceIds), new Set([core.deviceId, terminal.deviceId]));
    assert.deepEqual(outcome.revokedLinkIds, [link.linkId]);
    assert.equal(outcome.subscriber?.estado, 'cancelado');
  });

  console.log(`\n====================================================`);
  console.log(`RESULTADO CLOUDFLARE: ${passed}/${total} pruebas superadas.`);
  console.log(`====================================================`);
}

main();
