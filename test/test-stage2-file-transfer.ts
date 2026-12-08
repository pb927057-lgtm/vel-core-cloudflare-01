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
import { toExactArrayBuffer } from '../src/crypto/fileHash';
import { VelUnifiedStorageAdapter } from '../src/db/db';
import { MAX_VEL_FILE_BYTES, VEL_CHUNK_SIZE_BYTES, VelLocalStore } from '../src/db/velLocalStore';
import { bindCommercialAccountToDevice, setupNewDeviceIdentity } from '../src/services/deviceIdentityService';
import { VelRelayClient } from '../src/services/relayClient';
import { VelTransferManager } from '../src/services/transferManager';
import { VelRelayServer } from '../server-vel/relay-server';
import { handleRegisterDevice } from '../functions/api/register-device';
import { handleDeviceSession } from '../functions/api/device-session';
import {
  ConsumedSubscriptionPassRecord,
  DeviceTransactionContext,
  DeviceTransactionStore
} from '../cloudflare/shared/deviceAuthService';
import type { CloudflareEnv, SuscriptorAdminRecord } from '../cloudflare/shared/types';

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

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
  label = 'condición'
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout (${timeoutMs}ms) esperando: ${label}`);
}

function makePatternBytes(size: number, seed = 42): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed >>> 0;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = (x >>> 24) & 0xff;
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function createMemoryUnifiedStorage(): VelUnifiedStorageAdapter & {
  items: Map<string, VelVaultItemRecord>;
  incomingChunks: Map<string, VelIncomingChunkRecord>;
  legacyPersonalData: Map<string, string>;
} {
  let identity: LocalDeviceIdentityRecord | null = null;
  const config = new Map<string, any>();
  const auths = new Map<string, AuthorizationRecord>();
  const linksMap = new Map<string, DeviceLinkRecord>();
  const items = new Map<string, VelVaultItemRecord>();
  const incomingChunks = new Map<string, VelIncomingChunkRecord>();
  const legacyPersonalData = new Map<string, string>([
    ['records', 'dato heredado'],
    ['vault_files', 'archivo heredado'],
    ['vault_chunks', 'fragmentos heredados'],
    ['shared_inbox', 'bandeja heredada']
  ]);

  return {
    items,
    incomingChunks,
    legacyPersonalData,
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
      incomingChunks.set(record.chunkKey, {
        ...record,
        data: record.data.slice(0)
      });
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
    async clearIncomingChunks() {
      incomingChunks.clear();
    },
    async clearLegacyPersonalStores() {
      legacyPersonalData.clear();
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
          const found = subscribers.get(uid);
          return found ? { ...found } : null;
        }
      };
      return fn(ctx);
    },
    async getSubscriber(uid) {
      const found = subscribers.get(uid);
      return found ? { ...found } : null;
    },
    async updateSubscriberStatus(uid, patch) {
      const found = subscribers.get(uid);
      if (found) subscribers.set(uid, { ...found, ...patch });
    }
  };

  return { store, devices, links, authorizations, subscribers, consumedPasses };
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
      return { authenticated: false as const, reason: 'invalid_token' as const, message: 'Token inválido.' };
    }
    return {
      authenticated: true as const,
      uid: raw.replace('valid-token-', '').trim(),
      email: '',
      claims: { firebase: { sign_in_provider: 'anonymous' } }
    };
  };
}

function makeFetchAdapter(dbMemory: ReturnType<typeof createInMemoryFirestoreDeviceStore>) {
  const verifyToken = makeVerifyTokenFn();
  const env: CloudflareEnv = { VEL_ACTIVATION_SECRET: 'vel_stage2_test_secret_01' };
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
    throw new Error(`Endpoint inesperado: ${target}`);
  }) as typeof fetch;
}

async function runTests() {
  console.log('==================================================================');
  console.log('VEL 0.1 — PRUEBAS DE TRANSFERENCIA DIRECTA MÓVIL -> CORE');
  console.log('==================================================================\n');

  const testDir = path.join(process.cwd(), 'server-vel', 'test-data-stage2');
  if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });

  const dbMemory = createInMemoryFirestoreDeviceStore();
  const fetchAdapter = makeFetchAdapter(dbMemory);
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
  const coreLocalStore = new VelLocalStore(coreStorage);
  const movLocalStore = new VelLocalStore(movStorage);

  // Simular datos que una versión anterior dejó persistidos en MÓVIL.
  const legacyMobileNote = await movLocalStore.saveNote(
    'TERMINAL',
    'Nota heredada',
    'Este contenido debe retirarse de IndexedDB al actualizar VEL.'
  );
  const legacyMobileFile = await movLocalStore.saveLocalFile('TERMINAL', {
    name: 'archivo-heredado.txt',
    type: 'text/plain',
    size: 18,
    blob: new Blob(['contenido heredado'], { type: 'text/plain' })
  });
  const legacyIncomingCoreCopy = await movLocalStore.saveNote(
    'CORE',
    'Copia entrante heredada',
    'Contenido recibido por una versión anterior en MÓVIL',
    { syncStatus: 'synced' }
  );
  await movStorage.putIncomingChunk({
    chunkKey: 'fragmento-huerfano:0',
    itemId: 'fragmento-huerfano',
    chunkIndex: 0,
    data: toExactArrayBuffer(new Uint8Array([1, 2, 3, 4])),
    updatedAt: Date.now()
  });

  const coreUid = 'uid-stage2-core';
  const movUid = 'uid-stage2-mov';
  const subUid = 'sub-stage2-1';
  dbMemory.subscribers.set(subUid, {
    uid: subUid,
    email: `${subUid}@vel.test`,
    estado: 'activo',
    plan: 'Suscripción mensual VEL',
    modalidadComercial: 'manual_30d',
    fechaAlta: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    venceEl: new Date(Date.now() + 25 * 86_400_000).toISOString()
  });

  await setupNewDeviceIdentity('CORE', undefined, {
    storage: coreStorage,
    ensureAnonymousAuth: async () => ({ success: true, uid: coreUid, idToken: `valid-token-${coreUid}` }),
    fetchFn: fetchAdapter
  });
  await setupNewDeviceIdentity('TERMINAL', undefined, {
    storage: movStorage,
    ensureAnonymousAuth: async () => ({ success: true, uid: movUid, idToken: `valid-token-${movUid}` }),
    fetchFn: fetchAdapter
  });
  await bindCommercialAccountToDevice(`commercial-token-${subUid}`, {
    storage: coreStorage,
    getFreshToken: async () => `valid-token-${coreUid}`,
    fetchFn: fetchAdapter
  });
  await bindCommercialAccountToDevice(`commercial-token-${subUid}`, {
    storage: movStorage,
    getFreshToken: async () => `valid-token-${movUid}`,
    fetchFn: fetchAdapter
  });

  const coreClient = new VelRelayClient({
    storage: coreStorage,
    getFirebaseIdToken: async () => `valid-token-${coreUid}`,
    fetchFn: fetchAdapter,
    WebSocketImpl: WebSocket
  });
  const movClient = new VelRelayClient({
    storage: movStorage,
    getFirebaseIdToken: async () => `valid-token-${movUid}`,
    fetchFn: fetchAdapter,
    WebSocketImpl: WebSocket
  });

  const coreManager = new VelTransferManager({
    relayClient: coreClient,
    role: 'CORE',
    store: coreLocalStore
  });
  // La app puede crear el gestor antes de recuperar el rol persistido.
  // Simulamos el arranque inicial como CORE y luego la detección de MÓVIL.
  const movManager = new VelTransferManager({
    relayClient: movClient,
    role: 'CORE',
    store: movLocalStore
  });
  let legacyCleanupNotified = false;
  let reversePayloadRejected = false;
  movManager.onTransferError((event) => {
    if (event.title === 'Envío anterior') legacyCleanupNotified = true;
    if (event.title === 'Contenido entrante rechazado') reversePayloadRejected = true;
  });

  try {
    await waitFor(
      () => movManager.getSnapshot().items.some((item) => item.id === legacyMobileNote.id),
      3000,
      'Carga inicial previa a resolver el rol persistido'
    );
    movManager.setRole('TERMINAL');
    await waitFor(
      async () =>
        (await movLocalStore.getItem(legacyMobileNote.id)) === null &&
        (await movLocalStore.getItem(legacyMobileFile.id)) === null &&
        (await movLocalStore.getItem(legacyIncomingCoreCopy.id)) === null &&
        movStorage.incomingChunks.size === 0 &&
        movStorage.legacyPersonalData.size === 0 &&
        legacyCleanupNotified &&
        movManager.getSnapshot().items.length === 0,
      3000,
      'Migración elimina de IndexedDB los contenidos heredados de MÓVIL'
    );
    assert(
      legacyCleanupNotified &&
        movManager.getSnapshot().items.length === 0 &&
        movStorage.items.size === 0 &&
        movStorage.incomingChunks.size === 0 &&
        movStorage.legacyPersonalData.size === 0,
      'La migración elimina notas, archivos, copias entrantes, fragmentos y almacenes heredados de MÓVIL'
    );

    // Si el mismo teléfono pasa de MÓVIL a CORE y vuelve a MÓVIL,
    // debe ejecutar de nuevo la limpieza de cualquier dato creado como CORE.
    movManager.setRole('CORE');
    const coreOnlyRecord = await movLocalStore.saveNote(
      'CORE',
      'Dato local de CORE',
      'Este contenido no debe permanecer al volver a configurar el teléfono como MÓVIL.'
    );
    await movManager.refresh();
    assert(
      movManager.getSnapshot().items.some((item) => item.id === coreOnlyRecord.id),
      'Al cambiar a CORE se puede conservar el contenido local de CORE'
    );
    movManager.setRole('TERMINAL');
    await waitFor(
      async () =>
        (await movLocalStore.getItem(coreOnlyRecord.id)) === null &&
        movManager.getSnapshot().items.length === 0,
      3000,
      'Al volver a MÓVIL se eliminan los datos locales creados durante el rol CORE'
    );
    assert(
      (await movLocalStore.getItem(coreOnlyRecord.id)) === null,
      'Cada cambio de CORE a MÓVIL vuelve a ejecutar la limpieza de privacidad'
    );

    console.log('--- 1. Conexión y emparejamiento en 1 paso (código numérico) ---');
    coreClient.connect(wssUrl);
    movClient.connect(wssUrl);
    await waitFor(
      () => coreClient.getState() === 'AUTHENTICATED' && movClient.getState() === 'AUTHENTICATED',
      4000,
      'Autenticación ambos clientes'
    );

    const session = coreClient.startCorePairingOffer();
    assert(Boolean(session && /^\d{6}$/.test(session.code)), `CORE genera código 6 dígitos (${session?.code})`);
    const claimed = movClient.claimPairingCode(session!.code);
    assert(claimed, 'MÓVIL envía código numérico de 6 dígitos');

    await waitFor(
      () =>
        coreClient.getState() === 'LINKED' &&
        movClient.getState() === 'LINKED' &&
        movClient.getSnapshot().peerOnline,
      3000,
      'Emparejamiento directo completado'
    );
    assert(true, 'Ambos teléfonos pasan a LINKED y se ven en línea');

    console.log('\n--- 2. MÓVIL rechaza cualquier contenido entrante desde Relay ---');
    const reverseNoteRoute = await coreClient.sendRelayPayload({
      kind: 'note',
      itemId: 'CORE-TO-MOVIL-NOTE',
      title: 'No debe llegar a MÓVIL',
      textContent: 'Contenido privado de prueba',
      createdAt: Date.now()
    });
    const reverseFileStartRoute = await coreClient.sendRelayPayload({
      kind: 'file_start',
      itemId: 'CORE-TO-MOVIL-FILE',
      fileKind: 'file',
      title: 'no-debe-guardarse.txt',
      mimeType: 'text/plain',
      sizeBytes: 4,
      totalChunks: 1,
      sha256Hex: 'a'.repeat(64),
      createdAt: Date.now()
    });
    const reverseFileChunkRoute = await coreClient.sendRelayPayload({
      kind: 'file_chunk',
      itemId: 'CORE-TO-MOVIL-FILE',
      chunkIndex: 0,
      totalChunks: 1,
      dataBase64: Buffer.from('test').toString('base64')
    });
    await waitFor(
      () => reversePayloadRejected,
      3000,
      'MÓVIL rechaza contenido entrante'
    );
    assert(
      reverseNoteRoute.routed &&
        reverseFileStartRoute.routed &&
        reverseFileChunkRoute.routed &&
        movStorage.items.size === 0 &&
        movStorage.incomingChunks.size === 0 &&
        movManager.getSnapshot().items.length === 0,
      'Aunque el Relay enrute una nota y fragmentos hacia MÓVIL, no se guardan en IndexedDB ni RAM como contenido recibido'
    );

    console.log('\n--- 2B. Rechazo de metadatos y fragmentos de archivo inválidos ---');
    const maliciousSenderId = (await movStorage.getIdentity())!.deviceId;
    const oversizedItemId = 'CORE-REJECT-OVERSIZED';
    await (coreManager as any).processCoreIncomingPayload(maliciousSenderId, {
      kind: 'file_start',
      itemId: oversizedItemId,
      fileKind: 'file',
      title: 'archivo-excesivo.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: MAX_VEL_FILE_BYTES + 1,
      totalChunks: Math.ceil((MAX_VEL_FILE_BYTES + 1) / VEL_CHUNK_SIZE_BYTES),
      sha256Hex: 'a'.repeat(64),
      createdAt: Date.now()
    });
    assert(
      coreManager.getSnapshot().incomingProgress.every((item) => item.itemId !== oversizedItemId) &&
        coreStorage.incomingChunks.size === 0,
      'CORE rechaza el inicio de archivos que superan el límite permitido sin reservar fragmentos'
    );

    const malformedItemId = 'CORE-REJECT-BAD-CHUNK';
    await (coreManager as any).processCoreIncomingPayload(maliciousSenderId, {
      kind: 'file_start',
      itemId: malformedItemId,
      fileKind: 'file',
      title: 'fragmento-inválido.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 5,
      totalChunks: 1,
      sha256Hex: 'b'.repeat(64),
      createdAt: Date.now()
    });
    await (coreManager as any).processCoreIncomingPayload(maliciousSenderId, {
      kind: 'file_chunk',
      itemId: malformedItemId,
      chunkIndex: 0,
      totalChunks: 1,
      dataBase64: Buffer.from('four').toString('base64')
    });
    await (coreManager as any).processCoreIncomingPayload(maliciousSenderId, {
      kind: 'file_end',
      itemId: malformedItemId,
      totalChunks: 1,
      sizeBytes: 5,
      sha256Hex: 'b'.repeat(64)
    });
    assert(
      (await coreLocalStore.getItem(malformedItemId)) === null &&
        coreStorage.incomingChunks.size === 0,
      'CORE rechaza fragmentos cuyo tamaño no coincide y no guarda un archivo incompleto'
    );

    console.log('\n--- 3. Envío de nota: custodia final exclusiva en CORE ---');
    await movManager.addNote('Clave WiFi casa', 'Red: CasaVel_5G / Clave: 99887766');

    await waitFor(
      () => coreManager.getSnapshot().items.some((i) => i.title === 'Clave WiFi casa'),
      4000,
      'Nota confirmada y guardada en CORE'
    );

    const coreNoteSummary = coreManager.getSnapshot().items.find((i) => i.title === 'Clave WiFi casa')!;
    const coreNoteRecord = await coreLocalStore.getItem(coreNoteSummary.id);
    assert(
      coreNoteRecord?.textContent === 'Red: CasaVel_5G / Clave: 99887766' &&
        (await movLocalStore.getItem(coreNoteSummary.id)) === null,
      'CORE conserva la nota y MÓVIL elimina su copia temporal tras la confirmación'
    );

    console.log('\n--- 4. Envío de archivo multi-fragmento (>300 KB) ---');
    const binaryPayload = makePatternBytes(VEL_CHUNK_SIZE_BYTES * 2 + 45_123, 123);
    await movManager.addFiles([
      {
        name: 'foto-vacaciones.jpg',
        type: 'image/jpeg',
        size: binaryPayload.byteLength,
        blob: new Blob([toExactArrayBuffer(binaryPayload)], { type: 'image/jpeg' })
      }
    ]);

    await waitFor(
      () => coreManager.getSnapshot().items.some((i) => i.title === 'foto-vacaciones.jpg'),
      6000,
      'Archivo multi-fragmento confirmado y copiado en CORE'
    );

    const corePhotoSummary = coreManager.getSnapshot().items.find((i) => i.title === 'foto-vacaciones.jpg')!;
    const corePhotoRecord = await coreLocalStore.getItem(corePhotoSummary.id);
    const corePhotoBytes = new Uint8Array(await corePhotoRecord!.blob!.arrayBuffer());
    assert(
      bytesEqual(corePhotoBytes, binaryPayload) &&
        (await movLocalStore.getItem(corePhotoSummary.id)) === null,
      'CORE reconstruye el archivo bit a bit y MÓVIL elimina su copia temporal tras el ACK'
    );

    console.log('\n--- 5. Sin conexión: no guardar contenido ni crear cola persistente ---');
    coreClient.disconnect();
    await waitFor(() => !movClient.getSnapshot().peerOnline, 3000, 'MÓVIL detecta CORE offline');

    let offlineNoteRejected = false;
    try {
      await movManager.addNote('Nota offline', 'Escrita sin conexión con CORE');
    } catch {
      offlineNoteRejected = true;
    }
    const offlineBytes = makePatternBytes(70_000, 321);
    const offlineFileResult = await movManager.addFiles([
      {
        name: 'documento.pdf',
        type: 'application/pdf',
        size: offlineBytes.byteLength,
        blob: new Blob([toExactArrayBuffer(offlineBytes)], { type: 'application/pdf' })
      }
    ]);
    assert(
      offlineNoteRejected && offlineFileResult.saved === 0 && offlineFileResult.errors.length === 1 &&
        movManager.getSnapshot().items.length === 0,
      'Sin CORE en línea, MÓVIL rechaza notas y archivos sin conservar contenido'
    );

    coreClient.connect(wssUrl);
    await waitFor(
      () => movClient.getState() === 'LINKED' && movClient.getSnapshot().peerOnline,
      5000,
      'Reconexión de CORE y enlace LINKED restablecido'
    );
    await new Promise((r) => setTimeout(r, 200));
    assert(
      !coreManager.getSnapshot().items.some((i) => i.title === 'Nota offline') &&
        !coreManager.getSnapshot().items.some((i) => i.title === 'documento.pdf') &&
        movManager.getSnapshot().items.length === 0,
      'Al reconectar no existe una cola pendiente ni se envían datos automáticamente'
    );

    await movManager.addNote('Nota tras reconexión', 'Enviada solo cuando CORE está en línea');
    await waitFor(
      () => coreManager.getSnapshot().items.some((i) => i.title === 'Nota tras reconexión'),
      4000,
      'El usuario vuelve a capturar la nota con CORE conectado'
    );
    assert(
      movManager.getSnapshot().items.length === 0,
      'La nueva nota queda en CORE y no permanece almacenada en MÓVIL'
    );

    // Verificar cero datos de archivos/notas en Firestore o disco del Relay
    const cloudDump = JSON.stringify({
      devices: Array.from(dbMemory.devices.values()),
      links: Array.from(dbMemory.links.values()),
      authorizations: Array.from(dbMemory.authorizations.values())
    });
    assert(
      !cloudDump.includes('CasaVel_5G') &&
        !cloudDump.includes('Escrita sin conexión') &&
        !cloudDump.includes('foto-vacaciones.jpg') &&
        !fs.existsSync(testDir),
      'Ni Firestore ni el servidor Relay almacenaron jamás notas ni archivos personales'
    );
  } finally {
    coreManager.dispose();
    movManager.dispose();
    coreClient.disconnect();
    movClient.disconnect();
    await server.stop();
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
  }

  console.log('\n==================================================================');
  console.log(`RESUMEN STAGE 2 (TRANSFERENCIA DIRECTA): ${passed} PASS / ${failed} FAIL`);
  console.log('==================================================================');
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('\n[ERROR FATAL STAGE 2]:', err);
  process.exit(1);
});
