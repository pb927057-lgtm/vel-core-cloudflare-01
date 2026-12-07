import WebSocket from 'ws';
import fs from 'fs';
import path from 'path';
import {
  AuthorizationRecord,
  DeviceLinkRecord,
  DeviceRecord,
  LocalDeviceIdentityRecord,
  VelIncomingChunkRecord,
  VelVaultItemRecord
} from '../src/contracts/velContracts';
import { VelUnifiedStorageAdapter } from '../src/db/db';
import { VelLocalStore } from '../src/db/velLocalStore';
import {
  bindCommercialAccountToDevice,
  setupNewDeviceIdentity
} from '../src/services/deviceIdentityService';
import { VelRelayClient } from '../src/services/relayClient';
import { VelTransferManager } from '../src/services/transferManager';
import { VelRelayServer } from '../server-vel/relay-server';
import { handleRegisterDevice } from '../functions/api/register-device';
import { handleDeviceSession } from '../functions/api/device-session';
import { handlePairingConfirm } from '../functions/api/pairing-confirm';
import { handleRevokeDevice } from '../functions/api/revoke-device';
import {
  ConsumedSubscriptionPassRecord,
  DeviceTransactionContext,
  DeviceTransactionStore
} from '../cloudflare/shared/deviceAuthService';
import {
  clearFirebaseJwksCacheForTests,
  verifyUserTokenStrict
} from '../cloudflare/shared/firebaseRest';
import {
  createSubscriptionPass,
  verifyPairSubscriptionAccess,
  verifySubscriptionPass
} from '../cloudflare/shared/subscriptionAccess';
import type { CloudflareEnv, SuscriptorAdminRecord } from '../cloudflare/shared/types';
import { bytesToBase64Url, toExactArrayBuffer, utf8ToBytes } from '../cloudflare/shared/webCrypto';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`✓ [PASS] ${label}`);
  } else {
    failed++;
    console.error(`✗ [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 6000, label = 'condición'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout (${timeoutMs}ms) esperando: ${label}`);
}

function createMemoryUnifiedStorage(): VelUnifiedStorageAdapter & {
  items: Map<string, VelVaultItemRecord>;
} {
  let identity: LocalDeviceIdentityRecord | null = null;
  const config = new Map<string, any>();
  const auths = new Map<string, AuthorizationRecord>();
  const linksMap = new Map<string, DeviceLinkRecord>();
  const items = new Map<string, VelVaultItemRecord>();
  const incomingChunks = new Map<string, VelIncomingChunkRecord>();

  return {
    items,
    async getIdentity() {
      return identity;
    },
    async saveIdentity(record) {
      identity = { ...record };
    },
    async clearIdentity() {
      identity = null;
    },
    async getConfig<T>(key: string) {
      return config.has(key) ? (config.get(key) as T) : null;
    },
    async setConfig(key: string, value: unknown) {
      config.set(key, value);
    },
    async deleteConfig(key: string) {
      config.delete(key);
    },
    async getAuthorization(authorizationId: string) {
      return auths.get(authorizationId) || null;
    },
    async saveAuthorization(record: AuthorizationRecord) {
      auths.set(record.authorizationId, { ...record });
    },
    async getLink(linkId: string) {
      return linksMap.get(linkId) || null;
    },
    async saveLink(record: DeviceLinkRecord) {
      linksMap.set(record.linkId, { ...record });
    },
    async putItem(record) {
      items.set(record.id, { ...record });
    },
    async getItem(id) {
      const found = items.get(id);
      return found ? { ...found } : null;
    },
    async getAllItems() {
      return Array.from(items.values()).map((r) => ({ ...r }));
    },
    async deleteItem(id) {
      items.delete(id);
    },
    async putIncomingChunk(record) {
      incomingChunks.set(record.chunkKey, { ...record, data: record.data.slice(0) });
    },
    async getIncomingChunksByItemId(itemId) {
      const rows: VelIncomingChunkRecord[] = [];
      for (const c of incomingChunks.values()) {
        if (c.itemId === itemId) rows.push({ ...c, data: c.data.slice(0) });
      }
      rows.sort((a, b) => a.chunkIndex - b.chunkIndex);
      return rows;
    },
    async deleteIncomingChunksByItemId(itemId) {
      let deleted = 0;
      for (const [k, c] of incomingChunks.entries()) {
        if (c.itemId === itemId) {
          incomingChunks.delete(k);
          deleted++;
        }
      }
      return deleted;
    },
    async close() {}
  };
}

function createInMemoryFirestoreDeviceStore() {
  const devices = new Map<string, DeviceRecord>();
  const links = new Map<string, DeviceLinkRecord>();
  const authorizations = new Map<string, AuthorizationRecord>();
  const subscribers = new Map<string, SuscriptorAdminRecord>();
  const consumedPasses = new Map<string, ConsumedSubscriptionPassRecord>();
  let failSubscriberLookup = false;

  const store: DeviceTransactionStore = {
    async runTransaction<T>(fn: (ctx: DeviceTransactionContext) => Promise<T>): Promise<T> {
      const ctx: DeviceTransactionContext = {
        async getDevice(deviceId) {
          const found = devices.get(deviceId);
          return found ? { ...found } : null;
        },
        createDevice(record) {
          devices.set(record.deviceId, { ...record });
        },
        updateDevice(deviceId, patch) {
          const current = devices.get(deviceId);
          if (!current) throw new Error(`Missing device ${deviceId}`);
          devices.set(deviceId, { ...current, ...patch });
        },
        async getLink(linkId) {
          const found = links.get(linkId);
          return found ? { ...found } : null;
        },
        createLink(record) {
          links.set(record.linkId, { ...record });
        },
        updateLink(linkId, patch) {
          const current = links.get(linkId);
          if (!current) throw new Error(`Missing link ${linkId}`);
          links.set(linkId, { ...current, ...patch });
        },
        async getAuthorizationByLink(linkId) {
          const found = authorizations.get(linkId);
          return found ? { ...found } : null;
        },
        createAuthorization(record) {
          authorizations.set(record.authorizationId, { ...record });
        },
        updateAuthorization(authorizationId, patch) {
          const current = authorizations.get(authorizationId);
          if (!current) throw new Error(`Missing auth ${authorizationId}`);
          authorizations.set(authorizationId, { ...current, ...patch });
        },
        async getConsumedSubscriptionPass(passId) {
          const found = consumedPasses.get(passId);
          return found ? { ...found } : null;
        },
        createConsumedSubscriptionPass(record) {
          consumedPasses.set(record.passId, { ...record });
        },
        async getSubscriberInTx(uid) {
          if (failSubscriberLookup) {
            throw new Error('Firestore transaction subscriber lookup failed');
          }
          const found = subscribers.get(uid);
          return found ? { ...found } : null;
        }
      };
      return fn(ctx);
    },
    async getSubscriber(uid) {
      if (failSubscriberLookup) {
        throw new Error('Firestore subscriber lookup unavailable');
      }
      const found = subscribers.get(uid);
      return found ? { ...found } : null;
    },
    async updateSubscriberStatus(uid, patch) {
      if (failSubscriberLookup) {
        throw new Error('Firestore subscriber update unavailable');
      }
      const found = subscribers.get(uid);
      if (found) subscribers.set(uid, { ...found, ...patch });
    }
  };

  return {
    store,
    devices,
    links,
    authorizations,
    subscribers,
    consumedPasses,
    setFailSubscriberLookup(fail: boolean) {
      failSubscriberLookup = fail;
    }
  };
}

function makeVerifyTokenFn() {
  return async (authHeader?: string) => {
    const raw = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (raw.startsWith('commercial-token-')) {
      const uid = raw.replace('commercial-token-', '').trim();
      return {
        authenticated: true as const,
        uid,
        email: `${uid}@vel.test`,
        claims: { email: `${uid}@vel.test`, email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
      };
    }
    if (!raw.startsWith('valid-token-')) {
      return {
        authenticated: false as const,
        reason: 'invalid_token' as const,
        message: 'Token Firebase inválido.'
      };
    }
    const uid = raw.replace('valid-token-', '').trim();
    return {
      authenticated: true as const,
      uid,
      email: '',
      claims: { firebase: { sign_in_provider: 'anonymous' } }
    };
  };
}

function makeFetchAdapter(
  dbMemory: ReturnType<typeof createInMemoryFirestoreDeviceStore>,
  env: CloudflareEnv
) {
  const verifyToken = makeVerifyTokenFn();
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const target = String(url);
    const method = (init?.method || 'GET').toUpperCase();
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const request = new Request(`https://proyecto-vel.pages.dev${target}`, { method, headers, body });

    if (target.startsWith('/api/register-device')) {
      return handleRegisterDevice(
        { request, env },
        {
          verifyToken,
          verifyCommercialToken: verifyToken,
          hasDbCredentials: () => true,
          getDeviceStore: () => dbMemory.store
        }
      );
    }
    if (target.startsWith('/api/device-session')) {
      return handleDeviceSession(
        { request, env },
        {
          verifyToken,
          verifyCommercialToken: verifyToken,
          hasDbCredentials: () => true,
          getDeviceStore: () => dbMemory.store
        }
      );
    }
    if (target.startsWith('/api/pairing-confirm')) {
      return handlePairingConfirm(
        { request, env },
        { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
      );
    }
    if (target.startsWith('/api/revoke-device')) {
      return handleRevokeDevice(
        { request, env },
        { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
      );
    }
    throw new Error(`Endpoint inesperado: ${target}`);
  }) as typeof fetch;
}

async function createSignedMockFirebaseJwt(
  privateKey: CryptoKey,
  kid: string,
  payloadOverrides: Record<string, any> = {}
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid, typ: 'JWT' };
  const payload = {
    iss: 'https://securetoken.google.com/proyecto-vel',
    aud: 'proyecto-vel',
    auth_time: nowSec - 60,
    user_id: 'uid-jwt-verified-1',
    sub: 'uid-jwt-verified-1',
    iat: nowSec - 60,
    exp: nowSec + 3600,
    email: 'titular@vel.test',
    email_verified: true,
    firebase: { sign_in_provider: 'emailLink' },
    ...payloadOverrides
  };
  const headerB64 = bytesToBase64Url(utf8ToBytes(JSON.stringify(header)));
  const payloadB64 = bytesToBase64Url(utf8ToBytes(JSON.stringify(payload)));
  const unsigned = `${headerB64}.${payloadB64}`;
  const sig = await globalThis.crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    toExactArrayBuffer(utf8ToBytes(unsigned))
  );
  return `${unsigned}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

function activeSubscriber(uid: string): SuscriptorAdminRecord {
  return {
    uid,
    email: `${uid}@vel.test`,
    estado: 'activo',
    plan: 'Suscripción mensual VEL',
    modalidadComercial: 'manual_30d',
    fechaAlta: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    venceEl: new Date(Date.now() + 25 * 86_400_000).toISOString()
  };
}

async function runTests() {
  console.log('==================================================================');
  console.log('VEL 0.1 — CONTROL DE ACCESO POR SUSCRIPCIÓN (END-TO-END)');
  console.log('==================================================================\n');

  const testDir = path.join(process.cwd(), 'server-vel', 'test-data-sub-access');
  if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });

  const env: CloudflareEnv = { VEL_ACTIVATION_SECRET: 'vel_access_control_test_secret_01' };
  const dbMemory = createInMemoryFirestoreDeviceStore();
  const fetchAdapter = makeFetchAdapter(dbMemory, env);
  const verifyToken = makeVerifyTokenFn();

  const server = new VelRelayServer({
    port: 0,
    storageDir: testDir,
    deviceStore: dbMemory.store,
    verifyToken,
    hasDbCredentials: () => true,
    heartbeatIntervalMs: 60_000,
    authTimeoutMs: 5_000
  });
  const port = await server.start();
  const wssUrl = `ws://127.0.0.1:${port}`;

  const coreStorage = createMemoryUnifiedStorage();
  const movStorage = createMemoryUnifiedStorage();
  const soloMovStorage = createMemoryUnifiedStorage();

  const coreLocalStore = new VelLocalStore(coreStorage);
  const movLocalStore = new VelLocalStore(movStorage);

  const coreUid = 'uid-subctrl-core';
  const movUid = 'uid-subctrl-mov';
  const soloMovUid = 'uid-subctrl-solo-mov';

  let coreClient: VelRelayClient | null = null;
  let movClient: VelRelayClient | null = null;
  let soloMovClient: VelRelayClient | null = null;
  let coreManager: VelTransferManager | null = null;
  let movManager: VelTransferManager | null = null;

  try {
    // ------------------------------------------------------------------
    // 1. Instalación y registro inicial libres sin suscripción
    // ------------------------------------------------------------------
    console.log('--- 1. Instalación y registro inicial libres sin suscripción ---');
    const coreSetup = await setupNewDeviceIdentity('CORE', undefined, {
      storage: coreStorage,
      ensureAnonymousAuth: async () => ({ success: true, uid: coreUid, idToken: `valid-token-${coreUid}` }),
      fetchFn: fetchAdapter
    });
    const movSetup = await setupNewDeviceIdentity('TERMINAL', undefined, {
      storage: movStorage,
      ensureAnonymousAuth: async () => ({ success: true, uid: movUid, idToken: `valid-token-${movUid}` }),
      fetchFn: fetchAdapter
    });
    const soloMovSetup = await setupNewDeviceIdentity('TERMINAL', undefined, {
      storage: soloMovStorage,
      ensureAnonymousAuth: async () => ({ success: true, uid: soloMovUid, idToken: `valid-token-${soloMovUid}` }),
      fetchFn: fetchAdapter
    });

    const coreIdentity = (await coreStorage.getIdentity())!;
    const movIdentity = (await movStorage.getIdentity())!;
    const soloMovIdentity = (await soloMovStorage.getIdentity())!;

    assert(
      coreSetup.success &&
        movSetup.success &&
        soloMovSetup.success &&
        dbMemory.devices.get(coreIdentity.deviceId)?.status === 'registered' &&
        dbMemory.devices.get(coreIdentity.deviceId)?.subscriptionUid === null &&
        dbMemory.devices.get(movIdentity.deviceId)?.status === 'registered' &&
        dbMemory.devices.get(movIdentity.deviceId)?.subscriptionUid === null,
      'Instalación y registro inicial libres permiten registrar CORE y MÓVIL sin suscripción previa'
    );

    coreClient = new VelRelayClient({
      storage: coreStorage,
      getFirebaseIdToken: async () => `valid-token-${coreUid}`,
      fetchFn: fetchAdapter,
      WebSocketImpl: WebSocket
    });
    movClient = new VelRelayClient({
      storage: movStorage,
      getFirebaseIdToken: async () => `valid-token-${movUid}`,
      fetchFn: fetchAdapter,
      WebSocketImpl: WebSocket
    });
    soloMovClient = new VelRelayClient({
      storage: soloMovStorage,
      getFirebaseIdToken: async () => `valid-token-${soloMovUid}`,
      fetchFn: fetchAdapter,
      WebSocketImpl: WebSocket
    });

    coreClient.connect(wssUrl);
    movClient.connect(wssUrl);
    soloMovClient.connect(wssUrl);
    await waitFor(
      () =>
        coreClient!.getState() === 'AUTHENTICATED' &&
        movClient!.getState() === 'AUTHENTICATED' &&
        soloMovClient!.getState() === 'AUTHENTICATED',
      4000,
      'Autenticación libre en Relay sin suscripción'
    );
    assert(
      coreClient.getSnapshot().subscriptionStatus?.estado === 'sin_vincular' &&
        coreClient.getSnapshot().subscriptionStatus?.active === false,
      'Dispositivos sin suscripción autentican su identidad técnica en Relay con estado sin_vincular'
    );

    // ------------------------------------------------------------------
    // 2. Emparejamiento bloqueado sin suscripción
    // ------------------------------------------------------------------
    console.log('\n--- 2. Emparejamiento bloqueado sin suscripción ---');
    const offerWithoutSub = coreClient.startCorePairingOffer();
    assert(
      offerWithoutSub === null &&
        coreClient.getSnapshot().pairingSession === null &&
        Boolean(coreClient.getSnapshot().lastError) &&
        coreClient.getSnapshot().lastPairingErrorCode === 'SUBSCRIPTION_REQUIRED' &&
        coreClient.getSnapshot().subscriptionStatus?.estado === 'sin_vincular' &&
        coreClient.getState() === 'AUTHENTICATED',
      'Cliente CORE bloquea generación local y envío de PAIRING_OFFER sin suscripción activa (sin_vincular)'
    );

    const serverRejectsRawOfferNoSub = await new Promise<boolean>((resolve) => {
      const rawWs = new WebSocket(wssUrl);
      let resolved = false;
      const done = (ok: boolean) => {
        if (resolved) return;
        resolved = true;
        try {
          rawWs.close();
        } catch {}
        resolve(ok);
      };
      rawWs.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === 'AUTH_CHALLENGE') {
          rawWs.send(
            JSON.stringify({
              type: 'AUTH',
              deviceId: coreIdentity.deviceId,
              role: 'CORE',
              firebaseIdToken: `valid-token-${coreUid}`,
              timestamp: Date.now()
            })
          );
        } else if (m.type === 'AUTH_SUCCESS') {
          rawWs.send(
            JSON.stringify({
              type: 'PAIRING_OFFER',
              code: '999888',
              initiatorDeviceId: coreIdentity.deviceId,
              expiresAt: Date.now() + 60_000
            })
          );
        } else if (m.type === 'PAIRING_ERROR' && m.error === 'SUBSCRIPTION_REQUIRED') {
          done(true);
        }
      });
      setTimeout(() => done(false), 3000);
    });
    assert(
      serverRejectsRawOfferNoSub,
      'Relay rechaza también PAIRING_OFFER directo en servidor sin suscripción (SUBSCRIPTION_REQUIRED)'
    );

    // Reautenticar coreClient tras conexión cruda que lo reemplazó con 4009
    coreClient.forceReconnect();
    await waitFor(
      () =>
        coreClient!.getState() === 'AUTHENTICATED' &&
        coreClient!.getSnapshot().subscriptionStatus?.estado === 'sin_vincular',
      3000,
      'Reconexión limpia de coreClient'
    );

    const httpPairNoSub = await handlePairingConfirm(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/pairing-confirm', {
          method: 'POST',
          headers: {
            Authorization: `Bearer valid-token-${coreUid}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            linkId: 'LNK-NO-SUB-1',
            coreDeviceId: coreIdentity.deviceId,
            terminalDeviceId: movIdentity.deviceId,
            sasVerified: true
          })
        }),
        env
      },
      { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
    );
    const httpPairNoSubJson = await httpPairNoSub.json();
    assert(
      httpPairNoSub.status === 403 &&
        httpPairNoSubJson.code === 'SUBSCRIPTION_REQUIRED' &&
        dbMemory.links.size === 0,
      '/api/pairing-confirm bloquea emparejamiento sin suscripción (403 SUBSCRIPTION_REQUIRED)'
    );

    // ------------------------------------------------------------------
    // 3. Emparejamiento bloqueado si solo 1 dispositivo tiene suscripción
    // ------------------------------------------------------------------
    console.log('\n--- 3. Verificación conjunta: solo CORE o solo MÓVIL bloqueado ---');
    const subUidA = 'sub-ctrl-cuenta-A';
    const subUidB = 'sub-ctrl-cuenta-B';
    dbMemory.subscribers.set(subUidA, activeSubscriber(subUidA));
    dbMemory.subscribers.set(subUidB, activeSubscriber(subUidB));

    // Caso 3a: solo MÓVIL (soloMov) tiene suscripción activa, CORE sigue sin suscripción
    await bindCommercialAccountToDevice(`commercial-token-${subUidA}`, {
      storage: soloMovStorage,
      getFreshToken: async () => `valid-token-${soloMovUid}`,
      fetchFn: fetchAdapter
    });
    const httpOnlyMov = await handlePairingConfirm(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/pairing-confirm', {
          method: 'POST',
          headers: {
            Authorization: `Bearer valid-token-${coreUid}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            linkId: 'LNK-ONLY-MOV-1',
            coreDeviceId: coreIdentity.deviceId,
            terminalDeviceId: soloMovIdentity.deviceId,
            sasVerified: true
          })
        }),
        env
      },
      { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
    );
    const httpOnlyMovJson = await httpOnlyMov.json();
    assert(
      httpOnlyMov.status === 403 && httpOnlyMovJson.code === 'SUBSCRIPTION_REQUIRED',
      'Solo MÓVIL con suscripción (CORE sin suscripción) es rechazado (SUBSCRIPTION_REQUIRED)'
    );

    // Caso 3b: vincular CORE a subUidA; reconectar para confirmar estado en servidor e intentar emparejar con movStorage sin suscripción
    await bindCommercialAccountToDevice(`commercial-token-${subUidA}`, {
      storage: coreStorage,
      getFreshToken: async () => `valid-token-${coreUid}`,
      fetchFn: fetchAdapter
    });
    coreClient.forceReconnect();
    await waitFor(
      () =>
        coreClient!.getState() === 'AUTHENTICATED' &&
        coreClient!.getSnapshot().subscriptionStatus?.active === true,
      3000,
      'CORE verifica suscripción activa tras vincular cuenta'
    );
    const offerCoreOnly = coreClient.startCorePairingOffer();
    await waitFor(
      () => coreClient!.getSnapshot().pairingSession?.stage === 'OFFERING',
      3000,
      'Oferta registrada con CORE suscripto'
    );
    movClient.claimPairingCode(offerCoreOnly!.code);
    await waitFor(
      () =>
        movClient!.getSnapshot().pairingSession?.stage === 'CANCELLED' &&
        Boolean(movClient!.getSnapshot().lastError),
      3000,
      'Relay rechaza reclamo de MÓVIL sin suscripción'
    );
    assert(
      movClient.getSnapshot().pairingSession?.stage === 'CANCELLED' &&
        movClient.getSnapshot().subscriptionStatus?.estado === 'sin_vincular' &&
        coreClient.getState() === 'AUTHENTICATED' &&
        movClient.getState() === 'AUTHENTICATED',
      'Solo CORE con suscripción (MÓVIL sin suscripción) bloquea emparejamiento en Relay (sin_vincular)'
    );

    // ------------------------------------------------------------------
    // 4. Rechazo por cuentas distintas entre CORE y MÓVIL
    // ------------------------------------------------------------------
    console.log('\n--- 4. Rechazo de cuentas distintas entre CORE y MÓVIL ---');
    // Vincular movStorage a cuenta B (mientras CORE pertenece a cuenta A)
    await bindCommercialAccountToDevice(`commercial-token-${subUidB}`, {
      storage: movStorage,
      getFreshToken: async () => `valid-token-${movUid}`,
      fetchFn: fetchAdapter
    });

    const offerMismatch = coreClient.startCorePairingOffer();
    await waitFor(
      () => coreClient!.getSnapshot().pairingSession?.stage === 'OFFERING',
      3000,
      'Oferta registrada para prueba mismatch'
    );
    movClient.claimPairingCode(offerMismatch!.code);
    await waitFor(
      () => movClient!.getSnapshot().subscriptionStatus?.estado === 'conflicto_cuenta',
      3000,
      'Relay detecta SUBSCRIPTION_ACCOUNT_MISMATCH'
    );

    const httpMismatch = await handlePairingConfirm(
      {
        request: new Request('https://proyecto-vel.pages.dev/api/pairing-confirm', {
          method: 'POST',
          headers: {
            Authorization: `Bearer valid-token-${coreUid}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            linkId: 'LNK-MISMATCH-1',
            coreDeviceId: coreIdentity.deviceId,
            terminalDeviceId: movIdentity.deviceId,
            sasVerified: true
          })
        }),
        env
      },
      { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
    );
    const httpMismatchJson = await httpMismatch.json();
    assert(
      movClient.getSnapshot().subscriptionStatus?.estado === 'conflicto_cuenta' &&
        httpMismatch.status === 403 &&
        httpMismatchJson.code === 'SUBSCRIPTION_ACCOUNT_MISMATCH' &&
        dbMemory.links.size === 0,
      'Cuentas distintas CORE(A) vs MÓVIL(B) son bloqueadas en Relay y /api/pairing-confirm (SUBSCRIPTION_ACCOUNT_MISMATCH)'
    );

    // ------------------------------------------------------------------
    // 5. Rechazo estricto de subscriptionUid enviado por el cliente
    // ------------------------------------------------------------------
    console.log('\n--- 5. Rechazo de subscriptionUid enviado por el cliente ---');
    const regSpoof = await fetchAdapter('/api/register-device', {
      method: 'POST',
      headers: { Authorization: `Bearer valid-token-${coreUid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'VEL-CORE-SPOOF000001',
        role: 'CORE',
        fingerprint: 'fp-spoof',
        publicKeySpkiBase64: coreIdentity.publicKeySpkiBase64,
        signingPublicKeySpkiBase64: coreIdentity.signingPublicKeySpkiBase64,
        subscriptionUid: subUidA
      })
    });
    const sessGetSpoof = await fetchAdapter(
      `/api/device-session?deviceId=${encodeURIComponent(coreIdentity.deviceId)}&subscriptionUid=${encodeURIComponent(subUidA)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer valid-token-${coreUid}` }
      }
    );
    const sessPostSpoof = await fetchAdapter('/api/device-session', {
      method: 'POST',
      headers: { Authorization: `Bearer valid-token-${coreUid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'bind_subscription',
        deviceId: coreIdentity.deviceId,
        subscriptionUid: subUidA
      })
    });
    const pairSpoof = await fetchAdapter('/api/pairing-confirm', {
      method: 'POST',
      headers: { Authorization: `Bearer valid-token-${coreUid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        linkId: 'LNK-SPOOF-1',
        coreDeviceId: coreIdentity.deviceId,
        terminalDeviceId: movIdentity.deviceId,
        subscriptionUid: subUidA,
        sasVerified: true
      })
    });
    const [r1, r2, r3, r4] = await Promise.all([
      regSpoof.json(),
      sessGetSpoof.json(),
      sessPostSpoof.json(),
      pairSpoof.json()
    ]);
    assert(
      regSpoof.status === 403 &&
        r1.code === 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN' &&
        sessGetSpoof.status === 403 &&
        r2.code === 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN' &&
        sessPostSpoof.status === 403 &&
        r3.code === 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN' &&
        pairSpoof.status === 403 &&
        r4.code === 'CLIENT_SUBSCRIPTION_UID_FORBIDDEN',
      'register-device, device-session (GET/POST) y pairing-confirm rechazan subscriptionUid enviado por el cliente (403)'
    );

    // ------------------------------------------------------------------
    // 6. Validación HMAC subscriptionPass, replay jti, anónimo rechazado y verifyUserTokenStrict
    // ------------------------------------------------------------------
    console.log('\n--- 6. subscriptionPass HMAC + anti-replay + no anónimos + verifyUserTokenStrict ---');
    clearFirebaseJwksCacheForTests();
    const rsaKeys = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256'
      },
      true,
      ['sign', 'verify']
    );
    const pubJwk = (await globalThis.crypto.subtle.exportKey('jwk', rsaKeys.publicKey)) as JsonWebKey & {
      kid?: string;
    };
    const testKid = 'test-kid-vel-01';
    const jwksFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ keys: [{ ...pubJwk, kid: testKid, use: 'sig', alg: 'RS256' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' } }
      );

    const validJwt = await createSignedMockFirebaseJwt(rsaKeys.privateKey, testKid);
    const tamperedJwt = `${validJwt.slice(0, -4)}AAAA`;
    const expiredJwt = await createSignedMockFirebaseJwt(rsaKeys.privateKey, testKid, {
      exp: Math.floor(Date.now() / 1000) - 120
    });
    const wrongIssJwt = await createSignedMockFirebaseJwt(rsaKeys.privateKey, testKid, {
      iss: 'https://evil.example.com/proyecto-vel'
    });

    const jwtOk = await verifyUserTokenStrict(`Bearer ${validJwt}`, env, { fetchFn: jwksFetch });
    const jwtTampered = await verifyUserTokenStrict(`Bearer ${tamperedJwt}`, env, { fetchFn: jwksFetch });
    const jwtExpired = await verifyUserTokenStrict(`Bearer ${expiredJwt}`, env, { fetchFn: jwksFetch });
    const jwtWrongIss = await verifyUserTokenStrict(`Bearer ${wrongIssJwt}`, env, { fetchFn: jwksFetch });
    clearFirebaseJwksCacheForTests();

    assert(
      jwtOk.authenticated &&
        jwtOk.uid === 'uid-jwt-verified-1' &&
        !jwtTampered.authenticated &&
        !jwtExpired.authenticated &&
        !jwtWrongIss.authenticated,
      'verifyUserTokenStrict verifica criptográficamente firma RS256, exp e iss contra JWKS'
    );

    const goodPassForMov = (await createSubscriptionPass(
      subUidA,
      new Date(),
      60_000,
      undefined,
      env,
      { deviceId: movIdentity.deviceId }
    ))!;
    const passOtherDevice = (await createSubscriptionPass(
      subUidA,
      new Date(),
      60_000,
      undefined,
      env,
      { deviceId: 'VEL-MOV-OTRODISPOSITIVO' }
    ))!;
    const passExpired = (await createSubscriptionPass(
      subUidA,
      new Date(Date.now() - 120_000),
      1000,
      undefined,
      env,
      { deviceId: movIdentity.deviceId }
    ))!;
    const passTampered = `${goodPassForMov.slice(0, -3)}xxx`;

    const checkTampered = await verifySubscriptionPass(passTampered, new Date(), undefined, env, movIdentity.deviceId);
    const checkExpired = await verifySubscriptionPass(passExpired, new Date(), undefined, env, movIdentity.deviceId);
    const checkMismatch = await verifySubscriptionPass(
      passOtherDevice,
      new Date(),
      undefined,
      env,
      movIdentity.deviceId
    );
    assert(
      !checkTampered.valid &&
        checkTampered.code === 'INVALID_SIGNATURE' &&
        !checkExpired.valid &&
        checkExpired.code === 'EXPIRED' &&
        !checkMismatch.valid &&
        checkMismatch.code === 'PASS_DEVICE_MISMATCH',
      'verifySubscriptionPass rechaza firma manipulada, pase vencido y dispositivo distinto'
    );

    // Token anónimo rechazado como commercialIdToken
    const anonCommercialRes = await fetchAdapter('/api/device-session', {
      method: 'POST',
      headers: { Authorization: `Bearer valid-token-${movUid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'bind_subscription',
        deviceId: movIdentity.deviceId,
        commercialIdToken: `valid-token-${movUid}`
      })
    });
    const anonCommercialJson = await anonCommercialRes.json();
    assert(
      anonCommercialRes.status === 403 && anonCommercialJson.code === 'ANONYMOUS_NOT_ALLOWED',
      '/api/device-session rechaza commercialIdToken anónimo (403 ANONYMOUS_NOT_ALLOWED)'
    );

    // Usar pase válido vinculado al dispositivo MÓVIL (mueve MÓVIL de cuenta B a cuenta A) y verificar anti-replay jti
    const firstRedeem = await fetchAdapter('/api/device-session', {
      method: 'POST',
      headers: { Authorization: `Bearer valid-token-${movUid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'bind_subscription',
        deviceId: movIdentity.deviceId,
        subscriptionPass: goodPassForMov
      })
    });
    const firstRedeemJson = await firstRedeem.json();
    const replayRedeem = await fetchAdapter('/api/device-session', {
      method: 'POST',
      headers: { Authorization: `Bearer valid-token-${movUid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'bind_subscription',
        deviceId: movIdentity.deviceId,
        subscriptionPass: goodPassForMov
      })
    });
    const replayRedeemJson = await replayRedeem.json();
    assert(
      firstRedeem.status === 200 &&
        firstRedeemJson.device?.subscriptionUid === subUidA &&
        replayRedeem.status === 403 &&
        replayRedeemJson.code === 'PASS_ALREADY_USED',
      'subscriptionPass HMAC es de un solo uso (segundo intento rechazado con 403 PASS_ALREADY_USED)'
    );

    // ------------------------------------------------------------------
    // 7. Emparejamiento exitoso con misma cuenta activa + fallo de Firestore fail-closed sin revocaciones
    // ------------------------------------------------------------------
    console.log('\n--- 7. Emparejamiento con cuenta común + fallo Firestore (503 fail-closed sin revocar) ---');
    // Forzar reconexión limpia de movClient tras actualizar subscriptionUid en servidor
    movClient.forceReconnect();
    await waitFor(
      () =>
        movClient!.getState() === 'AUTHENTICATED' &&
        movClient!.getSnapshot().subscriptionStatus?.active === true,
      3000,
      'MÓVIL reconectado en cuenta A'
    );

    const validOffer = coreClient.startCorePairingOffer();
    await waitFor(
      () => Boolean(coreClient!.getSnapshot().pairingSession?.linkId),
      3000,
      'Oferta válida registrada en Relay'
    );
    movClient.claimPairingCode(validOffer!.code);
    await waitFor(
      () =>
        coreClient!.getState() === 'LINKED' &&
        movClient!.getState() === 'LINKED' &&
        movClient!.getSnapshot().peerOnline &&
        movClient!.getSnapshot().subscriptionStatus?.active === true,
      4000,
      'Emparejamiento exitoso bajo la misma cuenta activa A'
    );
    assert(
      dbMemory.devices.get(coreIdentity.deviceId)?.subscriptionUid === subUidA &&
        dbMemory.devices.get(movIdentity.deviceId)?.subscriptionUid === subUidA,
      'Con ambos teléfonos en la misma cuenta activa, Relay completa LINKED'
    );

    coreManager = new VelTransferManager({
      relayClient: coreClient,
      role: 'CORE',
      store: coreLocalStore
    });
    movManager = new VelTransferManager({
      relayClient: movClient,
      role: 'TERMINAL',
      store: movLocalStore
    });

    await movManager.addNote('Nota previa válida', 'Debe sobrevivir a fallos y vencimientos');
    await waitFor(
      () =>
        coreManager!.getSnapshot().items.length === 1 &&
        movManager!.getSnapshot().items.length === 0,
      4000,
      'Primera nota confirmada en CORE y eliminada de MÓVIL'
    );

    // Simular fallo de lectura en Firestore (fail-closed)
    dbMemory.setFailSubscriberLookup(true);
    const unavailableCheck = await verifyPairSubscriptionAccess(dbMemory.store, {
      coreSubscriptionUid: subUidA,
      terminalSubscriptionUid: subUidA
    });
    const sessionWhileUnavail = await fetchAdapter(
      `/api/device-session?deviceId=${encodeURIComponent(movIdentity.deviceId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer valid-token-${movUid}` }
      }
    );
    const sessionWhileUnavailJson = await sessionWhileUnavail.json();

    let firestoreFailureRejected = false;
    try {
      await movManager.addNote('Durante fallo Firestore', 'No debe enviarse si Firestore no confirma');
    } catch {
      firestoreFailureRejected = true;
    }
    await waitFor(
      () => movClient!.getSnapshot().subscriptionStatus?.verification === 'unavailable',
      3000,
      'Relay notifica SUBSCRIPTION_VERIFICATION_UNAVAILABLE en vivo'
    );
    await new Promise((r) => setTimeout(r, 150));

    assert(
      !unavailableCheck.ok &&
        unavailableCheck.statusCode === 503 &&
        unavailableCheck.code === 'SUBSCRIPTION_VERIFICATION_UNAVAILABLE' &&
        sessionWhileUnavailJson.subscriptionStatus?.verification === 'unavailable' &&
        coreManager.getSnapshot().items.length === 1 &&
        movManager.getSnapshot().items.every((i) => i.title !== 'Durante fallo Firestore') &&
        (firestoreFailureRejected || movManager.getSnapshot().items.length === 0) &&
        dbMemory.devices.get(coreIdentity.deviceId)?.status === 'paired' &&
        dbMemory.devices.get(movIdentity.deviceId)?.status === 'paired',
      'Fallo de verificación Firestore (503 fail-closed) bloquea el envío, no deja contenido en MÓVIL y NO revoca los dispositivos'
    );
    dbMemory.setFailSubscriberLookup(false);

    // ------------------------------------------------------------------
    // 8. Vencimiento en caliente durante sesión LINKED activa (sin caché)
    // ------------------------------------------------------------------
    console.log('\n--- 8. Vencimiento en vivo durante sesión LINKED activa (cero caché) ---');
    // Primero restaurar estado en cliente con reconexión rápida o comprobación directa:
    // Dejamos los sockets conectados y primero enviamos un heartbeat / estado activo, luego vencemos sin reconectar!
    dbMemory.subscribers.set(subUidA, {
      ...activeSubscriber(subUidA),
      estado: 'suspendido',
      venceEl: new Date(Date.now() - 11 * 24 * 3600_000).toISOString()
    });

    // Forzamos que movClient considere su estado de UI activo para disparar RELAY_DATA por socket activo,
    // o bien comprobamos desde el socket crudo si movClient ya conoce unavailable -> reactivamos brevemente estado activo primero:
    dbMemory.subscribers.set(subUidA, activeSubscriber(subUidA));
    movClient.forceReconnect();
    coreClient.forceReconnect();
    await waitFor(
      () =>
        movClient!.getState() === 'LINKED' &&
        coreClient!.getState() === 'LINKED' &&
        movClient!.getSnapshot().subscriptionStatus?.active === true &&
        coreClient!.getSnapshot().subscriptionStatus?.active === true &&
        movClient!.getSnapshot().peerOnline,
      4000,
      'Sesión LINKED activa antes del vencimiento en caliente'
    );

    // AHORA vencer la suscripción EN CALIENTE sin desconectar ninguno de los dos WebSockets!
    dbMemory.subscribers.set(subUidA, {
      ...activeSubscriber(subUidA),
      estado: 'suspendido',
      venceEl: new Date(Date.now() - 11 * 24 * 3600_000).toISOString()
    });

    let sawRevocationNotice = false;
    movClient.onStateChange((st) => {
      if (st === 'REVOKED') sawRevocationNotice = true;
    });

    // MÓVIL intenta enviar sin haber reconectado el socket: el servidor debe rechazar en caliente sin usar caché
    try {
      await movManager.addNote('En vivo tras vencer', 'No debe llegar a CORE ni revocar el teléfono');
    } catch {
      // El cliente ya conoce el vencimiento y rechaza antes de guardar el contenido.
    }
    await waitFor(
      () =>
        movClient!.getSnapshot().subscriptionStatus?.active === false &&
        movClient!.getSnapshot().subscriptionStatus?.estado === 'suspendido',
      4000,
      'Relay detecta vencimiento en vivo durante sesión LINKED'
    );
    await new Promise((r) => setTimeout(r, 150));

    const itemInMovAfterExpire = movManager
      .getSnapshot()
      .items.find((i) => i.title === 'En vivo tras vencer');
    assert(
      coreManager.getSnapshot().items.length === 1 &&
        !itemInMovAfterExpire &&
        !sawRevocationNotice &&
        coreClient.getState() === 'LINKED' &&
        movClient.getState() === 'LINKED' &&
        dbMemory.devices.get(coreIdentity.deviceId)?.status === 'paired' &&
        dbMemory.devices.get(movIdentity.deviceId)?.status === 'paired',
      'Vencimiento en vivo bloquea transmisión y evita conservar contenido en MÓVIL, sin revocar ni cerrar WS'
    );

    // ------------------------------------------------------------------
    // 9. Sin cola persistente ni reenvío automático; nueva captura tras renovar
    // ------------------------------------------------------------------
    console.log('\n--- 9. Sin cola persistente; nueva captura tras renovar la suscripción ---');
    let expiredNoteRejected = false;
    try {
      await movManager.addNote('Pendiente manual tras renovar', 'No debe persistir mientras la suscripción esté vencida');
    } catch {
      expiredNoteRejected = true;
    }
    assert(
      expiredNoteRejected &&
        movManager.getSnapshot().items.length === 0 &&
        coreManager.getSnapshot().items.length === 1,
      'Con suscripción vencida, MÓVIL rechaza la nota sin crear una cola local'
    );

    dbMemory.subscribers.set(subUidA, activeSubscriber(subUidA));
    coreClient.forceReconnect();
    movClient.forceReconnect();
    await waitFor(
      () =>
        coreClient!.getState() === 'LINKED' &&
        movClient!.getState() === 'LINKED' &&
        movClient!.getSnapshot().subscriptionStatus?.active === true &&
        movClient!.getSnapshot().peerOnline,
      4000,
      'Reconexión tras renovar suscripción'
    );

    await new Promise((r) => setTimeout(r, 300));
    assert(
      movManager.getSnapshot().items.length === 0 &&
        !coreManager.getSnapshot().items.some((i) => i.title === 'Pendiente manual tras renovar'),
      'Al renovar y reconectar no existe contenido anterior que se envíe automáticamente'
    );

    await movManager.addNote('Nota tras renovar', 'Nueva captura enviada con suscripción activa');
    await waitFor(
      () =>
        coreManager!.getSnapshot().items.some((i) => i.title === 'Nota tras renovar') &&
        movManager!.getSnapshot().items.length === 0,
      4000,
      'Nueva nota confirmada en CORE tras renovar'
    );
    assert(true, 'Tras renovar, el usuario vuelve a capturar y CORE conserva la nota sin copia en MÓVIL');

    // ------------------------------------------------------------------
    // 10. Revocación explícita del titular conserva copias locales en CORE
    // ------------------------------------------------------------------
    console.log('\n--- 10. Revocación explícita por el titular conserva datos en CORE ---');
    const coreCountBeforeRevoke = coreManager.getSnapshot().items.length;
    const revokeRes = await coreClient.revokePairedTerminal(
      movIdentity.deviceId,
      'Reemplazo expreso por el titular'
    );
    await waitFor(() => movClient!.getState() === 'REVOKED', 3000, 'MÓVIL pasa a REVOKED en vivo');

    assert(
      revokeRes.success &&
        revokeRes.persistedInFirestore &&
        revokeRes.disconnectedLive &&
        dbMemory.devices.get(movIdentity.deviceId)?.status === 'revoked' &&
        dbMemory.devices.get(coreIdentity.deviceId)?.status === 'registered' &&
        coreManager.getSnapshot().items.length === coreCountBeforeRevoke,
      'Revocación explícita del titular revoca MÓVIL y conserva las copias locales en VEL CORE'
    );
  } finally {
    coreManager?.dispose();
    movManager?.dispose();
    coreClient?.disconnect();
    movClient?.disconnect();
    soloMovClient?.disconnect();
    await server.stop();
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
  }

  console.log('\n==================================================================');
  console.log(`RESUMEN PRUEBA CONTROL ACCESO SUSCRIPCIÓN: ${passed} PASS / ${failed} FAIL`);
  console.log('==================================================================');
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('\n[ERROR FATAL CONTROL ACCESO SUSCRIPCIÓN]:', err);
  process.exit(1);
});
