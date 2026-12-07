import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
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
  ACCOUNT_DELETION_CONFIRM_KEYWORD,
  bindCommercialAccountToDevice,
  fetchCommercialAccountStatus,
  registerCommercialAccount,
  requestAccountDeactivation,
  setupNewDeviceIdentity
} from '../src/services/deviceIdentityService';
import { VelRelayClient } from '../src/services/relayClient';
import { VelTransferManager } from '../src/services/transferManager';
import { VelRelayServer } from '../server-vel/relay-server';
import { handleAccountRequest } from '../functions/api/account';
import { handleRegisterDevice } from '../functions/api/register-device';
import { handleDeviceSession } from '../functions/api/device-session';
import { handleRevokeDevice } from '../functions/api/revoke-device';
import {
  ConsumedSubscriptionPassRecord,
  DeviceTransactionContext,
  DeviceTransactionStore
} from '../cloudflare/shared/deviceAuthService';
import type { CloudflareEnv, SuscriptorAdminRecord } from '../cloudflare/shared/types';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`✓ [PASS] ${label}`);
  } else {
    failed++;
    console.error(`✗ [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 8000, label = 'condición'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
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
      return identity ? { ...identity } : null;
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
  let failNextDeactivation = false;
  let subscriberReadHook: (() => Promise<void>) | null = null;

  const store: DeviceTransactionStore = {
    async runTransaction<T>(fn: (ctx: DeviceTransactionContext) => Promise<T>): Promise<T> {
      if (failNextDeactivation) {
        failNextDeactivation = false;
        throw new Error('Simulated Firestore network error during deactivation');
      }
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
          const found = subscribers.get(uid);
          return found ? { ...found } : null;
        },
        async findSubscribersByEmailInTx(normalizedEmail) {
          const norm = normalizedEmail.trim().toLowerCase();
          return Array.from(subscribers.values())
            .filter((s) => s.email.trim().toLowerCase() === norm)
            .map((s) => ({ ...s }));
        },
        setSubscriberInTx(uid, record, merge) {
          const cur = subscribers.get(uid);
          subscribers.set(
            uid,
            merge && cur
              ? ({ ...cur, ...record } as SuscriptorAdminRecord)
              : ({ ...record } as SuscriptorAdminRecord)
          );
        },
        async findDevicesBySubscriptionUidInTx(subscriptionUid) {
          return Array.from(devices.values())
            .filter((d) => d.subscriptionUid === subscriptionUid)
            .map((d) => ({ ...d }));
        }
      };
      return fn(ctx);
    },
    async getSubscriber(uid) {
      if (subscriberReadHook) {
        const hook = subscriberReadHook;
        subscriberReadHook = null;
        await hook();
      }
      const found = subscribers.get(uid);
      return found ? { ...found } : null;
    },
    async updateSubscriberStatus(uid, patch) {
      const found = subscribers.get(uid);
      if (found) subscribers.set(uid, { ...found, ...patch });
    },
    async listDevicesBySubscriptionUid(subscriptionUid) {
      return Array.from(devices.values())
        .filter((d) => d.subscriptionUid === subscriptionUid)
        .map((d) => ({ ...d }));
    },
    async hasAcceptedContract() {
      return true;
    }
  };

  return {
    devices,
    links,
    authorizations,
    subscribers,
    setFailNextDeactivation(flag: boolean) {
      failNextDeactivation = flag;
    },
    setNextSubscriberReadHook(hook: (() => Promise<void>) | null) {
      subscriberReadHook = hook;
    },
    store
  };
}

function activeSubscriber(uid: string, email = `${uid}@vel.test`): SuscriptorAdminRecord {
  return {
    uid,
    email,
    estado: 'activo',
    plan: 'Suscripción mensual VEL',
    modalidadComercial: 'manual_30d',
    fechaAlta: new Date(Date.now() - 86_400_000).toISOString(),
    venceEl: new Date(Date.now() + 30 * 86_400_000).toISOString()
  };
}

async function runTests() {
  console.log('==================================================================');
  console.log('PRUEBA CONTROLADA: EMPAREJAMIENTO, SUSCRIPCIÓN, BAJAS Y REEMPLAZO');
  console.log('==================================================================\n');

  const testDir = path.join(process.cwd(), 'test', '.tmp-pairing-states');
  if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });

  const dbMemory = createInMemoryFirestoreDeviceStore();
  const deletedAuthUids: string[] = [];
  let simulateAccountNetworkError = false;
  let simulateRevokeServerError = false;

  const env: CloudflareEnv = {
    VEL_SUBSCRIPTION_HMAC_SECRET: 'vel-controlled-test-secret-01',
    FIREBASE_PROJECT_ID: 'proyecto-vel'
  };

  const verifyToken = async (authHeader?: string) => {
    const token = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (token.startsWith('valid-token-')) {
      const uid = token.slice('valid-token-'.length);
      return {
        authenticated: true as const,
        uid,
        email: '',
        claims: { uid, firebase: { sign_in_provider: 'anonymous' } }
      };
    }
    if (token.startsWith('commercial-token-')) {
      const uid = token.slice('commercial-token-'.length);
      return {
        authenticated: true as const,
        uid,
        email: `${uid}@vel.test`,
        claims: { uid, email: `${uid}@vel.test`, email_verified: true, firebase: { sign_in_provider: 'emailLink' } }
      };
    }
    return {
      authenticated: false as const,
      statusCode: 401 as const,
      reason: 'invalid_token' as const,
      message: 'Token inválido'
    };
  };

  const fetchAdapter = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const req = new Request(`https://proyecto-vel.pages.dev${urlStr}`, init);

    if (urlStr.startsWith('/api/register-device')) {
      return handleRegisterDevice(
        { request: req, env },
        { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
      );
    }
    if (urlStr.startsWith('/api/device-session')) {
      return handleDeviceSession(
        { request: req, env },
        {
          verifyToken,
          verifyCommercialToken: verifyToken,
          hasDbCredentials: () => true,
          getDeviceStore: () => dbMemory.store
        }
      );
    }
    if (urlStr.startsWith('/api/account')) {
      if (simulateAccountNetworkError) {
        return new Response(JSON.stringify({ success: false, error: 'Error de red simulado' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return handleAccountRequest(
        { request: req, env },
        {
          verifyToken,
          hasDbCredentials: () => true,
          getDeviceStore: () => dbMemory.store,
          deleteAuthUser: async (uid) => {
            deletedAuthUids.push(uid);
            return { deleted: true };
          }
        }
      );
    }
    if (urlStr.startsWith('/api/revoke-device')) {
      if (simulateRevokeServerError) {
        return new Response(JSON.stringify({ success: false, error: 'Fallo simulado de servidor' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return handleRevokeDevice(
        { request: req, env },
        { verifyToken, hasDbCredentials: () => true, getDeviceStore: () => dbMemory.store }
      );
    }
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  }) as typeof fetch;

  const server = new VelRelayServer({
    port: 0,
    storageDir: testDir,
    deviceStore: dbMemory.store,
    verifyToken,
    hasDbCredentials: () => true,
    heartbeatIntervalMs: 60_000
  });
  const port = await server.start();
  const wssUrl = `ws://127.0.0.1:${port}`;

  const coreStorage = createMemoryUnifiedStorage();
  const mov1Storage = createMemoryUnifiedStorage();
  const mov2Storage = createMemoryUnifiedStorage();

  const coreUid = 'anon-ctrl-core';
  const mov1Uid = 'anon-ctrl-mov1';
  const mov2Uid = 'anon-ctrl-mov2';

  const subUidA = 'sub-ctrl-a';
  const subUidB = 'sub-ctrl-b';
  dbMemory.subscribers.set(subUidA, activeSubscriber(subUidA, 'cuenta-a@vel.test'));
  dbMemory.subscribers.set(subUidB, {
    uid: subUidB,
    email: 'cuenta-b@vel.test',
    estado: 'pendiente_pago',
    plan: 'Suscripción mensual VEL',
    modalidadComercial: 'manual_30d',
    fechaAlta: new Date().toISOString(),
    venceEl: null
  });

  await setupNewDeviceIdentity('CORE', undefined, {
    storage: coreStorage,
    ensureAnonymousAuth: async () => ({ success: true, uid: coreUid, idToken: `valid-token-${coreUid}` }),
    fetchFn: fetchAdapter
  });
  await setupNewDeviceIdentity('TERMINAL', undefined, {
    storage: mov1Storage,
    ensureAnonymousAuth: async () => ({ success: true, uid: mov1Uid, idToken: `valid-token-${mov1Uid}` }),
    fetchFn: fetchAdapter
  });
  await setupNewDeviceIdentity('TERMINAL', undefined, {
    storage: mov2Storage,
    ensureAnonymousAuth: async () => ({ success: true, uid: mov2Uid, idToken: `valid-token-${mov2Uid}` }),
    fetchFn: fetchAdapter
  });

  const sentPairingOffers: Array<{ code: string; expiresAt: number }> = [];
  class SpyCoreSocket extends WebSocket {
    override send(data: any, ...args: any[]) {
      if (typeof data === 'string') {
        try {
          const parsed = JSON.parse(data);
          if (parsed?.type === 'PAIRING_OFFER') {
            sentPairingOffers.push({ code: parsed.code, expiresAt: parsed.expiresAt });
          }
        } catch {}
      }
      return (super.send as any)(data, ...args);
    }
  }

  let coreOnline = true;
  let movOnline = true;

  const mov1ServerMessages: Array<Record<string, any>> = [];
  class SpyMovSocket extends WebSocket {
    constructor(address: any, protocols?: any, options?: any) {
      super(address, protocols, options);
      this.on('message', (data: any) => {
        try {
          const text = typeof data === 'string' ? data : data?.toString?.('utf8') || '';
          if (text) mov1ServerMessages.push(JSON.parse(text));
        } catch {}
      });
    }
  }

  const coreClient = new VelRelayClient({
    storage: coreStorage,
    getFirebaseIdToken: async () => `valid-token-${coreUid}`,
    fetchFn: fetchAdapter,
    WebSocketImpl: SpyCoreSocket as any,
    reconnectBaseDelayMs: 50,
    reconnectMaxDelayMs: 200,
    isNetworkOnline: () => coreOnline
  });

  const mov1Client = new VelRelayClient({
    storage: mov1Storage,
    getFirebaseIdToken: async () => `valid-token-${mov1Uid}`,
    fetchFn: fetchAdapter,
    WebSocketImpl: SpyMovSocket as any,
    reconnectBaseDelayMs: 50,
    reconnectMaxDelayMs: 200,
    isNetworkOnline: () => movOnline
  });

  const coreManager = new VelTransferManager({
    relayClient: coreClient,
    role: 'CORE',
    store: new VelLocalStore(coreStorage)
  });
  const mov1Manager = new VelTransferManager({
    relayClient: mov1Client,
    role: 'TERMINAL',
    store: new VelLocalStore(mov1Storage)
  });

  try {
    // ==================================================================
    // B. BLOQUEO POR SUSCRIPCIÓN NO ACTIVA (ANTES DE VINCULAR)
    // ==================================================================
    console.log('--- B. Bloqueo de generación de código sin suscripción activa ---');
    // Antes de conectar (subscriptionStatus === null)
    const beforeAuthOffer = coreClient.startCorePairingOffer();
    check(
      beforeAuthOffer === null && sentPairingOffers.length === 0,
      'Sin conexión/verificación de servidor, startCorePairingOffer() no crea oferta ni envía PAIRING_OFFER'
    );

    coreClient.connect(wssUrl);
    mov1Client.connect(wssUrl);
    await waitFor(
      () => coreClient.getState() === 'AUTHENTICATED' && mov1Client.getState() === 'AUTHENTICATED',
      4000,
      'Autenticación inicial sin suscripción'
    );

    const noSubOffer = coreClient.startCorePairingOffer();
    check(
      noSubOffer === null &&
        coreClient.getSnapshot().pairingSession === null &&
        coreClient.getSnapshot().lastPairingErrorCode === 'SUBSCRIPTION_REQUIRED' &&
        sentPairingOffers.length === 0,
      'Suscripción sin_vincular bloquea oferta local y no envía PAIRING_OFFER por WebSocket'
    );

    // Simular cuenta B pendiente de pago (ni siquiera un retorno ?pago_retorno=aprobado en navegador puede desbloquear)
    await bindCommercialAccountToDevice(`commercial-token-${subUidB}`, {
      storage: coreStorage,
      getFreshToken: async () => `valid-token-${coreUid}`,
      fetchFn: fetchAdapter
    });
    coreClient.forceReconnect();
    await waitFor(
      () =>
        coreClient.getState() === 'AUTHENTICATED' &&
        coreClient.getSnapshot().subscriptionStatus?.estado === 'pendiente_pago',
      3000,
      'CORE refleja pendiente_pago del servidor'
    );
    const pendingPayOffer = coreClient.startCorePairingOffer();
    check(
      pendingPayOffer === null &&
        coreClient.getSnapshot().pairingSession === null &&
        sentPairingOffers.length === 0,
      'Suscripción pendiente_pago en servidor bloquea generación aunque el navegador tenga pago_retorno'
    );

    // Ahora vincular cuenta A activa y verificar en servidor -> se habilita
    await bindCommercialAccountToDevice(`commercial-token-${subUidA}`, {
      storage: coreStorage,
      getFreshToken: async () => `valid-token-${coreUid}`,
      fetchFn: fetchAdapter
    });
    await bindCommercialAccountToDevice(`commercial-token-${subUidA}`, {
      storage: mov1Storage,
      getFreshToken: async () => `valid-token-${mov1Uid}`,
      fetchFn: fetchAdapter
    });
    coreClient.forceReconnect();
    mov1Client.forceReconnect();
    await waitFor(
      () =>
        coreClient.getState() === 'AUTHENTICATED' &&
        coreClient.getSnapshot().subscriptionStatus?.active === true &&
        mov1Client.getState() === 'AUTHENTICATED' &&
        mov1Client.getSnapshot().subscriptionStatus?.active === true,
      3000,
      'CORE y MÓVIL verifican suscripción activa en servidor'
    );

    // ==================================================================
    // A. CÓDIGO DE EMPAREJAMIENTO CORE: ESTABILIDAD, RENOVACIÓN Y ERRORES
    // ==================================================================
    console.log('\n--- A. Código CORE: estabilidad, renovación por vencimiento y distinción de errores ---');
    const offer1 = coreClient.startCorePairingOffer({ ttlMs: 120 });
    await waitFor(() => Boolean(coreClient.getSnapshot().pairingSession?.linkId), 2000, 'Oferta 1 registrada');
    const offerCountAfterFirst = sentPairingOffers.length;
    const offer1Again = coreClient.startCorePairingOffer();
    check(
      Boolean(offer1 && offer1Again && offer1.code === offer1Again.code && sentPairingOffers.length === offerCountAfterFirst),
      'Una oferta vigente conserva el mismo código y no reenvía PAIRING_OFFER sin force'
    );

    const forcedOffer = coreClient.startCorePairingOffer({ force: true, ttlMs: 150 });
    await waitFor(() => Boolean(coreClient.getSnapshot().pairingSession?.linkId), 2000, 'Oferta forzada registrada');
    check(
      Boolean(forcedOffer && offer1 && sentPairingOffers.length === offerCountAfterFirst + 1 && forcedOffer.expiresAt >= offer1.expiresAt),
      'Renovación manual forzada ({ force: true }) genera una nueva oferta en el servidor'
    );

    // Simular vencimiento normal del servidor (PAIRING_ERROR OFFER_EXPIRED) -> stage EXPIRED + lastPairingErrorCode = OFFER_EXPIRED
    const expiredCode = forcedOffer!.code;
    const expiredLinkId = coreClient.getSnapshot().pairingSession!.linkId!;

    // 1. Error antiguo con código diferente debe ser ignorado
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: '000000',
      linkId: expiredLinkId,
      error: 'SERVER_CONFIG_PENDING',
      message: 'Error de código distinto'
    });
    check(
      coreClient.getSnapshot().pairingSession?.stage === 'OFFERING' &&
        coreClient.getSnapshot().pairingSession?.code === expiredCode &&
        coreClient.getSnapshot().lastPairingErrorCode === null &&
        coreClient.getSnapshot().lastError === null,
      'PAIRING_ERROR antiguo con código diferente es ignorado sin alterar la oferta vigente'
    );

    // 2. Error antiguo con código coincidente pero linkId diferente debe ser ignorado cuando ambos están disponibles
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: expiredCode,
      linkId: 'LNK-OLD-DIFFERENT-001',
      error: 'OFFER_EXPIRED',
      message: 'Expiró una oferta previa con el mismo código'
    });
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_CANCELLED',
      code: expiredCode,
      linkId: 'LNK-OLD-DIFFERENT-001',
      reason: 'PEER_DISCONNECTED'
    });
    check(
      coreClient.getSnapshot().pairingSession?.stage === 'OFFERING' &&
        coreClient.getSnapshot().pairingSession?.linkId === expiredLinkId &&
        coreClient.getSnapshot().lastPairingErrorCode === null &&
        coreClient.getSnapshot().lastError === null,
      'PAIRING_ERROR y PAIRING_CANCELLED con mismo code pero distinto linkId son ignorados'
    );

    // 4a. Verificación en servidor: OFFER_NOT_FOUND devuelve code sin inventar linkId, y OFFER_EXPIRED en handlePairingClaim incluye code y linkId
    const notFoundBefore = mov1ServerMessages.length;
    mov1Client.claimPairingCode('999888');
    await waitFor(
      () =>
        mov1ServerMessages
          .slice(notFoundBefore)
          .some((m) => m.type === 'PAIRING_ERROR' && m.error === 'OFFER_NOT_FOUND'),
      2000,
      'Servidor responde OFFER_NOT_FOUND'
    );
    const notFoundMsg = mov1ServerMessages
      .slice(notFoundBefore)
      .find((m) => m.type === 'PAIRING_ERROR' && m.error === 'OFFER_NOT_FOUND')!;
    check(
      notFoundMsg.code === '999888' && notFoundMsg.linkId === undefined,
      'Servidor en OFFER_NOT_FOUND incluye code solicitado y no inventa linkId'
    );

    // Probar emisión real de handlePairingClaim cuando offer ya expiró en servidor (conserva offer.code y offer.linkId)
    const mov1DeviceId = (await mov1Storage.getIdentity())!.deviceId;
    const serverMov1Ws = ((server as any).clients as Map<string, any>).get(mov1DeviceId)!.ws;
    const serverOffersMap = (server as any).pairingOffers as Map<string, any>;
    const serverOfferRef = serverOffersMap.get(expiredCode);
    const savedExpiresAt = serverOfferRef.expiresAt;
    serverOfferRef.expiresAt = Date.now() - 10;
    const expiredClaimBefore = mov1ServerMessages.length;
    await (server as any).handlePairingClaim(serverMov1Ws, {
      type: 'PAIRING_CLAIM',
      code: expiredCode,
      claimerDeviceId: mov1DeviceId
    });
    await waitFor(
      () =>
        mov1ServerMessages
          .slice(expiredClaimBefore)
          .some((m) => m.type === 'PAIRING_ERROR' && m.error === 'OFFER_EXPIRED'),
      2000,
      'Servidor responde OFFER_EXPIRED'
    );
    const serverExpiredMsg = mov1ServerMessages
      .slice(expiredClaimBefore)
      .find((m) => m.type === 'PAIRING_ERROR' && m.error === 'OFFER_EXPIRED')!;
    check(
      serverExpiredMsg.code === expiredCode && serverExpiredMsg.linkId === expiredLinkId,
      'Servidor emite PAIRING_ERROR OFFER_EXPIRED con code y linkId de la oferta expirada'
    );
    if (serverOfferRef) serverOfferRef.expiresAt = savedExpiresAt;

    // 4b. OFFER_EXPIRED legítimo en CORE -> stage EXPIRED + lastPairingErrorCode = OFFER_EXPIRED
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: expiredCode,
      linkId: expiredLinkId,
      error: 'OFFER_EXPIRED',
      message: 'Este código expiró (dura 5 minutos). Genera uno nuevo en VEL CORE.'
    });
    const expiredSnap = coreClient.getSnapshot();
    check(
      expiredSnap.pairingSession?.stage === 'EXPIRED' &&
        expiredSnap.lastPairingErrorCode === 'OFFER_EXPIRED',
      'OFFER_EXPIRED legítimo marca stage=EXPIRED y lastPairingErrorCode=OFFER_EXPIRED distinguible de errores reales'
    );

    // Simular una única renovación controlada desde la capa UI cuando stage === 'EXPIRED' y lastPairingErrorCode === 'OFFER_EXPIRED'
    const renewedOffer = coreClient.startCorePairingOffer({ force: true, ttlMs: 300_000 });
    await waitFor(
      () =>
        Boolean(
          coreClient.getSnapshot().pairingSession?.linkId &&
            coreClient.getSnapshot().pairingSession?.linkId !== expiredLinkId
        ),
      2000,
      'Oferta renovada registrada'
    );
    const renewedLinkId = coreClient.getSnapshot().pairingSession!.linkId!;

    // Simular llegada tardía (race condition) de OFFER_EXPIRED y PAIRING_CANCELLED del código anterior
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: expiredCode,
      linkId: expiredLinkId,
      error: 'OFFER_EXPIRED',
      message: 'Este código expiró.'
    });
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_CANCELLED',
      code: expiredCode,
      linkId: expiredLinkId,
      reason: 'PEER_DISCONNECTED'
    });
    check(
      Boolean(renewedOffer) &&
        coreClient.getSnapshot().pairingSession?.code === renewedOffer!.code &&
        coreClient.getSnapshot().pairingSession?.stage === 'OFFERING' &&
        coreClient.getSnapshot().lastPairingErrorCode === null &&
        coreClient.getSnapshot().lastError === null,
      'Renovación única reemplaza oferta vencida y notificaciones tardías del código anterior no la corrompen'
    );

    // 6b. Inmunidad ante desfase horario en PAIRING_OFFER_REGISTERED + generación única sin bucle
    const offersCountBeforeSkew = sentPairingOffers.length;
    const skewedServerNow = Date.now() - 15 * 60_000;
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_OFFER_REGISTERED',
      code: renewedOffer!.code,
      linkId: renewedLinkId,
      expiresAt: skewedServerNow + 5 * 60_000,
      timestamp: skewedServerNow
    });
    const afterSkewSnap = coreClient.getSnapshot();
    const repeatCall1 = coreClient.startCorePairingOffer();
    const repeatCall2 = coreClient.startCorePairingOffer();
    check(
      Boolean(afterSkewSnap.pairingSession) &&
        afterSkewSnap.pairingSession!.expiresAt > Date.now() + 4 * 60_000 &&
        afterSkewSnap.pairingSession!.stage === 'OFFERING' &&
        repeatCall1?.code === renewedOffer!.code &&
        repeatCall2?.code === renewedOffer!.code &&
        sentPairingOffers.length === offersCountBeforeSkew,
      'Desfase horario cliente/servidor en PAIRING_OFFER_REGISTERED conserva TTL restante y llamadas repetidas sin force no regeneran códigos'
    );

    // 6c. Verificar que src/App.tsx no contiene renovación automática en bucle al expirar el código
    const appSource = fs.readFileSync(path.join(process.cwd(), 'src', 'App.tsx'), 'utf8');
    const forceCallsInApp = appSource.match(/startCorePairingOffer\(\s*\{\s*force:\s*true\s*\}\s*\)/g) || [];
    check(
      !appSource.includes('coreExpiredRenewedCodeRef') &&
        forceCallsInApp.length === 1 &&
        appSource.includes('isPairingCodeExpired'),
      'src/App.tsx genera código automáticamente una sola vez y reserva { force: true } exclusivamente para la acción manual del usuario'
    );

    // 7. PAIRING_CONFIRMED antiguo (distinto code o distinto linkId) ignorado cuando existe oferta nueva
    const realCoreId = (await coreStorage.getIdentity())!.deviceId;
    const realMovId = (await mov1Storage.getIdentity())!.deviceId;
    await (coreClient as any).handleServerMessage({
      type: 'PAIRING_CONFIRMED',
      code: expiredCode,
      link: {
        linkId: expiredLinkId,
        coreDeviceId: realCoreId,
        terminalDeviceId: realMovId
      }
    });
    await (coreClient as any).handleServerMessage({
      type: 'PAIRING_CONFIRMED',
      code: renewedOffer!.code,
      link: {
        linkId: 'LNK-STALE-MISMATCH-002',
        coreDeviceId: realCoreId,
        terminalDeviceId: realMovId
      }
    });
    check(
      coreClient.getState() === 'AUTHENTICATED' &&
        coreClient.getSnapshot().pairingSession?.stage === 'OFFERING' &&
        coreClient.getSnapshot().pairingSession?.linkId === renewedLinkId,
      'PAIRING_CONFIRMED antiguo (distinto code o distinto linkId) es ignorado cuando hay una oferta nueva'
    );

    // 5. Error de suscripción antiguo NO altera subscriptionStatus; error de suscripción vigente SÍ lo conserva
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: expiredCode,
      linkId: expiredLinkId,
      error: 'SUBSCRIPTION_EXPIRED',
      message: 'Error viejo de suscripción',
      subscriptionStatus: {
        linked: true,
        active: false,
        estado: 'vencido',
        verification: 'verified'
      }
    });
    check(
      coreClient.getSnapshot().subscriptionStatus?.active === true &&
        coreClient.getSnapshot().pairingSession?.stage === 'OFFERING',
      'Error de suscripción antiguo (código/linkId previo) no sobrescribe subscriptionStatus activo'
    );

    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: renewedOffer!.code,
      linkId: renewedLinkId,
      error: 'SUBSCRIPTION_EXPIRED',
      message: 'Suscripción vencida vigente.',
      subscriptionStatus: {
        linked: true,
        active: false,
        estado: 'suspendido',
        verification: 'verified',
        reason: 'Suscripción vencida vigente.'
      }
    });
    check(
      coreClient.getSnapshot().pairingSession?.stage === 'CANCELLED' &&
        coreClient.getSnapshot().lastPairingErrorCode === 'SUBSCRIPTION_EXPIRED' &&
        coreClient.getSnapshot().subscriptionStatus?.active === false &&
        coreClient.getSnapshot().subscriptionStatus?.estado === 'suspendido',
      'Error de suscripción de la oferta vigente se muestra como suspendida y conserva subscriptionStatus'
    );

    // Restaurar subscriptionStatus activa en CORE para las pruebas siguientes
    (coreClient as any).handleServerMessage({
      type: 'SUBSCRIPTION_STATUS',
      subscriptionStatus: {
        linked: true,
        active: true,
        estado: 'activo',
        verification: 'verified'
      }
    });

    // 6. Compatibilidad: PAIRING_ERROR sin code ni linkId cuando existe sesión activa no confirmada
    const compatOffer = coreClient.startCorePairingOffer({ force: true })!;
    await waitFor(
      () =>
        Boolean(
          coreClient.getSnapshot().pairingSession?.code === compatOffer.code &&
            coreClient.getSnapshot().pairingSession?.linkId
        ),
      2000,
      'Oferta para prueba de compatibilidad sin IDs'
    );
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      error: 'CORE_UNAVAILABLE',
      message: 'Error heredado sin identificadores.'
    });
    check(
      coreClient.getSnapshot().pairingSession?.stage === 'CANCELLED' &&
        coreClient.getSnapshot().lastPairingErrorCode === 'CORE_UNAVAILABLE' &&
        coreClient.getSnapshot().lastError === 'Error heredado sin identificadores.',
      'PAIRING_ERROR sin code/linkId mantiene compatibilidad cuando hay sesión activa no confirmada'
    );

    // Simular llegada de notificaciones antiguas cuando NO existe sesión activa
    coreClient.resetPairingSession();
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: expiredCode,
      error: 'SERVER_CONFIG_PENDING',
      message: 'Error tardío sin sesión'
    });
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_CANCELLED',
      code: expiredCode,
      reason: 'CANCELLED_BY_PEER'
    });
    const noSessionSnap = coreClient.getSnapshot();
    check(
      noSessionSnap.pairingSession === null &&
        noSessionSnap.lastPairingErrorCode === null &&
        noSessionSnap.lastError === null,
      'Notificaciones tardías sin sesión activa no modifican estado ni registran error'
    );

    // 3. Reabrir oferta válida y simular error real legítimo con code y linkId coincidentes
    const errOffer = coreClient.startCorePairingOffer({ force: true })!;
    await waitFor(
      () =>
        Boolean(
          coreClient.getSnapshot().pairingSession?.code === errOffer.code &&
            coreClient.getSnapshot().pairingSession?.linkId
        ),
      2000,
      'Oferta para prueba de error real'
    );
    const errOfferLinkId = coreClient.getSnapshot().pairingSession!.linkId!;
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      code: errOffer.code,
      linkId: errOfferLinkId,
      error: 'SERVER_CONFIG_PENDING',
      message: 'Error real del servidor.'
    });
    const realErrSnap = coreClient.getSnapshot();
    check(
      realErrSnap.pairingSession?.stage === 'CANCELLED' &&
        realErrSnap.lastPairingErrorCode === 'SERVER_CONFIG_PENDING' &&
        realErrSnap.lastError === 'Error real del servidor.',
      'Error legítimo con code y linkId coincidentes pasa a CANCELLED sin bucle'
    );

    // 10. Operación asíncrona en servidor: handlePairingClaim captura oferta local aunque CORE genere otra durante el await
    const asyncOffer1 = coreClient.startCorePairingOffer({ force: true })!;
    await waitFor(
      () =>
        Boolean(
          coreClient.getSnapshot().pairingSession?.code === asyncOffer1.code &&
            coreClient.getSnapshot().pairingSession?.linkId
        ),
      2000,
      'Oferta 1 para prueba asíncrona'
    );
    const asyncLinkId1 = coreClient.getSnapshot().pairingSession!.linkId!;
    let releaseAsyncClaim!: () => void;
    let enteredAsyncClaim!: () => void;
    const enteredPromise = new Promise<void>((res) => {
      enteredAsyncClaim = res;
    });
    const holdAsyncClaim = new Promise<void>((res) => {
      releaseAsyncClaim = res;
    });
    dbMemory.setNextSubscriberReadHook(async () => {
      enteredAsyncClaim();
      await holdAsyncClaim;
    });

    const asyncMsgStartIdx = mov1ServerMessages.length;
    mov1Client.claimPairingCode(asyncOffer1.code);
    await enteredPromise;

    // Mientras handlePairingClaim está esperando, CORE reemplaza la oferta en el servidor y cambia cuenta a pendiente_pago
    const asyncOffer2 = coreClient.startCorePairingOffer({ force: true })!;
    await waitFor(
      () =>
        Boolean(
          coreClient.getSnapshot().pairingSession?.code === asyncOffer2.code &&
            coreClient.getSnapshot().pairingSession?.linkId &&
            coreClient.getSnapshot().pairingSession?.linkId !== asyncLinkId1
        ),
      2000,
      'Oferta 2 registrada durante operación asíncrona'
    );
    const asyncLinkId2 = coreClient.getSnapshot().pairingSession!.linkId!;

    const origSubA = { ...dbMemory.subscribers.get(subUidA)! };
    dbMemory.subscribers.set(subUidA, { ...origSubA, estado: 'pendiente_pago' });
    releaseAsyncClaim();

    await waitFor(
      () =>
        mov1ServerMessages
          .slice(asyncMsgStartIdx)
          .some((m) => m.type === 'PAIRING_ERROR' && m.code === asyncOffer1.code),
      3000,
      'Servidor emite PAIRING_ERROR de operación asíncrona con oferta original'
    );
    const asyncErrMsg = mov1ServerMessages
      .slice(asyncMsgStartIdx)
      .find((m) => m.type === 'PAIRING_ERROR' && m.code === asyncOffer1.code)!;

    // Entregar ese error tardío al CORE que ya tiene asyncOffer2 -> debe ignorarlo
    (coreClient as any).handleServerMessage(asyncErrMsg);
    check(
      asyncErrMsg.code === asyncOffer1.code &&
        asyncErrMsg.linkId === asyncLinkId1 &&
        asyncErrMsg.linkId !== asyncLinkId2 &&
        coreClient.getSnapshot().pairingSession?.code === asyncOffer2.code &&
        coreClient.getSnapshot().pairingSession?.linkId === asyncLinkId2 &&
        coreClient.getSnapshot().pairingSession?.stage === 'OFFERING' &&
        coreClient.getSnapshot().lastPairingErrorCode === null,
      'Operación asíncrona en servidor emite code y linkId de oferta original y cliente con oferta nueva lo ignora'
    );
    dbMemory.subscribers.set(subUidA, origSubA);
    mov1Client.resetPairingSession();

    // 8. Confirmación legítima sin pairingSession previa (caso directo sin sesión local completa)
    const directStorage = createMemoryUnifiedStorage();
    await setupNewDeviceIdentity('TERMINAL', undefined, {
      storage: directStorage,
      ensureAnonymousAuth: async () => ({ success: true, uid: 'anon-direct', idToken: 'valid-token-anon-direct' }),
      fetchFn: fetchAdapter
    });
    const directClient = new VelRelayClient({
      storage: directStorage,
      getFirebaseIdToken: async () => 'valid-token-anon-direct',
      fetchFn: fetchAdapter,
      WebSocketImpl: WebSocket
    });
    await (directClient as any).handleServerMessage({
      type: 'PAIRING_CONFIRMED',
      code: '123456',
      link: {
        linkId: 'LNK-DIRECT-NO-SESSION',
        coreDeviceId: realCoreId,
        terminalDeviceId: (await directStorage.getIdentity())!.deviceId
      }
    });
    check(
      directClient.getState() === 'LINKED' &&
        directClient.getSnapshot().identity?.activeLinkId === 'LNK-DIRECT-NO-SESSION',
      'Confirmación legítima es aceptada aun cuando no exista pairingSession local previa'
    );
    directClient.disconnect();

    // 8b. Concurrencia en onPairingConfirmed: sesión existente al entrar pasa a null durante await getIdentity() -> descartar
    const raceStorage = createMemoryUnifiedStorage();
    const raceUid = 'anon-race-confirm';
    await setupNewDeviceIdentity('TERMINAL', undefined, {
      storage: raceStorage,
      ensureAnonymousAuth: async () => ({ success: true, uid: raceUid, idToken: `valid-token-${raceUid}` }),
      fetchFn: fetchAdapter
    });
    const raceClient = new VelRelayClient({
      storage: raceStorage,
      getFirebaseIdToken: async () => `valid-token-${raceUid}`,
      fetchFn: fetchAdapter,
      WebSocketImpl: WebSocket
    });
    raceClient.connect(wssUrl);
    await waitFor(() => raceClient.getState() === 'AUTHENTICATED', 3000, 'raceClient autenticado');

    raceClient.claimPairingCode('454545');
    const raceDeviceId = (await raceStorage.getIdentity())!.deviceId;
    let enteredRaceGetIdentity!: () => void;
    let releaseRaceGetIdentity!: () => void;
    const enteredRacePromise = new Promise<void>((res) => {
      enteredRaceGetIdentity = res;
    });
    const holdRacePromise = new Promise<void>((res) => {
      releaseRaceGetIdentity = res;
    });
    const originalRaceGetIdentity = raceStorage.getIdentity.bind(raceStorage);
    raceStorage.getIdentity = async () => {
      raceStorage.getIdentity = originalRaceGetIdentity;
      enteredRaceGetIdentity();
      await holdRacePromise;
      return originalRaceGetIdentity();
    };

    const confirmPromise = (raceClient as any).handleServerMessage({
      type: 'PAIRING_CONFIRMED',
      code: '454545',
      link: {
        linkId: 'LNK-RACE-CANCELLED-01',
        coreDeviceId: realCoreId,
        terminalDeviceId: raceDeviceId
      }
    });
    await enteredRacePromise;
    raceClient.resetPairingSession();
    releaseRaceGetIdentity();
    await confirmPromise;

    const raceIdentityAfter = (await raceStorage.getIdentity())!;
    check(
      raceClient.getState() === 'AUTHENTICATED' &&
        raceClient.getSnapshot().pairingSession === null &&
        raceIdentityAfter.registrationStatus === 'registered' &&
        raceIdentityAfter.activeLinkId === null,
      'PAIRING_CONFIRMED se descarta si la sesión existente pasa a null durante la lectura de identidad'
    );

    // Verificar que si sessionAtEntry ya era null desde el inicio, la confirmación legítima sigue funcionando
    await (raceClient as any).handleServerMessage({
      type: 'PAIRING_CONFIRMED',
      code: '454545',
      link: {
        linkId: 'LNK-RACE-LEGIT-NULL-ENTRY',
        coreDeviceId: realCoreId,
        terminalDeviceId: raceDeviceId
      }
    });
    const raceIdentityConfirmed = (await raceStorage.getIdentity())!;
    check(
      raceClient.getState() === 'LINKED' &&
        raceIdentityConfirmed.registrationStatus === 'paired' &&
        raceIdentityConfirmed.activeLinkId === 'LNK-RACE-LEGIT-NULL-ENTRY',
      'Primera confirmación legítima cuando sessionAtEntry === null continúa siendo aceptada'
    );
    raceClient.disconnect();

    // Generar código válido limpio y emparejar para probar CONFIRMED + Sección D
    const liveOffer = coreClient.startCorePairingOffer({ force: true })!;
    await waitFor(
      () =>
        Boolean(
          coreClient.getSnapshot().pairingSession?.code === liveOffer.code &&
            coreClient.getSnapshot().pairingSession?.linkId
        ),
      2000,
      'Oferta final para emparejar'
    );
    mov1Client.claimPairingCode(liveOffer.code);
    await waitFor(
      () => coreClient.getState() === 'LINKED' && mov1Client.getState() === 'LINKED',
      4000,
      'CORE y MÓVIL 1 emparejados'
    );
    const confirmedLinkId = coreClient.getSnapshot().pairingSession!.linkId!;

    // 9. Sesión CONFIRMED inmutable ante errores, cancelaciones o confirmaciones de otro vínculo
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_ERROR',
      error: 'OFFER_EXPIRED',
      message: 'Tardío'
    });
    (coreClient as any).handleServerMessage({
      type: 'PAIRING_CANCELLED',
      code: liveOffer.code,
      linkId: confirmedLinkId,
      reason: 'PEER_DISCONNECTED'
    });
    await (coreClient as any).handleServerMessage({
      type: 'PAIRING_CONFIRMED',
      code: '777666',
      link: {
        linkId: 'LNK-OTHER-HIJACK-999',
        coreDeviceId: realCoreId,
        terminalDeviceId: 'OTHER-TERMINAL-999'
      }
    });
    check(
      coreClient.getSnapshot().pairingSession?.stage === 'CONFIRMED' &&
        coreClient.getSnapshot().pairingSession?.linkId === confirmedLinkId &&
        coreClient.getSnapshot().identity?.activeLinkId === confirmedLinkId &&
        coreClient.getSnapshot().lastPairingErrorCode === null &&
        coreClient.getSnapshot().lastError === null,
      'Sesión CONFIRMED permanece inmutable ante errores, cancelaciones o PAIRING_CONFIRMED de otro vínculo'
    );

    // ==================================================================
    // D. TRANSFERENCIA REAL Y RECONEXIÓN (SIN AUTO-ENVÍO)
    // ==================================================================
    console.log('\n--- D. Transferencia real, estado offline y NO auto-envío al reconectar ---');
    movOnline = false;
    mov1Client.notifyNetworkOffline();
    await waitFor(() => mov1Client.getState() === 'DISCONNECTED', 2000, 'MÓVIL 1 offline');

    let offlineNoteRejected = false;
    try {
      await mov1Manager.addNote('Nota offline controlada', 'No debe persistir sin CORE conectado');
    } catch {
      offlineNoteRejected = true;
    }
    check(
      offlineNoteRejected &&
        mov1Manager.getSnapshot().items.length === 0 &&
        coreManager.getSnapshot().items.length === 0,
      'Sin CORE conectado, MÓVIL rechaza la nota y no conserva contenido pendiente'
    );

    movOnline = true;
    mov1Client.notifyNetworkOnline();
    await waitFor(
      () => mov1Client.getState() === 'LINKED' && mov1Client.getSnapshot().peerOnline,
      4000,
      'MÓVIL 1 reconectado con CORE'
    );
    await new Promise((r) => setTimeout(r, 250));
    check(
      mov1Manager.getSnapshot().items.length === 0 && coreManager.getSnapshot().items.length === 0,
      'Al recuperar conexión no existe auto-envío ni cola automática oculta'
    );

    await mov1Manager.addNote('Nota tras reconexión', 'Envío realizado con CORE conectado');
    await waitFor(
      () =>
        coreManager.getSnapshot().items.length === 1 &&
        mov1Manager.getSnapshot().items.length === 0,
      4000,
      'Nota confirmada en CORE y eliminada de MÓVIL'
    );
    check(
      mov1Manager.getSnapshot().items.length === 0,
      'Tras el ACK confirmado, MÓVIL no conserva la copia del contenido'
    );

    // ==================================================================
    // E. REEMPLAZO DE TELÉFONO MÓVIL
    // ==================================================================
    console.log('\n--- E. Reemplazo controlado de teléfono MÓVIL ---');
    // Falla de servidor -> ESTADO DESCONOCIDO y conserva vínculo
    coreOnline = false;
    coreClient.notifyNetworkOffline();
    simulateRevokeServerError = true;
    const failedReplace = await coreClient.replacePairedMobile();
    simulateRevokeServerError = false;
    const coreIdStillPaired = (await coreStorage.getIdentity())!;
    check(
      !failedReplace.success &&
        coreClient.getSnapshot().revocationStatus === 'UNKNOWN' &&
        coreIdStillPaired.registrationStatus === 'paired',
      'Fallo de confirmación al reemplazar reporta ESTADO DESCONOCIDO y conserva vínculo'
    );

    // Reconectar CORE y reemplazar MÓVIL 1 en vivo -> REVOCED en MÓVIL 1 y preserva vault en CORE
    coreOnline = true;
    coreClient.notifyNetworkOnline();
    await waitFor(() => coreClient.getState() === 'LINKED', 4000, 'CORE reconectado');

    const okReplace = await coreClient.replacePairedMobile();
    await waitFor(() => mov1Client.getState() === 'REVOKED', 3000, 'MÓVIL 1 revocado en vivo');
    check(
      okReplace.success &&
        okReplace.persistedInFirestore &&
        okReplace.disconnectedLive &&
        coreManager.getSnapshot().items.length === 1,
      'Reemplazo confirmado revoca MÓVIL 1 en vivo y conserva copias locales en VEL CORE'
    );

    // Conectar MÓVIL 2 con suscripción activa
    await bindCommercialAccountToDevice(`commercial-token-${subUidA}`, {
      storage: mov2Storage,
      getFreshToken: async () => `valid-token-${mov2Uid}`,
      fetchFn: fetchAdapter
    });
    const mov2Client = new VelRelayClient({
      storage: mov2Storage,
      getFirebaseIdToken: async () => `valid-token-${mov2Uid}`,
      fetchFn: fetchAdapter,
      WebSocketImpl: WebSocket
    });
    const mov2Manager = new VelTransferManager({
      relayClient: mov2Client,
      role: 'TERMINAL',
      store: new VelLocalStore(mov2Storage)
    });
    mov2Client.connect(wssUrl);
    await waitFor(() => mov2Client.getState() === 'AUTHENTICATED', 3000, 'MÓVIL 2 autenticado');
    const offerForMov2 = coreClient.startCorePairingOffer({ force: true })!;
    await waitFor(() => Boolean(coreClient.getSnapshot().pairingSession?.linkId), 2000, 'Oferta para MÓVIL 2');
    mov2Client.claimPairingCode(offerForMov2.code);
    await waitFor(
      () => coreClient.getState() === 'LINKED' && mov2Client.getState() === 'LINKED',
      4000,
      'CORE emparejado con MÓVIL 2'
    );
    check(
      mov2Manager.getSnapshot().items.length === 0 && coreManager.getSnapshot().items.length === 1,
      'MÓVIL 2 empareja con identidad y sesión E2EE propia sin copiar automáticamente los respaldos de CORE'
    );

    // ==================================================================
    // C. ESTADOS COMERCIALES, CAMBIO DE CUENTA Y BAJA CONTROLADA
    // ==================================================================
    console.log('\n--- C. Estados comerciales, cambio de cuenta y baja confirmada vs fallida ---');
    // 1. Consulta real de cuenta A y cambio a cuenta B sin reutilizar estado previo
    const acctA = await registerCommercialAccount(`commercial-token-${subUidA}`, { fetchFn: fetchAdapter });
    const acctB = await fetchCommercialAccountStatus(`commercial-token-${subUidB}`, { fetchFn: fetchAdapter });
    coreClient.clearSubscriptionStatus();
    check(
      acctA.subscriptionStatus?.active === true &&
        acctB.subscriptionStatus?.active === false &&
        acctB.subscriptionStatus?.estado === 'pendiente_pago' &&
        coreClient.getSnapshot().subscriptionStatus === null,
      'Cambio de cuenta consulta estado real del servidor y clearSubscriptionStatus limpia caché previa'
    );

    // 2. Fallo de comunicación al solicitar baja NO marca cuenta cancelada ni revoca dispositivo
    simulateAccountNetworkError = true;
    const failedDeactivation = await requestAccountDeactivation(
      `commercial-token-${subUidA}`,
      ACCOUNT_DELETION_CONFIRM_KEYWORD,
      { storage: coreStorage, fetchFn: fetchAdapter }
    );
    simulateAccountNetworkError = false;
    const coreBeforeDeact = (await coreStorage.getIdentity())!;
    check(
      !failedDeactivation.success &&
        coreBeforeDeact.registrationStatus !== 'revoked' &&
        dbMemory.subscribers.get(subUidA)?.estado === 'activo',
      'Fallo de comunicación en baja no presenta cuenta cancelada ni revoca dispositivo local'
    );

    // 2b. Si el servidor no confirmó revocación del dispositivo (revokedThisDevice=false), aplica cancelado SIN revocar el dispositivo local
    await mov2Client.applyConfirmedAccountDeactivation(false);
    const mov2AfterNonRevokedDeact = (await mov2Storage.getIdentity())!;
    check(
      mov2Client.getSnapshot().subscriptionStatus?.estado === 'cancelado' &&
        mov2Client.getSnapshot().subscriptionStatus?.active === false &&
        mov2Client.getState() !== 'REVOKED' &&
        mov2AfterNonRevokedDeact.registrationStatus !== 'revoked',
      'applyConfirmedAccountDeactivation(false) marca cancelado/inactivo sin revocar dispositivos no confirmados'
    );

    // 3. Baja confirmada por el servidor -> cancelado + dispositivos revocados + copias locales intactas
    const okDeactivation = await requestAccountDeactivation(
      `commercial-token-${subUidA}`,
      ACCOUNT_DELETION_CONFIRM_KEYWORD,
      { storage: coreStorage, fetchFn: fetchAdapter }
    );
    const coreRevokedThisDevice = Boolean(okDeactivation.revokedDeviceIds?.includes(coreBeforeDeact.deviceId));
    await coreClient.applyConfirmedAccountDeactivation(coreRevokedThisDevice);
    const coreAfterDeact = (await coreStorage.getIdentity())!;
    check(
      okDeactivation.success &&
        coreRevokedThisDevice &&
        deletedAuthUids.includes(subUidA) &&
        coreClient.getSnapshot().subscriptionStatus?.estado === 'cancelado' &&
        coreClient.getSnapshot().subscriptionStatus?.active === false &&
        coreClient.getState() === 'REVOKED' &&
        coreAfterDeact.registrationStatus === 'revoked' &&
        coreManager.getSnapshot().items.length === 1,
      'Baja confirmada marca suscripción cancelada/inactiva, revoca dispositivos en servidor y conserva Vault local'
    );

    mov2Manager.dispose();
    mov2Client.disconnect();
  } finally {
    coreManager.dispose();
    mov1Manager.dispose();
    coreClient.disconnect();
    mov1Client.disconnect();
    await server.stop();
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
  }

  console.log('\n==================================================================');
  console.log(`RESUMEN PRUEBA CONTROLADA: ${passed} PASS / ${failed} FAIL`);
  console.log('==================================================================');
  assert.equal(failed, 0);
}

runTests().catch((err) => {
  console.error('\n[ERROR FATAL PRUEBA CONTROLADA]:', err);
  process.exit(1);
});
