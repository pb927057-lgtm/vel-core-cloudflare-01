import {
  DeviceRole,
  RelayDataPayload,
  VelItemKind,
  VelVaultItemRecord,
  VelVaultItemSummary
} from '../contracts/velContracts';
import { arrayBufferToBase64, base64ToUint8Array } from '../crypto/deviceCrypto';
import { hashBlobIncremental, toExactArrayBuffer } from '../crypto/fileHash';
import {
  LocalStorageStats,
  MAX_VEL_FILE_BYTES,
  VEL_CHUNK_SIZE_BYTES,
  classifyFileKind,
  formatBytesHuman,
  generateItemId,
  toItemSummary,
  velLocalStore,
  VelLocalStore
} from '../db/velLocalStore';
import { VelRelayClient } from './relayClient';

export interface IncomingProgressItem {
  itemId: string;
  title: string;
  fileKind: Exclude<VelItemKind, 'note'>;
  receivedChunks: number;
  totalChunks: number;
  progressPercent: number;
}

export interface TransferManagerSnapshot {
  items: VelVaultItemSummary[];
  incomingProgress: IncomingProgressItem[];
  stats: LocalStorageStats;
  isSyncing: boolean;
}

interface IncomingFileSession {
  itemId: string;
  title: string;
  fileKind: Exclude<VelItemKind, 'note'>;
  mimeType: string;
  sizeBytes: number;
  totalChunks: number;
  expectedSha256Hex: string;
  receivedChunks: number;
  receivedChunkIndexes: Set<number>;
  sourceDeviceId: string;
  createdAt: number;
}

export class VelTransferManager {
  private relayClient: VelRelayClient;
  private store: VelLocalStore;
  private role: DeviceRole;

  private items: VelVaultItemSummary[] = [];
  // En MÓVIL el contenido saliente vive solo en RAM durante la transferencia.
  // Nunca se escribe en IndexedDB; CORE sí persiste los elementos al recibirlos.
  private transientItems = new Map<string, VelVaultItemRecord>();
  private transferFailures = new Map<string, string>();
  private stats: LocalStorageStats = {
    itemCount: 0,
    totalBytes: 0,
    quotaSupported: false,
    usageBytes: null,
    quotaBytes: null
  };
  private incomingSessions = new Map<string, IncomingFileSession>();
  private incomingQueue = new Map<string, Promise<void>>();
  private itemAckWaiters = new Map<
    string,
    {
      resolve: (res: {
        ok: boolean;
        confirmedAt?: number;
        error?: string;
        rejectedByPeer?: boolean;
        unconfirmed?: boolean;
        revoked?: boolean;
      }) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private inFlightItemIds = new Set<string>();
  private sendQueueChain: Promise<void> = Promise.resolve();
  private hasPurgedLegacyTerminalItems = false;
  private isFlushing = false;
  private isDisposed = false;
  private listeners = new Set<(snap: TransferManagerSnapshot) => void>();
  private transferErrorListeners = new Set<(event: { itemId: string; title?: string; error: string }) => void>();
  private pendingTransferErrors: Array<{ itemId: string; title?: string; error: string }> = [];
  private unsubscribeRelay: (() => void) | null = null;
  private unsubscribeLost: (() => void) | null = null;

  constructor(options: {
    relayClient: VelRelayClient;
    role: DeviceRole;
    store?: VelLocalStore;
  }) {
    this.relayClient = options.relayClient;
    this.role = options.role;
    this.store = options.store || velLocalStore;

    this.relayClient.setDataHandler(async (msg) => {
      await this.handleIncomingRelayData(msg.senderId, msg.payload);
    });

    // Los datos de MÓVIL no se conservan como cola persistente ni se reenvían
    // automáticamente después de una interrupción.
    this.unsubscribeRelay = this.relayClient.subscribe((snap) => {
      if (snap.connectionState === 'REVOKED' || snap.identity?.registrationStatus === 'revoked') {
        for (const [itemId, waiter] of this.itemAckWaiters.entries()) {
          clearTimeout(waiter.timer);
          this.itemAckWaiters.delete(itemId);
          waiter.resolve({
            ok: false,
            revoked: true,
            error: 'Dispositivo revocado: no puede transferir información.'
          });
        }
      }
    });

    this.unsubscribeLost = this.relayClient.onConnectionLost((reason) => {
      const isRevokedLoss = reason === 'DEVICE_REVOKED';
      for (const [itemId, waiter] of this.itemAckWaiters.entries()) {
        clearTimeout(waiter.timer);
        this.itemAckWaiters.delete(itemId);
        waiter.resolve(
          isRevokedLoss
            ? {
                ok: false,
                revoked: true,
                error: 'Dispositivo revocado: no puede transferir información.'
              }
            : {
                ok: false,
                unconfirmed: true,
                error: `ESTADO DESCONOCIDO: conexión interrumpida (${reason}) antes de confirmar en VEL CORE.`
              }
        );
      }
    });

    void this.refresh();
  }

  public setRole(role: DeviceRole) {
    if (this.role === role) return;
    this.role = role;
    if (role === 'TERMINAL') {
      // Cada entrada al rol MÓVIL debe repetir la limpieza: el teléfono pudo
      // haber sido CORE y haber guardado información desde la última sesión MÓVIL.
      this.hasPurgedLegacyTerminalItems = false;
      // Ocultar de inmediato cualquier dato que pudiera haberse cargado antes
      // de recuperar el rol persistido; la limpieza física continúa a continuación.
      this.items = [];
      this.transientItems.clear();
      this.incomingSessions.clear();
      this.incomingQueue.clear();
      this.stats = {
        itemCount: 0,
        totalBytes: 0,
        quotaSupported: false,
        usageBytes: null,
        quotaBytes: null
      };
      this.emit();
    }
    // La PWA arranca antes de conocer el rol persistido. Al resolver MÓVIL,
    // repetir la carga para ejecutar inmediatamente la limpieza de privacidad.
    void this.refresh().catch(() => {
      this.emitTransferError(
        'mobile-privacy-cleanup',
        'No se pudo completar la limpieza local de privacidad. No utilices este teléfono como VEL MÓVIL hasta que la limpieza se complete.',
        'Limpieza de privacidad'
      );
    });
  }

  public dispose(): void {
    this.isDisposed = true;
    this.relayClient.setDataHandler(null);
    if (this.unsubscribeRelay) {
      this.unsubscribeRelay();
      this.unsubscribeRelay = null;
    }
    if (this.unsubscribeLost) {
      this.unsubscribeLost();
      this.unsubscribeLost = null;
    }
    for (const waiter of this.itemAckWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ok: false, error: 'Servicio cerrado.' });
    }
    this.itemAckWaiters.clear();
    this.listeners.clear();
    this.transferErrorListeners.clear();
  }

  public getSnapshot(): TransferManagerSnapshot {
    const incomingProgress: IncomingProgressItem[] = Array.from(this.incomingSessions.values()).map(
      (s) => ({
        itemId: s.itemId,
        title: s.title,
        fileKind: s.fileKind,
        receivedChunks: s.receivedChunks,
        totalChunks: s.totalChunks,
        progressPercent:
          s.totalChunks > 0 ? Math.min(99, Math.round((s.receivedChunks / s.totalChunks) * 100)) : 0
      })
    );
    return {
      items: this.items,
      incomingProgress,
      stats: this.stats,
      isSyncing: this.isFlushing
    };
  }

  public subscribe(listener: (snap: TransferManagerSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  public onTransferError(
    listener: (event: { itemId: string; title?: string; error: string }) => void
  ): () => void {
    this.transferErrorListeners.add(listener);
    if (this.pendingTransferErrors.length > 0) {
      const pending = this.pendingTransferErrors.splice(0);
      for (const event of pending) listener(event);
    }
    return () => this.transferErrorListeners.delete(listener);
  }

  private emit() {
    const snap = this.getSnapshot();
    for (const l of this.listeners) l(snap);
  }

  private emitTransferError(itemId: string, error: string, title?: string) {
    const event = { itemId, title, error };
    if (this.transferErrorListeners.size === 0) {
      this.pendingTransferErrors.push(event);
      return;
    }
    for (const l of this.transferErrorListeners) l(event);
  }

  public async refresh(): Promise<void> {
    if (this.isDisposed) return;
    let items = await this.store.listItems();
    if (this.role === 'TERMINAL' && !this.hasPurgedLegacyTerminalItems) {
      // Migración de versiones anteriores: elimina de MÓVIL cualquier contenido
      // que hubiera quedado persistido. Los elementos no confirmados se notifican
      // como estado mínimo; nunca se reenvían automáticamente.
      // MÓVIL no debe conservar contenido personal de ningún origen. También
      // se eliminan copias heredadas marcadas como CORE y fragmentos incompletos.
      const legacyMovilItems = items;
      for (const item of legacyMovilItems) {
        await this.store.deleteItem(item.id);
        if (item.syncStatus !== 'synced') {
          this.emitTransferError(
            item.id,
            'Se retiró de MÓVIL un contenido local anterior sin confirmación verificable de CORE. Comprueba su disponibilidad en VEL CORE; no se reenviará automáticamente.',
            'Envío anterior'
          );
        }
      }
      await this.store.clearIncomingChunks();
      await this.store.clearLegacyPersonalStores();
      if (legacyMovilItems.length > 0) {
        items = await this.store.listItems();
      }
      this.hasPurgedLegacyTerminalItems = true;
    }
    const transientSummaries = Array.from(this.transientItems.values()).map(toItemSummary);
    const combined = [...transientSummaries, ...items].sort((a, b) => b.createdAt - a.createdAt);
    const stats = await this.store.getStats();
    this.items = combined;
    this.stats = stats;
    this.emit();
  }

  private isDeviceRevokedNow(): boolean {
    const snap = this.relayClient.getSnapshot();
    return snap.connectionState === 'REVOKED' || snap.identity?.registrationStatus === 'revoked';
  }

  private canSendImmediatelyNow(): { ok: boolean; reason?: string; revoked?: boolean } {
    const snap = this.relayClient.getSnapshot();
    if (snap.connectionState === 'REVOKED' || snap.identity?.registrationStatus === 'revoked') {
      return {
        ok: false,
        revoked: true,
        reason: 'Dispositivo revocado: no puede transferir información.'
      };
    }

    const sub = snap.subscriptionStatus;
    if (!sub) {
      return {
        ok: false,
        reason: 'Suscripción aún sin verificar con el servidor. No se guardará contenido en MÓVIL.'
      };
    }
    if (sub.verification === 'unavailable' || sub.estado === 'desconocido') {
      return {
        ok: false,
        reason:
          sub.reason ||
          'ESTADO DESCONOCIDO: no se pudo verificar la suscripción con el servidor. No se guardará contenido en MÓVIL.'
      };
    }
    if (!sub.active) {
      if (sub.estado === 'conflicto_cuenta') {
        return {
          ok: false,
          reason:
            sub.reason ||
            'Conflicto de cuenta entre CORE y MÓVIL. No se guardará contenido en MÓVIL.'
        };
      }
      if (!sub.linked || sub.estado === 'sin_vincular') {
        return {
          ok: false,
          reason:
            sub.reason ||
            'Suscripción activa requerida para enviar. No se guardará contenido en MÓVIL.'
        };
      }
      if (sub.estado === 'pendiente_pago') {
        return {
          ok: false,
          reason:
            sub.reason ||
            'Pago pendiente de acreditación. No se guardará contenido en MÓVIL.'
        };
      }
      if (sub.estado === 'suspendido' || sub.estado === 'cancelado') {
        return {
          ok: false,
          reason:
            sub.reason ||
            'Suscripción no activa. No se guardará contenido en MÓVIL.'
        };
      }
      return {
        ok: false,
        reason: sub.reason || 'Suscripción vencida. No se guardará contenido en MÓVIL.'
      };
    }

    if (snap.connectionState !== 'LINKED' || !snap.peerOnline) {
      return {
        ok: false,
        reason: 'Sin conexión con VEL CORE. No se guardará contenido en MÓVIL.'
      };
    }
    return { ok: true };
  }

  private enqueueSendItem(itemId: string): Promise<void> {
    if (this.isDisposed || this.role !== 'TERMINAL') return Promise.resolve();
    if (this.inFlightItemIds.has(itemId)) return this.sendQueueChain;

    this.inFlightItemIds.add(itemId);
    const task = this.sendQueueChain.then(async () => {
      if (this.isDisposed) return;
      this.isFlushing = true;
      this.emit();
      try {
        await this.sendSingleItemToCore(itemId);
      } catch (err: any) {
        const record = this.transientItems.get(itemId) || (await this.store.getItem(itemId));
        if (record) {
          await this.discardUnconfirmedTerminalItem(
            itemId,
            err?.message || 'El envío no pudo completarse. El contenido se descartó de MÓVIL; vuelve a seleccionarlo.',
            record.title
          );
        }
      } finally {
        this.inFlightItemIds.delete(itemId);
        this.isFlushing = this.inFlightItemIds.size > 0;
        await this.refresh();
      }
    });
    this.sendQueueChain = task.catch(() => {});
    return task;
  }

  public async addNote(title: string, textContent: string): Promise<void> {
    if (this.role === 'TERMINAL') {
      const check = this.canSendImmediatelyNow();
      if (!check.ok) {
        throw new Error(
          `${check.reason || 'No hay conexión segura con VEL CORE.'} El contenido no se guardó en MÓVIL. Vuelve a capturarlo cuando ambos teléfonos estén conectados.`
        );
      }
      const cleanText = String(textContent || '').trim();
      const cleanTitle = String(title || '').trim() || 'Nota rápida';
      if (!cleanText) throw new Error('Escribe algún texto antes de enviar la nota.');
      const now = Date.now();
      const record: VelVaultItemRecord = {
        id: generateItemId('NOTE'),
        ownerRole: 'TERMINAL',
        kind: 'note',
        title: cleanTitle,
        textContent: cleanText,
        mimeType: 'text/plain;charset=utf-8',
        sizeBytes: new TextEncoder().encode(cleanText).byteLength,
        syncStatus: 'pending',
        progressPercent: 0,
        createdAt: now,
        updatedAt: now
      };
      this.transientItems.set(record.id, record);
      await this.refresh();
      await this.enqueueSendItem(record.id);
      const failure = this.transferFailures.get(record.id);
      if (failure) {
        this.transferFailures.delete(record.id);
        throw new Error(failure);
      }
      return;
    }
    await this.store.saveNote(this.role, title, textContent);
    await this.refresh();
  }

  public async addFiles(
    files: Array<{ name: string; type?: string; size: number; blob: Blob }>
  ): Promise<{ saved: number; errors: string[] }> {
    let saved = 0;
    const savedIds: Array<{ id: string; name: string }> = [];
    const errors: string[] = [];
    const check = this.role === 'TERMINAL' ? this.canSendImmediatelyNow() : { ok: false };
    if (this.role === 'TERMINAL' && !check.ok) {
      const reason = check.reason || 'No hay conexión segura con VEL CORE.';
      return {
        saved: 0,
        errors: files.map((file) =>
          `${file.name}: ${reason} El archivo no se guardó en MÓVIL. Vuelve a seleccionarlo cuando ambos teléfonos estén conectados.`
        )
      };
    }

    for (const file of files) {
      try {
        if (this.role === 'TERMINAL') {
          const cleanName = String(file.name || '').trim() || 'archivo';
          const size = Number.isFinite(file.size) ? file.size : file.blob.size;
          if (size <= 0) throw new Error(`El archivo "${cleanName}" está vacío.`);
          if (size > MAX_VEL_FILE_BYTES) {
            throw new Error(`El archivo "${cleanName}" supera el límite de ${formatBytesHuman(MAX_VEL_FILE_BYTES)}.`);
          }
          const mimeType = String(file.type || file.blob.type || 'application/octet-stream').trim();
          const now = Date.now();
          const rec: VelVaultItemRecord = {
            id: generateItemId('FILE'),
            ownerRole: 'TERMINAL',
            kind: classifyFileKind(cleanName, mimeType),
            title: cleanName,
            mimeType,
            sizeBytes: size,
            blob: file.blob,
            syncStatus: 'pending',
            progressPercent: 0,
            createdAt: now,
            updatedAt: now
          };
          this.transientItems.set(rec.id, rec);
          savedIds.push({ id: rec.id, name: cleanName });
        } else {
          await this.store.saveLocalFile(this.role, file);
          saved++;
        }
      } catch (err: any) {
        errors.push(err?.message || `No se pudo preparar ${file.name}`);
      }
    }
    await this.refresh();
    if (this.role === 'TERMINAL' && savedIds.length > 0) {
      for (const item of savedIds) {
        await this.enqueueSendItem(item.id);
        const failure = this.transferFailures.get(item.id);
        if (failure) {
          this.transferFailures.delete(item.id);
          errors.push(`${item.name}: ${failure}`);
        } else {
          saved++;
        }
      }
    }
    return { saved, errors };
  }

  public async retryItem(itemId: string): Promise<void> {
    if (this.isDisposed || this.role !== 'TERMINAL') return;
    const record = this.transientItems.get(itemId) || (await this.store.getItem(itemId));
    if (!record || record.syncStatus === 'synced') {
      await this.refresh();
      return;
    }
    if (this.inFlightItemIds.has(itemId)) {
      return;
    }

    const check = this.canSendImmediatelyNow();
    if (!check.ok) {
      await this.deleteTerminalItem(itemId);
      this.emitTransferError(itemId, check.reason || 'No hay conexión segura con VEL CORE.');
      await this.refresh();
      return;
    }

    await this.updateTerminalItemStatus(itemId, {
      syncStatus: 'pending',
      progressPercent: 0,
      errorMessage: undefined
    });
    await this.refresh();
    await this.enqueueSendItem(itemId);
    this.transferFailures.delete(itemId);
  }

  /**
   * Elimina el elemento únicamente de este teléfono (en MÓVIL no borra la copia guardada en CORE).
   */
  public async deleteFromThisPhone(itemId: string): Promise<void> {
    this.transientItems.delete(itemId);
    await this.store.deleteItem(itemId);
    await this.refresh();
  }

  public async getItemWithBlob(itemId: string) {
    return this.transientItems.get(itemId) || this.store.getItem(itemId);
  }

  private async updateTerminalItemStatus(
    itemId: string,
    patch: Partial<Pick<VelVaultItemRecord, 'syncStatus' | 'progressPercent' | 'syncedAt' | 'errorMessage' | 'sha256Hex'>>
  ): Promise<void> {
    const transient = this.transientItems.get(itemId);
    if (transient) {
      this.transientItems.set(itemId, { ...transient, ...patch, updatedAt: Date.now() });
      return;
    }
    await this.store.updateItemStatus(itemId, patch);
  }

  private async deleteTerminalItem(itemId: string): Promise<void> {
    this.transientItems.delete(itemId);
    await this.store.deleteItem(itemId);
  }

  private waitForItemAck(itemId: string, timeoutMs = 20_000) {
    return new Promise<{
      ok: boolean;
      confirmedAt?: number;
      error?: string;
      rejectedByPeer?: boolean;
      unconfirmed?: boolean;
      revoked?: boolean;
    }>((resolve) => {
      const existing = this.itemAckWaiters.get(itemId);
      if (existing) {
        clearTimeout(existing.timer);
        existing.resolve({
          ok: false,
          unconfirmed: true,
          error: 'ESTADO DESCONOCIDO: reemplazado por un nuevo intento.'
        });
      }
      const timer = setTimeout(() => {
        this.itemAckWaiters.delete(itemId);
        resolve({
          ok: false,
          unconfirmed: true,
          error: 'ESTADO DESCONOCIDO: VEL CORE no confirmó la recepción a tiempo.'
        });
      }, timeoutMs);
      this.itemAckWaiters.set(itemId, { resolve, timer });
    });
  }

  private classifyRouteFailure(
    reason?: string,
    rawError?: string
  ): { syncStatus: 'pending' | 'error'; message: string } {
    if (reason === 'DEVICE_REVOKED') {
      return {
        syncStatus: 'error',
        message: rawError || 'Dispositivo revocado: no puede transferir información.'
      };
    }
    if (reason === 'ENCRYPTION_FAILED') {
      return {
        syncStatus: 'error',
        message: rawError || 'Falló el cifrado E2EE; no se envió información.'
      };
    }
    if (reason === 'SUBSCRIPTION_REQUIRED') {
      return {
        syncStatus: 'pending',
        message:
          rawError ||
          'Suscripción activa requerida para enviar. No se conservará contenido en MÓVIL.'
      };
    }
    if (reason === 'SUBSCRIPTION_EXPIRED') {
      return {
        syncStatus: 'pending',
        message:
          rawError ||
          'Suscripción no activa. No se conservará contenido en MÓVIL.'
      };
    }
    if (reason === 'SUBSCRIPTION_ACCOUNT_MISMATCH') {
      return {
        syncStatus: 'pending',
        message:
          rawError ||
          'CORE y MÓVIL deben pertenecer a la misma cuenta VEL activa. No se conservará contenido en MÓVIL.'
      };
    }
    if (reason === 'SUBSCRIPTION_VERIFICATION_UNAVAILABLE') {
      return {
        syncStatus: 'pending',
        message:
          rawError ||
          'ESTADO DESCONOCIDO: no se pudo verificar la suscripción con el servidor. No se conservará contenido en MÓVIL.'
      };
    }
    if (reason === 'NOT_LINKED') {
      return {
        syncStatus: 'pending',
        message: rawError || 'Los teléfonos no están vinculados en el servidor. No se conservará contenido en MÓVIL.'
      };
    }
    if (reason === 'RECIPIENT_OFFLINE') {
      return {
        syncStatus: 'pending',
        message:
          rawError ||
          'El otro teléfono no está conectado ahora. No se conservará contenido en MÓVIL.'
      };
    }
    if (reason === 'ROUTE_TIMEOUT') {
      return {
        syncStatus: 'pending',
        message: 'ESTADO DESCONOCIDO: no se pudo confirmar el envío con el servidor.'
      };
    }
    return {
      syncStatus: 'pending',
      message: 'Sin conexión con VEL CORE. El contenido no se conserva en MÓVIL.'
    };
  }

  private async discardUnconfirmedTerminalItem(itemId: string, error: string, title?: string): Promise<void> {
    this.transferFailures.set(itemId, error);
    await this.deleteTerminalItem(itemId);
    this.emitTransferError(itemId, error, title);
    await this.refresh();
  }

  private async sendSingleItemToCore(itemId: string): Promise<void> {
    const record = this.transientItems.get(itemId) || (await this.store.getItem(itemId));
    if (!record || record.syncStatus === 'synced') return;

    const preCheck = this.canSendImmediatelyNow();
    if (!preCheck.ok) {
      await this.discardUnconfirmedTerminalItem(
        itemId,
        `${preCheck.reason || 'No se pudo confirmar la conexión con VEL CORE.'} El contenido se descartó de MÓVIL; vuelve a seleccionarlo cuando sea posible.`,
        record.title
      );
      return;
    }

    await this.updateTerminalItemStatus(itemId, {
      syncStatus: 'sending',
      progressPercent: 5,
      errorMessage: undefined
    });
    await this.refresh();

    if (record.kind === 'note') {
      const ackPromise = this.waitForItemAck(itemId, 15_000);
      const route = await this.relayClient.sendRelayPayload({
        kind: 'note',
        itemId: record.id,
        title: record.title,
        textContent: record.textContent || '',
        createdAt: record.createdAt
      });

      if (!route.routed) {
        const waiter = this.itemAckWaiters.get(itemId);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.itemAckWaiters.delete(itemId);
        }
        const outcome = this.classifyRouteFailure(route.reason, route.error);
        await this.discardUnconfirmedTerminalItem(
          itemId,
          `${outcome.message} El contenido se descartó de MÓVIL; vuelve a seleccionarlo.`,
          record.title
        );
        return;
      }

      const ack = await ackPromise;
      if (ack.ok) {
        // La confirmación de CORE permite eliminar inmediatamente la copia temporal de MÓVIL.
        await this.deleteTerminalItem(itemId);
        await this.refresh();
      } else {
        await this.discardUnconfirmedTerminalItem(
          itemId,
          ack.error || 'CORE no confirmó la recepción. El contenido se descartó de MÓVIL; vuelve a seleccionarlo.',
          record.title
        );
      }
      return;
    }

    // Envío de archivo binario en bloques de 128 KB con verificación SHA-256
    const blob = record.blob;
    if (!blob) {
      await this.discardUnconfirmedTerminalItem(
        itemId,
        'No se encontró el archivo temporal en MÓVIL. Vuelve a seleccionarlo.',
        record.title
      );
      return;
    }

    let fileSha256Hex: string;
    try {
      fileSha256Hex = await hashBlobIncremental(blob, VEL_CHUNK_SIZE_BYTES);
    } catch (err: any) {
      const errMsg = err?.message || 'No se pudo calcular la huella SHA-256 del archivo.';
      await this.discardUnconfirmedTerminalItem(itemId, errMsg, record.title);
      return;
    }

    await this.updateTerminalItemStatus(itemId, { sha256Hex: fileSha256Hex });

    const totalChunks = Math.max(1, Math.ceil(blob.size / VEL_CHUNK_SIZE_BYTES));

    const startRes = await this.relayClient.sendRelayPayload({
      kind: 'file_start',
      itemId: record.id,
      fileKind: record.kind,
      title: record.title,
      mimeType: record.mimeType,
      sizeBytes: blob.size,
      totalChunks,
      sha256Hex: fileSha256Hex,
      createdAt: record.createdAt
    });

    if (!startRes.routed) {
      const outcome = this.classifyRouteFailure(startRes.reason, startRes.error);
      await this.discardUnconfirmedTerminalItem(
        itemId,
        `${outcome.message} El contenido se descartó de MÓVIL; vuelve a seleccionarlo.`,
        record.title
      );
      return;
    }

    for (let i = 0; i < totalChunks; i++) {
      if (this.isDeviceRevokedNow()) {
        await this.discardUnconfirmedTerminalItem(
          itemId,
          'Dispositivo revocado: transferencia detenida y contenido descartado de MÓVIL.',
          record.title
        );
        return;
      }

      const start = i * VEL_CHUNK_SIZE_BYTES;
      const end = Math.min(start + VEL_CHUNK_SIZE_BYTES, blob.size);
      const buf = await blob.slice(start, end).arrayBuffer();
      const dataBase64 = arrayBufferToBase64(buf);

      const chunkRes = await this.relayClient.sendRelayPayload(
        {
          kind: 'file_chunk',
          itemId: record.id,
          chunkIndex: i,
          totalChunks,
          dataBase64
        },
        20_000
      );

      if (!chunkRes.routed) {
        const outcome = this.classifyRouteFailure(chunkRes.reason, chunkRes.error);
        await this.discardUnconfirmedTerminalItem(
          itemId,
          `${outcome.message} El contenido se descartó de MÓVIL; vuelve a seleccionarlo.`,
          record.title
        );
        return;
      }

      const pct = Math.min(95, Math.round(((i + 1) / totalChunks) * 90) + 5);
      await this.updateTerminalItemStatus(itemId, {
        syncStatus: 'sending',
        progressPercent: pct
      });
      this.items = this.items.map((item) =>
        item.id === itemId ? { ...item, syncStatus: 'sending', progressPercent: pct } : item
      );
      this.emit();
    }

    const ackPromise = this.waitForItemAck(itemId, 25_000);
    const endRes = await this.relayClient.sendRelayPayload({
      kind: 'file_end',
      itemId: record.id,
      totalChunks,
      sizeBytes: blob.size,
      sha256Hex: fileSha256Hex
    });

    if (!endRes.routed) {
      const waiter = this.itemAckWaiters.get(itemId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.itemAckWaiters.delete(itemId);
      }
      const outcome = this.classifyRouteFailure(endRes.reason, endRes.error);
      await this.discardUnconfirmedTerminalItem(
        itemId,
        `${outcome.message} El contenido se descartó de MÓVIL; vuelve a seleccionarlo.`,
        record.title
      );
      return;
    }

    const ack = await ackPromise;
    if (ack.ok) {
      // El archivo queda bajo custodia de CORE; se elimina su copia temporal en RAM de MÓVIL.
      await this.deleteTerminalItem(itemId);
      await this.refresh();
    } else {
      await this.discardUnconfirmedTerminalItem(
        itemId,
        ack.error || 'CORE no confirmó el guardado. El contenido se descartó de MÓVIL; vuelve a seleccionarlo.',
        record.title
      );
    }
  }

  private async handleIncomingRelayData(senderId: string, payload: RelayDataPayload): Promise<void> {
    // MÓVIL solo recibe confirmaciones de sus propios envíos. Nunca debe
    // persistir contenido entrante, aunque el Relay lo enrute desde otro par.
    if (payload.kind === 'item_ack') {
      if (this.role !== 'TERMINAL') return;
      const waiter = this.itemAckWaiters.get(payload.itemId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.itemAckWaiters.delete(payload.itemId);
        waiter.resolve({
          ok: payload.ok,
          confirmedAt: payload.confirmedAt,
          error: payload.error,
          rejectedByPeer: !payload.ok
        });
      }
      return;
    }

    if (this.role !== 'CORE') {
      this.emitTransferError(
        payload.itemId,
        'VEL MÓVIL rechazó contenido entrante. Los datos personales solo se reciben y conservan en VEL CORE.',
        'Contenido entrante rechazado'
      );
      return;
    }

    // Serializar paquetes por itemId en CORE para que los fragmentos lleguen en orden exacto
    const itemId = payload.itemId;
    const prev = this.incomingQueue.get(itemId) || Promise.resolve();
    const next = prev
      .then(() => this.processCoreIncomingPayload(senderId, payload))
      .catch(() => {});
    this.incomingQueue.set(itemId, next);
    await next;
  }

  private async processCoreIncomingPayload(senderId: string, payload: RelayDataPayload): Promise<void> {
    if (this.isDisposed || this.role !== 'CORE' || this.isDeviceRevokedNow()) return;

    if (payload.kind === 'note') {
      try {
        await this.store.saveNote('CORE', payload.title, payload.textContent, {
          id: payload.itemId,
          sourceDeviceId: senderId,
          syncStatus: 'synced',
          createdAt: payload.createdAt
        });
        await this.refresh();
        await this.relayClient.sendRelayPayload({
          kind: 'item_ack',
          itemId: payload.itemId,
          ok: true,
          confirmedAt: Date.now()
        });
      } catch (err: any) {
        await this.relayClient.sendRelayPayload({
          kind: 'item_ack',
          itemId: payload.itemId,
          ok: false,
          confirmedAt: Date.now(),
          error: err?.message || 'No se pudo guardar la nota en VEL CORE.'
        });
      }
      return;
    }

    if (payload.kind === 'file_start') {
      const expectedChunks =
        Number.isSafeInteger(payload.sizeBytes) && payload.sizeBytes > 0
          ? Math.ceil(payload.sizeBytes / VEL_CHUNK_SIZE_BYTES)
          : 0;
      const validFileKind = ['photo', 'video', 'file'].includes(String(payload.fileKind));
      if (
        typeof payload.itemId !== 'string' ||
        !payload.itemId.trim() ||
        typeof payload.title !== 'string' ||
        !payload.title.trim() ||
        payload.title.length > 255 ||
        typeof payload.mimeType !== 'string' ||
        payload.mimeType.length > 128 ||
        !validFileKind ||
        !Number.isSafeInteger(payload.sizeBytes) ||
        payload.sizeBytes <= 0 ||
        payload.sizeBytes > MAX_VEL_FILE_BYTES ||
        !Number.isSafeInteger(payload.totalChunks) ||
        payload.totalChunks !== expectedChunks ||
        !/^[a-f0-9]{64}$/i.test(String(payload.sha256Hex || '')) ||
        !Number.isSafeInteger(payload.createdAt) ||
        payload.createdAt <= 0
      ) {
        this.emitTransferError(
          String(payload.itemId || 'archivo-entrante'),
          'VEL CORE rechazó los datos iniciales del archivo: metadatos o tamaño no válidos.',
          'Archivo rechazado'
        );
        return;
      }
      await this.store.cleanupIncomingChunks(payload.itemId);
      this.incomingSessions.set(payload.itemId, {
        itemId: payload.itemId,
        title: payload.title,
        fileKind: payload.fileKind,
        mimeType: payload.mimeType,
        sizeBytes: payload.sizeBytes,
        totalChunks: payload.totalChunks,
        expectedSha256Hex: typeof payload.sha256Hex === 'string' ? payload.sha256Hex.trim().toLowerCase() : '',
        receivedChunks: 0,
        receivedChunkIndexes: new Set<number>(),
        sourceDeviceId: senderId,
        createdAt: payload.createdAt
      });
      this.emit();
      return;
    }

    if (payload.kind === 'file_chunk') {
      const session = this.incomingSessions.get(payload.itemId);
      if (!session) return;

      const chunkIndex = payload.chunkIndex;
      const encoded = payload.dataBase64;
      if (
        !Number.isSafeInteger(chunkIndex) ||
        chunkIndex < 0 ||
        chunkIndex >= session.totalChunks ||
        payload.totalChunks !== session.totalChunks ||
        typeof encoded !== 'string' ||
        encoded.length === 0 ||
        encoded.length > Math.ceil(VEL_CHUNK_SIZE_BYTES * 4 / 3) + 4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
      ) {
        this.emitTransferError(payload.itemId, 'VEL CORE rechazó un fragmento del archivo por formato o índice inválido.', session.title);
        return;
      }

      // Los duplicados no aumentan el contador ni pueden sustituir un fragmento ya recibido.
      if (session.receivedChunkIndexes.has(chunkIndex)) return;

      let bytes: Uint8Array;
      try {
        bytes = base64ToUint8Array(encoded);
      } catch {
        this.emitTransferError(payload.itemId, 'VEL CORE no pudo decodificar un fragmento del archivo.', session.title);
        return;
      }
      const expectedChunkBytes = Math.min(
        VEL_CHUNK_SIZE_BYTES,
        session.sizeBytes - chunkIndex * VEL_CHUNK_SIZE_BYTES
      );
      if (bytes.byteLength !== expectedChunkBytes) {
        this.emitTransferError(payload.itemId, 'VEL CORE rechazó un fragmento cuyo tamaño no coincide con el esperado.', session.title);
        return;
      }

      await this.store.stageIncomingChunk(payload.itemId, chunkIndex, toExactArrayBuffer(bytes));
      session.receivedChunkIndexes.add(chunkIndex);
      session.receivedChunks = session.receivedChunkIndexes.size;
      this.emit();
      return;
    }

    if (payload.kind === 'file_end') {
      const session = this.incomingSessions.get(payload.itemId);
      try {
        if (!session) {
          // Si ya existía completo de un intento previo idempotente (verificando SHA-256 si está presente)
          const existing = await this.store.getItem(payload.itemId);
          if (existing) {
            const endHash = typeof payload.sha256Hex === 'string' ? payload.sha256Hex.trim().toLowerCase() : '';
            if (endHash && existing.blob) {
              const existingHash =
                existing.sha256Hex || (await hashBlobIncremental(existing.blob, VEL_CHUNK_SIZE_BYTES));
              if (existingHash.trim().toLowerCase() !== endHash) {
                throw new Error(
                  `Verificación SHA-256 fallida para "${existing.title}": el archivo almacenado no coincide.`
                );
              }
            }
            await this.relayClient.sendRelayPayload({
              kind: 'item_ack',
              itemId: payload.itemId,
              ok: true,
              confirmedAt: Date.now()
            });
            return;
          }
          throw new Error('Sesión de archivo incompleta o no encontrada en VEL CORE.');
        }

        const startHash = session.expectedSha256Hex;
        const endHash = typeof payload.sha256Hex === 'string' ? payload.sha256Hex.trim().toLowerCase() : '';
        if (
          payload.sizeBytes !== session.sizeBytes ||
          payload.totalChunks !== session.totalChunks ||
          !/^[a-f0-9]{64}$/.test(startHash) ||
          !/^[a-f0-9]{64}$/.test(endHash) ||
          startHash !== endHash
        ) {
          throw new Error(
            `Verificación SHA-256 rechazada para "${session.title}": el hash de origen falta o no coincide.`
          );
        }

        await this.store.finalizeIncomingFile({
          itemId: session.itemId,
          title: session.title,
          fileKind: session.fileKind,
          mimeType: session.mimeType,
          sizeBytes: session.sizeBytes,
          totalChunks: session.totalChunks,
          sourceDeviceId: session.sourceDeviceId,
          createdAt: session.createdAt,
          expectedSha256Hex: endHash
        });

        this.incomingSessions.delete(payload.itemId);
        await this.refresh();

        await this.relayClient.sendRelayPayload({
          kind: 'item_ack',
          itemId: payload.itemId,
          ok: true,
          confirmedAt: Date.now()
        });
      } catch (err: any) {
        const errMsg = err?.message || 'Error guardando el archivo en VEL CORE.';
        this.incomingSessions.delete(payload.itemId);
        await this.store.cleanupIncomingChunks(payload.itemId);
        this.emit();
        this.emitTransferError(payload.itemId, errMsg, session?.title);
        await this.relayClient.sendRelayPayload({
          kind: 'item_ack',
          itemId: payload.itemId,
          ok: false,
          confirmedAt: Date.now(),
          error: errMsg
        });
      }
    }
  }
}
