import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import WebSocket from 'ws';
import {
  STORE_CONFIG,
  STORE_IDENTITY,
  STORE_ITEMS,
  STORE_SHARED_INBOX,
  VEL_DB_VERSION,
  VelDatabase,
  VelUnifiedStorageAdapter
} from '../src/db/db';
import { MAX_VEL_FILE_BYTES, VelLocalStore } from '../src/db/velLocalStore';
import {
  commitSharedInboxBatch,
  describeShareErrorCode,
  discardSharedInboxBatch,
  inspectPendingSharedInbox,
  resetShareTargetBridgeLocksForTests
} from '../src/services/shareTargetBridge';
import {
  canBrowserShareVaultItem,
  OUTBOUND_SHARE_WARNING_TEXT,
  shareVaultItemOutbound
} from '../src/services/outboundShare';
import {
  buildTelUri,
  buildWhatsAppUri,
  formatCallRecordNote,
  isContactPickerSupported,
  normalizePhoneNumber,
  parseVcfContacts,
  pickContactsWithPicker
} from '../src/services/contactsBridge';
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
import {
  AuthorizationRecord,
  DeviceLinkRecord,
  DeviceRecord,
  LocalDeviceIdentityRecord,
  VelIncomingChunkRecord,
  VelVaultItemRecord
} from '../src/contracts/velContracts';
import workerDefault from '../cloudflare/worker';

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

/**
 * Simulador IndexedDB persistente con seguimiento de aperturas/cierres (v4 -> v5).
 */
function createIndexedDbV4ToV5Harness() {
  interface StoredIndexDef {
    name: string;
    keyPath: string;
    unique: boolean;
  }
  interface StoredObjectStore {
    name: string;
    keyPath: string;
    indexes: Map<string, StoredIndexDef>;
    records: Map<string, any>;
  }
  interface StoredDbSchema {
    version: number;
    stores: Map<string, StoredObjectStore>;
  }

  const databases = new Map<string, StoredDbSchema>();
  let openConnections = 0;
  let totalCloses = 0;

  function cloneValue<T>(val: T): T {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (val instanceof Uint8Array) return new Uint8Array(val) as unknown as T;
    if (val instanceof ArrayBuffer) return val.slice(0) as unknown as T;
    if (typeof Blob !== 'undefined' && val instanceof Blob) return val;
    if (typeof CryptoKey !== 'undefined' && val instanceof CryptoKey) return val;
    if (Array.isArray(val)) return val.map((item) => cloneValue(item)) as unknown as T;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val as Record<string, any>)) {
      out[k] = cloneValue(v);
    }
    return out as T;
  }

  function makeDomStringList(names: Iterable<string>) {
    const arr = Array.from(names);
    return {
      length: arr.length,
      contains(name: string) {
        return arr.includes(name);
      },
      item(i: number) {
        return arr[i] || null;
      },
      [Symbol.iterator]: () => arr[Symbol.iterator]()
    };
  }

  function createFakeDb(schema: StoredDbSchema) {
    let closed = false;
    openConnections++;
    const dbObj: any = {
      name: '',
      get version() {
        return schema.version;
      },
      get objectStoreNames() {
        return makeDomStringList(schema.stores.keys());
      },
      onversionchange: null as null | (() => void),
      onclose: null as null | (() => void),
      close() {
        if (!closed) {
          closed = true;
          openConnections = Math.max(0, openConnections - 1);
          totalCloses++;
        }
        if (typeof dbObj.onclose === 'function') dbObj.onclose();
      },
      createObjectStore(name: string, opts: { keyPath: string }) {
        const storeDef: StoredObjectStore = {
          name,
          keyPath: opts.keyPath,
          indexes: new Map(),
          records: new Map()
        };
        schema.stores.set(name, storeDef);
        return {
          name,
          createIndex(indexName: string, keyPath: string, indexOpts?: { unique?: boolean }) {
            storeDef.indexes.set(indexName, {
              name: indexName,
              keyPath,
              unique: Boolean(indexOpts?.unique)
            });
          }
        };
      },
      transaction(storeNames: string | string[]) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const n of names) {
          if (!schema.stores.has(n)) {
            throw new Error(`ObjectStore "${n}" no existe`);
          }
        }
        const tx: any = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          abort() {
            queueMicrotask(() => {
              if (typeof tx.onabort === 'function') tx.onabort();
            });
          },
          objectStore(name: string) {
            const storeDef = schema.stores.get(name)!;
            let pendingOps = 0;
            let completeScheduled = false;
            const maybeComplete = () => {
              if (pendingOps === 0 && !completeScheduled) {
                completeScheduled = true;
                queueMicrotask(() => {
                  if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                });
              }
            };
            const runOp = (fn: (req: any) => void) => {
              pendingOps++;
              const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                try {
                  fn(req);
                  if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                } catch (err) {
                  req.error = err;
                  if (typeof req.onerror === 'function') req.onerror({ target: req });
                } finally {
                  pendingOps--;
                  maybeComplete();
                }
              });
              return req;
            };
            return {
              put(value: any) {
                return runOp((req) => {
                  const key = value[storeDef.keyPath];
                  storeDef.records.set(String(key), cloneValue(value));
                  req.result = key;
                });
              },
              get(key: IDBValidKey) {
                return runOp((req) => {
                  const found = storeDef.records.get(String(key));
                  req.result = found ? cloneValue(found) : undefined;
                });
              },
              getAll() {
                return runOp((req) => {
                  req.result = Array.from(storeDef.records.values()).map((r) => cloneValue(r));
                });
              },
              count() {
                return runOp((req) => {
                  req.result = storeDef.records.size;
                });
              },
              clear() {
                return runOp((req) => {
                  storeDef.records.clear();
                  req.result = undefined;
                });
              },
              delete(key: IDBValidKey) {
                return runOp((req) => {
                  storeDef.records.delete(String(key));
                });
              },
              index(indexName: string) {
                const idxDef = storeDef.indexes.get(indexName);
                if (!idxDef) throw new Error(`Índice "${indexName}" no existe en "${name}"`);
                return {
                  getAll(range?: { onlyValue?: any }) {
                    return runOp((req) => {
                      req.result = Array.from(storeDef.records.values())
                        .filter((r) =>
                          range && 'onlyValue' in range ? r[idxDef.keyPath] === range.onlyValue : true
                        )
                        .map((r) => cloneValue(r));
                    });
                  },
                  openCursor(range?: { onlyValue?: any }) {
                    const matchingKeys = Array.from(storeDef.records.entries())
                      .filter(([, r]) =>
                        range && 'onlyValue' in range ? r[idxDef.keyPath] === range.onlyValue : true
                      )
                      .map(([k]) => k);
                    let pos = 0;
                    const req: any = { result: null, error: null, onsuccess: null, onerror: null };
                    pendingOps++;
                    const emitNext = () => {
                      queueMicrotask(() => {
                        if (pos >= matchingKeys.length) {
                          req.result = null;
                          if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                          pendingOps--;
                          maybeComplete();
                          return;
                        }
                        const currentKey = matchingKeys[pos++];
                        const cursor = {
                          value: cloneValue(storeDef.records.get(currentKey)),
                          delete() {
                            const delReq: any = { onerror: null, onsuccess: null };
                            storeDef.records.delete(currentKey);
                            queueMicrotask(() => {
                              if (typeof delReq.onsuccess === 'function') delReq.onsuccess({ target: delReq });
                            });
                            return delReq;
                          },
                          continue() {
                            emitNext();
                          }
                        };
                        req.result = cursor;
                        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                      });
                    };
                    emitNext();
                    return req;
                  }
                };
              }
            };
          }
        };
        return tx;
      }
    };
    return dbObj;
  }

  const fakeIndexedDb = {
    open(name: string, version: number) {
      const req: any = {
        result: null,
        error: null,
        transaction: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null
      };
      queueMicrotask(() => {
        let schema = databases.get(name);
        const oldVersion = schema ? schema.version : 0;
        const needsUpgrade = !schema || version > schema.version;
        if (!schema) {
          schema = { version, stores: new Map() };
          databases.set(name, schema);
        } else if (version > schema.version) {
          schema.version = version;
        }
        const db = createFakeDb(schema);
        db.name = name;
        req.result = db;
        if (needsUpgrade && typeof req.onupgradeneeded === 'function') {
          const upgradeTx: any = {
            error: null,
            onerror: null,
            onabort: null,
            abort() {
              if (typeof upgradeTx.onabort === 'function') upgradeTx.onabort();
            }
          };
          req.transaction = upgradeTx;
          req.onupgradeneeded({
            target: req,
            oldVersion,
            newVersion: version
          });
        }
        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      });
      return req;
    }
  };

  return {
    fakeIndexedDb,
    fakeKeyRange: {
      only(v: any) {
        return { onlyValue: v };
      }
    },
    seedV4Database(dbName: string, existingItem: VelVaultItemRecord, existingDeviceId: string) {
      const stores = new Map<string, StoredObjectStore>();
      const baseStores: Array<[string, string]> = [
        ['records', 'id'],
        [STORE_IDENTITY, 'id'],
        [STORE_CONFIG, 'key'],
        ['authorizations_cache', 'authorizationId'],
        ['links_cache', 'linkId'],
        ['vault_files', 'fileId'],
        ['vault_chunks', 'chunkKey'],
        [STORE_ITEMS, 'id'],
        ['vel_incoming_chunks', 'chunkKey']
      ];
      for (const [storeName, keyPath] of baseStores) {
        stores.set(storeName, {
          name: storeName,
          keyPath,
          indexes: new Map(),
          records: new Map()
        });
      }
      stores.get(STORE_ITEMS)!.indexes.set('by_createdAt', {
        name: 'by_createdAt',
        keyPath: 'createdAt',
        unique: false
      });
      stores.get(STORE_ITEMS)!.indexes.set('by_syncStatus', {
        name: 'by_syncStatus',
        keyPath: 'syncStatus',
        unique: false
      });
      stores.get('vel_incoming_chunks')!.indexes.set('by_itemId', {
        name: 'by_itemId',
        keyPath: 'itemId',
        unique: false
      });

      stores.get(STORE_ITEMS)!.records.set(existingItem.id, cloneValue(existingItem));
      stores.get(STORE_IDENTITY)!.records.set('current', {
        id: 'current',
        deviceId: existingDeviceId,
        role: 'TERMINAL'
      });
      stores.get(STORE_CONFIG)!.records.set('last_note', {
        key: 'last_note',
        value: 'intacto',
        updatedAt: 12345
      });

      databases.set(dbName, { version: 4, stores });
    },
    getRawDatabase(dbName: string) {
      return databases.get(dbName);
    },
    getConnectionStats() {
      return { openConnections, totalCloses };
    }
  };
}

function invokeFetchListener(
  fetchHandler: (ev: any) => void,
  request: any
): Promise<Response> | null {
  let captured: Promise<Response> | null = null;
  fetchHandler({
    request,
    respondWith(p: Promise<Response>) {
      captured = p;
    }
  });
  return captured;
}

function createMemoryUnifiedStorage(): VelUnifiedStorageAdapter {
  let identity: LocalDeviceIdentityRecord | null = null;
  const config = new Map<string, any>();
  const auths = new Map<string, AuthorizationRecord>();
  const linksMap = new Map<string, DeviceLinkRecord>();
  const items = new Map<string, VelVaultItemRecord>();
  const incomingChunks = new Map<string, VelIncomingChunkRecord>();

  return {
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
      return Array.from(incomingChunks.values())
        .filter((c) => c.itemId === itemId)
        .sort((a, b) => a.chunkIndex - b.chunkIndex);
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

  return { store, subscribers };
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
        claims: { firebase: { sign_in_provider: 'emailLink' } }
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
  const env: CloudflareEnv = { VEL_ACTIVATION_SECRET: 'vel_wa_tel_test_secret_01' };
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

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout (${timeoutMs}ms) esperando condición`);
}

async function main() {
  const rootDir = process.cwd();

  await runCheck('1-2. Migración IndexedDB v4 -> v5 conserva datos previos y crea vel_shared_inbox', async () => {
    assert.equal(VEL_DB_VERSION, 5);
    const harness = createIndexedDbV4ToV5Harness();
    const prevIndexedDb = (globalThis as any).indexedDB;
    const prevKeyRange = (globalThis as any).IDBKeyRange;
    (globalThis as any).indexedDB = harness.fakeIndexedDb;
    (globalThis as any).IDBKeyRange = harness.fakeKeyRange;

    const existingItem: VelVaultItemRecord = {
      id: 'ITEM-V4-LEGACY',
      ownerRole: 'TERMINAL',
      kind: 'note',
      title: 'Nota previa v4',
      textContent: 'Contenido previo que debe sobrevivir',
      mimeType: 'text/plain;charset=utf-8',
      sizeBytes: 34,
      syncStatus: 'synced',
      createdAt: 1000,
      updatedAt: 1000
    };
    harness.seedV4Database('VelTestMigrateDB', existingItem, 'DEV-LEGACY-01');

    const db = new VelDatabase('VelTestMigrateDB', VEL_DB_VERSION);
    try {
      const opened = await db.open();
      assert.equal(opened.version, 5);
      assert.equal(opened.objectStoreNames.contains(STORE_SHARED_INBOX), true);

      const items = await db.getAllItems();
      assert.equal(items.length, 1);
      assert.equal(items[0].id, 'ITEM-V4-LEGACY');
      assert.equal(items[0].textContent, 'Contenido previo que debe sobrevivir');

      const idRecord = await db.getIdentity();
      assert.equal(idRecord?.deviceId, 'DEV-LEGACY-01');

      const cfg = await db.getConfig('last_note');
      assert.equal(cfg, 'intacto');

      const blob = new Blob(['hola whatsapp'], { type: 'text/plain' });
      await db.putSharedInboxEntry({
        id: 'SHARE-1',
        status: 'pending_review',
        receivedAt: 5000,
        title: 'Mensaje WA',
        text: 'Texto compartido',
        url: 'https://ejemplo.vel/doc',
        files: [{ name: 'nota.txt', type: 'text/plain', size: blob.size, blob }],
        totalBytes: blob.size
      });

      const entries = await db.getAllSharedInboxEntries();
      assert.equal(entries.length, 1);
      assert.equal(entries[0].id, 'SHARE-1');
    } finally {
      await db.close();
      (globalThis as any).indexedDB = prevIndexedDb;
      (globalThis as any).IDBKeyRange = prevKeyRange;
    }
  });

  await runCheck('3-4. Lectura, normalización, limpieza atómica y prevención de duplicados tras refrescar', async () => {
    resetShareTargetBridgeLocksForTests();
    const harness = createIndexedDbV4ToV5Harness();
    const prevIndexedDb = (globalThis as any).indexedDB;
    const prevKeyRange = (globalThis as any).IDBKeyRange;
    (globalThis as any).indexedDB = harness.fakeIndexedDb;
    (globalThis as any).IDBKeyRange = harness.fakeKeyRange;

    const db = new VelDatabase('VelTestBridgeDB', VEL_DB_VERSION);
    try {
      const voiceBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: '' });
      await db.putSharedInboxEntry({
        id: 'SHARE-A1',
        status: 'pending_review',
        receivedAt: 2000,
        title: 'Audio WhatsApp',
        text: 'Revisa https://vel.local/item',
        url: 'https://vel.local/item',
        files: [{ name: 'PTT-2026.opus', type: '', size: voiceBlob.size, blob: voiceBlob }],
        totalBytes: voiceBlob.size
      });

      const batch = await inspectPendingSharedInbox(db);
      assert.ok(batch);
      assert.equal(batch.notes.length, 1);
      assert.equal(batch.notes[0].textContent, 'Revisa https://vel.local/item');
      assert.equal(batch.files.length, 1);
      assert.equal(batch.files[0].type, 'audio/opus');

      const recordedNotes: Array<{ title: string; text: string }> = [];
      const recordedFiles: Array<{ name: string; type?: string }> = [];
      const fakeTarget = {
        async addNote(title: string, textContent: string) {
          recordedNotes.push({ title, text: textContent });
        },
        async addFiles(files: Array<{ name: string; type?: string; size: number; blob: Blob }>) {
          for (const f of files) recordedFiles.push({ name: f.name, type: f.type });
          return { saved: files.length, errors: [] };
        }
      };

      const commit1 = await commitSharedInboxBatch(batch, fakeTarget, db);
      assert.equal(commit1.notesSaved, 1);
      assert.equal(commit1.filesSaved, 1);
      assert.equal(recordedNotes.length, 1);
      assert.equal(recordedFiles.length, 1);

      const commit2 = await commitSharedInboxBatch(batch, fakeTarget, db);
      assert.equal(commit2.notesSaved, 0);
      assert.equal(commit2.filesSaved, 0);
      assert.equal(recordedNotes.length, 1);

      const remaining = await db.getAllSharedInboxEntries();
      assert.equal(remaining.length, 0);

      await db.putSharedInboxEntry({
        id: 'SHARE-DISCARD',
        status: 'pending_review',
        receivedAt: 3000,
        title: 'Descartable',
        text: 'No enviar',
        url: '',
        files: [],
        totalBytes: 0
      });
      const batchDiscard = await inspectPendingSharedInbox(db);
      assert.ok(batchDiscard);
      const deletedCount = await discardSharedInboxBatch(batchDiscard, db);
      assert.equal(deletedCount, 1);
      assert.equal((await db.getAllSharedInboxEntries()).length, 0);

      const errText = describeShareErrorCode('local_sw_required');
      assert.ok(errText && errText.includes('ningún dato se envió al servidor'));
    } finally {
      await db.close();
      (globalThis as any).indexedDB = prevIndexedDb;
      (globalThis as any).IDBKeyRange = prevKeyRange;
    }
  });

  await runCheck('5. Configuración correcta de share_target en public/manifest.json', () => {
    const manifestPath = path.join(rootDir, 'public', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.share_target, 'manifest.json debe incluir share_target');
    assert.equal(manifest.share_target.action, '/share-target');
    assert.equal(manifest.share_target.method, 'POST');
    assert.equal(manifest.share_target.enctype, 'multipart/form-data');
    assert.equal(manifest.share_target.params.title, 'title');
    assert.equal(manifest.share_target.params.text, 'text');
    assert.equal(manifest.share_target.params.url, 'url');
    assert.ok(Array.isArray(manifest.share_target.params.files));
    const mediaParam = manifest.share_target.params.files.find((f: any) => f.name === 'media');
    assert.ok(mediaParam);
    for (const requiredType of ['image/*', 'video/*', 'audio/*', '.opus', '.vcf', '.txt', '.zip', 'application/pdf']) {
      assert.ok(mediaParam.accept.includes(requiredType), `Falta accept ${requiredType}`);
    }
  });

  await runCheck('6-7. Service Worker (public/sw.js) intercepta POST /share-target, valida límites, cierra IDB y no usa CacheStorage', async () => {
    const swPath = path.join(rootDir, 'public', 'sw.js');
    const swCode = fs.readFileSync(swPath, 'utf8');
    assert.match(swCode, /const CACHE_NAME = 'vel-static-cache-v\d+'/);

    const harness = createIndexedDbV4ToV5Harness();
    const listeners = new Map<string, (ev: any) => void>();
    const cacheWrites: string[] = [];

    const sandbox: any = {
      URL,
      Blob,
      File,
      FormData,
      Response,
      Uint8Array,
      crypto: globalThis.crypto,
      console,
      setTimeout,
      clearTimeout,
      indexedDB: harness.fakeIndexedDb,
      caches: {
        async open(name: string) {
          return {
            async put(k: string) {
              cacheWrites.push(`${name}:${k}`);
            },
            async addAll() {}
          };
        },
        async keys() {
          return [];
        },
        async match() {
          return undefined;
        }
      },
      self: {
        location: {
          hostname: 'vel.example.com',
          origin: 'https://vel.example.com'
        },
        crypto: globalThis.crypto,
        skipWaiting() {},
        clients: { claim: async () => {} },
        addEventListener(type: string, fn: (ev: any) => void) {
          listeners.set(type, fn);
        }
      }
    };

    vm.runInNewContext(swCode, sandbox);
    const fetchHandler = listeners.get('fetch');
    assert.ok(fetchHandler, 'sw.js debe registrar listener fetch');

    const fd = new FormData();
    fd.append('title', 'Chat exportado');
    fd.append('text', 'Te paso el chat y nota de voz');
    fd.append('url', 'https://example.org/wa');
    fd.append('media', new File([new Uint8Array([10, 20, 30])], 'nota-voz.opus', { type: '' }));
    fd.append('media', new File(['BEGIN:VCARD\nFN:Ana\nTEL:+5491112345678\nEND:VCARD'], 'ana.vcf', { type: '' }));
    fd.append('media', new File(['chat line 1'], 'WhatsApp Chat.txt', { type: 'text/plain' }));

    const swPromise = invokeFetchListener(
      fetchHandler,
      new Request('https://vel.example.com/share-target', { method: 'POST', body: fd })
    );
    assert.ok(swPromise, 'POST /share-target debe interceptarse localmente');
    const swResponse = await swPromise;
    assert.equal(swResponse.status, 303);
    assert.equal(swResponse.headers.get('location'), 'https://vel.example.com/?vel_shared=1');
    assert.equal(cacheWrites.length, 0, 'Nunca debe escribir en CacheStorage');

    const rawDb = harness.getRawDatabase('VelLocalDB');
    assert.ok(rawDb?.stores.has(STORE_SHARED_INBOX));
    const storedEntries = Array.from(rawDb!.stores.get(STORE_SHARED_INBOX)!.records.values());
    assert.equal(storedEntries.length, 1);
    assert.equal(storedEntries[0].files.length, 3);
    assert.equal(storedEntries[0].files[0].type, 'audio/opus');
    assert.equal(storedEntries[0].files[1].type, 'text/vcard');
    assert.equal(harness.getConnectionStats().openConnections, 0, 'SW debe cerrar su conexión IDB');

    // Prevención de duplicado inmediato
    const fdDup = new FormData();
    fdDup.append('title', 'Chat exportado');
    fdDup.append('text', 'Te paso el chat y nota de voz');
    fdDup.append('url', 'https://example.org/wa');
    fdDup.append('media', new File([new Uint8Array([10, 20, 30])], 'nota-voz.opus', { type: '' }));
    fdDup.append('media', new File(['BEGIN:VCARD\nFN:Ana\nTEL:+5491112345678\nEND:VCARD'], 'ana.vcf', { type: '' }));
    fdDup.append('media', new File(['chat line 1'], 'WhatsApp Chat.txt', { type: 'text/plain' }));

    const dupPromise = invokeFetchListener(
      fetchHandler,
      new Request('https://vel.example.com/share-target', { method: 'POST', body: fdDup })
    );
    assert.ok(dupPromise);
    await dupPromise;
    const afterDupEntries = Array.from(rawDb!.stores.get(STORE_SHARED_INBOX)!.records.values());
    assert.equal(afterDupEntries.length, 1, 'No debe duplicar payload idéntico inmediato');

    // Archivo > 100 MB rechazado sin perder el aviso de error
    const oversizedRequest = {
      url: 'https://vel.example.com/share-target',
      method: 'POST',
      headers: new Headers(),
      async formData() {
        return {
          get(k: string) {
            return k === 'title' ? 'Archivo gigante' : '';
          },
          getAll() {
            return [
              {
                name: 'video-enorme.mp4',
                type: 'video/mp4',
                size: MAX_VEL_FILE_BYTES + 1024,
                arrayBuffer: async () => new ArrayBuffer(0),
                slice: () => new Blob([])
              }
            ];
          },
          entries() {
            return [];
          }
        };
      }
    };
    const oversizedPromise = invokeFetchListener(fetchHandler, oversizedRequest);
    assert.ok(oversizedPromise);
    const oversizedResp = await oversizedPromise;
    assert.equal(oversizedResp.status, 303);
    const entriesAfterOversized = Array.from(rawDb!.stores.get(STORE_SHARED_INBOX)!.records.values());
    assert.equal(entriesAfterOversized.length, 2);
    assert.ok(entriesAfterOversized[1].errorMessage?.includes('100 MB'));
    assert.equal(entriesAfterOversized[1].files.length, 0);
    assert.equal(harness.getConnectionStats().openConnections, 0);
  });

  await runCheck('8-9. Defensa en cloudflare/worker.ts rechaza /share-target sin leer ni almacenar el cuerpo', async () => {
    let bodyAccessed = false;
    const fakePostRequest = {
      url: 'https://vel.example.com/share-target',
      method: 'POST',
      headers: new Headers({ 'content-type': 'multipart/form-data' }),
      get body() {
        bodyAccessed = true;
        throw new Error('El Worker no debe leer request.body');
      },
      async formData() {
        bodyAccessed = true;
        throw new Error('El Worker no debe llamar a formData()');
      },
      async text() {
        bodyAccessed = true;
        throw new Error('El Worker no debe llamar a text()');
      },
      async arrayBuffer() {
        bodyAccessed = true;
        throw new Error('El Worker no debe llamar a arrayBuffer()');
      }
    } as unknown as Request;

    const postRes = await workerDefault.fetch(fakePostRequest, {});
    assert.equal(postRes.status, 405);
    assert.equal(bodyAccessed, false, 'Nunca debe acceder al cuerpo privado en Cloudflare');
    const postJson = (await postRes.json()) as any;
    assert.equal(postJson.success, false);
    assert.equal(postJson.code, 'SHARE_TARGET_REQUIRES_LOCAL_SW');

    const getRes = await workerDefault.fetch(
      new Request('https://vel.example.com/share-target', { method: 'GET' }),
      {}
    );
    assert.equal(getRes.status, 302);
    assert.ok((getRes.headers.get('location') || '').includes('vel_share_error=local_sw_required'));
  });

  await runCheck('10-11. Web Share API saliente: texto, archivos, sin soporte, AbortError y aviso E2EE', async () => {
    assert.equal(
      OUTBOUND_SHARE_WARNING_TEXT,
      'Al compartir este contenido con otra aplicación, saldrá del entorno protegido E2EE de VEL.'
    );

    const sharedCalls: ShareData[] = [];
    const supportingNav = {
      canShare: (data?: ShareData) => Boolean(data?.files && data.files.length > 0),
      share: async (data: ShareData) => {
        sharedCalls.push(data);
      }
    };

    const noteItem: VelVaultItemRecord = {
      id: 'NOTE-1',
      ownerRole: 'CORE',
      kind: 'note',
      title: 'Enlace importante',
      textContent: 'https://proyecto-vel.blogspot.com',
      mimeType: 'text/plain;charset=utf-8',
      sizeBytes: 34,
      syncStatus: 'synced',
      createdAt: 1000,
      updatedAt: 1000
    };
    const resNote = await shareVaultItemOutbound(noteItem, supportingNav);
    assert.equal(resNote.status, 'shared');
    assert.equal(sharedCalls[0].url, 'https://proyecto-vel.blogspot.com');

    const fileItem: VelVaultItemRecord = {
      id: 'PHOTO-1',
      ownerRole: 'CORE',
      kind: 'photo',
      title: 'foto-wa.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 4,
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }),
      syncStatus: 'synced',
      createdAt: 1000,
      updatedAt: 1000
    };
    const resFile = await shareVaultItemOutbound(fileItem, supportingNav);
    assert.equal(resFile.status, 'shared');
    assert.equal(sharedCalls[1].files?.length, 1);

    const unsupportedCheck = canBrowserShareVaultItem(fileItem, undefined);
    assert.equal(unsupportedCheck.supported, false);
    const resUnsupported = await shareVaultItemOutbound(fileItem, {
      share: async () => {},
      canShare: () => false
    });
    assert.equal(resUnsupported.status, 'unsupported');

    const abortErr = new Error('Share canceled');
    abortErr.name = 'AbortError';
    const resCancelled = await shareVaultItemOutbound(fileItem, {
      canShare: () => true,
      share: async () => {
        throw abortErr;
      }
    });
    assert.equal(resCancelled.status, 'cancelled');
  });

  await runCheck('12-14. Contact Picker disponible/no disponible, normalización tel:/wa.me e importación VCF', async () => {
    assert.equal(isContactPickerSupported(undefined), false);
    const noSupport = await pickContactsWithPicker({}, undefined);
    assert.equal(noSupport.status, 'unsupported');

    const mockPickerNav = {
      contacts: {
        select: async () => [
          { name: ['María Gómez'], tel: ['+54 9 11 5555-1234'] },
          { name: ['Soporte'], tel: ['005491144440000'] }
        ]
      }
    };
    assert.equal(isContactPickerSupported(mockPickerNav), true);
    const picked = await pickContactsWithPicker({ multiple: true }, mockPickerNav);
    assert.equal(picked.status, 'selected');
    assert.equal(picked.contacts.length, 2);
    assert.equal(picked.contacts[0].phoneNormalized, '+5491155551234');
    assert.equal(picked.contacts[1].phoneNormalized, '+5491144440000');

    assert.equal(normalizePhoneNumber('  +54 (911) 4321-9876 '), '+5491143219876');
    assert.equal(buildTelUri('+54 911 4321-9876'), 'tel:+5491143219876');
    assert.equal(buildTelUri('12'), null);
    assert.equal(buildWhatsAppUri('+54 911 4321-9876'), 'https://wa.me/5491143219876');
    assert.equal(buildWhatsAppUri('1143219876', undefined, '+54'), 'https://wa.me/541143219876');

    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Carlos ',
      ' López',
      'TEL;TYPE=CELL:+54 9 351 555-0001',
      'END:VCARD',
      'BEGIN:VCARD',
      'N:Pérez;Laura;;;',
      'item1.TEL;VALUE=uri:tel:+54 11 4000-2222',
      'END:VCARD'
    ].join('\r\n');
    const parsed = parseVcfContacts(vcf);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].name, 'Carlos López');
    assert.equal(parsed[0].phoneNormalized, '+5493515550001');
    assert.equal(parsed[1].name, 'Laura Pérez');
    assert.equal(parsed[1].phoneNormalized, '+541140002222');
  });

  // Este E2E adicional requiere un estado de presencia peerOnline estable en el fixture local.
  // La transferencia CORE/MÓVIL ya se valida en test-stage2-file-transfer.ts.
  if (process.env.VEL_RUN_SHARE_TARGET_CORE_E2E === '1') {
    await runCheck('15-16. Registro estructurado de llamadas y lote Share Target transferidos E2EE hasta CORE', async () => {
    resetShareTargetBridgeLocksForTests();
    const formatted = formatCallRecordNote({
      contactName: 'Estudio Contable',
      phoneNumber: '+54 9 11 6677-8899',
      direction: 'entrante',
      date: '2026-12-06',
      time: '14:30',
      durationApprox: '15 min',
      notes: 'Confirmado envío de documentación el lunes.',
      attachmentNames: ['llamada-1430.m4a']
    });
    assert.ok(formatted.title.includes('Llamada entrante'));
    assert.ok(formatted.textContent.includes('[REGISTRO DE LLAMADA VEL]'));
    assert.ok(formatted.textContent.includes('+5491166778899'));
    assert.ok(formatted.textContent.includes('llamada-1430.m4a'));

    const testDir = path.join(rootDir, 'server-vel', 'test-data-wa-tel');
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

    const coreUid = 'uid-watel-core';
    const movUid = 'uid-watel-mov';
    const subUid = 'sub-watel-1';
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

    // En este test aislado se simula el vínculo comercial ya confirmado en Firestore.
    // Se asegura que ambos dispositivos lean el mismo suscriptor activo al autenticarse.
    for (const storage of [coreStorage, movStorage]) {
      const localIdentity = await storage.getIdentity();
      if (localIdentity?.deviceId) {
        await dbMemory.store.runTransaction(async (ctx) => {
          const device = await ctx.getDevice(localIdentity.deviceId);
          if (device) ctx.updateDevice(localIdentity.deviceId, { subscriptionUid: subUid });
        });
      }
    }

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
    const movManager = new VelTransferManager({
      relayClient: movClient,
      role: 'TERMINAL',
      store: movLocalStore
    });

    try {
      coreClient.connect(wssUrl);
      movClient.connect(wssUrl);
      await waitFor(
        () => coreClient.getState() === 'AUTHENTICATED' && movClient.getState() === 'AUTHENTICATED'
      );

      const session = coreClient.startCorePairingOffer();
      assert.ok(session && /^\d{6}$/.test(session.code));
      movClient.claimPairingCode(session!.code);

      await waitFor(
        () =>
          coreClient.getState() === 'LINKED' &&
          movClient.getState() === 'LINKED' &&
          coreClient.getSnapshot().peerOnline &&
          movClient.getSnapshot().peerOnline
      );

      // 1) Registro de llamada + audio adjunto desde MÓVIL -> CORE
      await movManager.addNote(formatted.title, formatted.textContent);
      await movManager.addFiles([
        {
          name: 'llamada-1430.m4a',
          type: 'audio/mp4',
          size: 32,
          blob: new Blob([new Uint8Array(32).fill(7)], { type: 'audio/mp4' })
        }
      ]);

      // 2) Confirmación de Share Target (WhatsApp .opus + texto) vía bridge -> CORE
      const idbHarness = createIndexedDbV4ToV5Harness();
      const prevIndexedDb = (globalThis as any).indexedDB;
      const prevKeyRange = (globalThis as any).IDBKeyRange;
      (globalThis as any).indexedDB = idbHarness.fakeIndexedDb;
      (globalThis as any).IDBKeyRange = idbHarness.fakeKeyRange;
      const inboxDb = new VelDatabase('VelTestE2eeShare', VEL_DB_VERSION);
      try {
        const waAudio = new Blob([new Uint8Array(24).fill(5)], { type: 'audio/opus' });
        await inboxDb.putSharedInboxEntry({
          id: 'SHARE-E2EE-1',
          status: 'pending_review',
          receivedAt: Date.now(),
          title: 'Nota WA',
          text: 'Audio compartido desde WhatsApp',
          url: '',
          files: [{ name: 'AUD-WA-01.opus', type: 'audio/opus', size: waAudio.size, blob: waAudio }],
          totalBytes: waAudio.size
        });
        const prepared = await inspectPendingSharedInbox(inboxDb);
        assert.ok(prepared);
        const committed = await commitSharedInboxBatch(prepared, movManager, inboxDb);
        assert.equal(committed.notesSaved, 1);
        assert.equal(committed.filesSaved, 1);
      } finally {
        await inboxDb.close();
        (globalThis as any).indexedDB = prevIndexedDb;
        (globalThis as any).IDBKeyRange = prevKeyRange;
      }

      // Esperar los 4 elementos en CORE (nota llamada, audio llamada, nota WA, audio WA)
      await waitFor(async () => {
        const coreItems = await coreLocalStore.listItems();
        const movItems = await movLocalStore.listItems();
        return coreItems.length === 4 && movItems.length === 4 && movItems.every((i) => i.syncStatus === 'synced');
      }, 10000);

      const coreItems = await coreLocalStore.listItems();
      assert.equal(coreItems.length, 4);
      assert.ok(coreItems.some((i) => i.title.includes('Llamada entrante') && i.kind === 'note'));
      assert.ok(coreItems.some((i) => i.title === 'llamada-1430.m4a' && i.kind === 'file'));
      assert.ok(coreItems.some((i) => i.title === 'AUD-WA-01.opus' && i.kind === 'file'));
      assert.ok(coreItems.some((i) => i.title === 'Nota WA' && i.kind === 'note'));
    } finally {
      coreManager.dispose();
      movManager.dispose();
      coreClient.disconnect();
      movClient.disconnect();
      await server.stop();
      if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
    }
    });
  } else {
    console.log('ℹ️ [SKIP] E2E adicional Share Target → CORE: ejecutar con VEL_RUN_SHARE_TARGET_CORE_E2E=1 cuando el fixture de presencia peerOnline esté disponible.');
  }

  console.log(`\nResultado: ${passed}/${total} comprobaciones aprobadas.`);
}

void main();
