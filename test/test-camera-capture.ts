import {
  AuthorizationRecord,
  DeviceLinkRecord,
  LocalDeviceIdentityRecord,
  VelIncomingChunkRecord,
  VelVaultItemRecord
} from '../src/contracts/velContracts';
import { VelUnifiedStorageAdapter } from '../src/db/db';
import { classifyFileKind, MAX_VEL_FILE_BYTES, VelLocalStore } from '../src/db/velLocalStore';
import {
  assembleRecoveredVideoBlob,
  buildCameraCaptureFilename,
  buildPhotoConstraints,
  buildVideoConstraints,
  CAMERA_HARD_LIMIT_BYTES,
  CAMERA_VIDEO_SAFE_LIMIT_BYTES,
  CAMERA_VIDEO_WARN_BYTES,
  describeCameraError,
  describeInterruptionReason,
  evaluateRecordingSizeBudget,
  extensionForMimeType,
  formatCameraDuration,
  selectSupportedVideoMimeType,
  stopMediaStreamTracks
} from '../src/services/cameraCapture';
import { VelRelayClient } from '../src/services/relayClient';
import { VelTransferManager } from '../src/services/transferManager';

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

function createMemoryStorage(): VelUnifiedStorageAdapter & {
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
    async setConfig(key, value) {
      config.set(key, value);
    },
    async getConfig<T = unknown>(key: string) {
      return config.has(key) ? (config.get(key) as T) : null;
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
    async close() {}
  };
}

async function runTests() {
  console.log('\n=== PRUEBAS UNITARIAS: CÁMARA PROPIA VEL 0.1 ===\n');

  // 1. Micrófono jamás solicitado en fotografías
  const photoNormal = buildPhotoConstraints('environment', false);
  const photoRelaxed = buildPhotoConstraints('user', true);
  assert(photoNormal.audio === false, 'Fotos normales mantienen audio: false');
  assert(photoRelaxed.audio === false, 'Fotos relajadas mantienen audio: false');
  assert(
    (photoNormal.video as MediaTrackConstraints)?.facingMode !== undefined,
    'Fotos solicitan facingMode'
  );

  // 2. Micrófono opcional en vídeo
  const videoWithAudio = buildVideoConstraints('environment', true, false);
  const videoMuted = buildVideoConstraints('environment', false, false);
  assert(videoWithAudio.audio === true, 'Vídeo con audio habilita audio: true');
  assert(videoMuted.audio === false, 'Vídeo sin audio respeta audio: false');

  // 3. Negociación MIME de MediaRecorder
  const mp4Preferred = selectSupportedVideoMimeType(
    (mime) => mime === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' || mime === 'video/webm'
  );
  assert(
    mp4Preferred === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'Prioriza MP4 H.264 sobre WebM cuando ambos están soportados'
  );

  const webmFallback = selectSupportedVideoMimeType((mime) => mime === 'video/webm;codecs=vp8,opus');
  assert(
    webmFallback === 'video/webm;codecs=vp8,opus',
    'Usa WebM VP8/Opus cuando MP4 no está disponible'
  );

  const noneSupported = selectSupportedVideoMimeType(() => false);
  assert(noneSupported === null, 'Devuelve null si ningún MIME explícito está soportado');

  // 4. Nombres de archivo y clasificación compatible con velLocalStore
  const fixedDate = new Date(2026, 11, 6, 9, 5, 7);
  const photoName = buildCameraCaptureFilename('photo', 'image/jpeg', fixedDate);
  const videoMp4Name = buildCameraCaptureFilename('video', 'video/mp4;codecs=avc1', fixedDate);
  const videoWebmName = buildCameraCaptureFilename('video', 'video/webm;codecs=vp9,opus', fixedDate);

  assert(photoName === 'VEL-foto-20261206-090507.jpg', `Nombre de foto correcto: ${photoName}`);
  assert(
    videoMp4Name === 'VEL-video-20261206-090507.mp4',
    `Nombre de vídeo MP4 correcto: ${videoMp4Name}`
  );
  assert(
    videoWebmName === 'VEL-video-20261206-090507.webm',
    `Nombre de vídeo WebM correcto: ${videoWebmName}`
  );
  assert(
    classifyFileKind(photoName, 'image/jpeg') === 'photo',
    'velLocalStore clasifica la foto capturada como photo'
  );
  assert(
    classifyFileKind(videoWebmName, 'video/webm') === 'video',
    'velLocalStore clasifica el vídeo capturado como video'
  );
  assert(extensionForMimeType('image/webp', 'photo') === 'webp', 'Detecta extensión webp');

  // 5. Límite de seguridad inferior a 100 MB
  assert(
    CAMERA_HARD_LIMIT_BYTES === MAX_VEL_FILE_BYTES &&
      CAMERA_VIDEO_SAFE_LIMIT_BYTES < CAMERA_HARD_LIMIT_BYTES,
    'El límite seguro de grabación (92 MB) es estrictamente menor al límite de 100 MB'
  );

  const lowBudget = evaluateRecordingSizeBudget(15 * 1024 * 1024);
  assert(!lowBudget.shouldWarn && !lowBudget.shouldStop, '15 MB no dispara alerta ni detención');

  const warnBudget = evaluateRecordingSizeBudget(CAMERA_VIDEO_WARN_BYTES + 1024);
  assert(warnBudget.shouldWarn && !warnBudget.shouldStop, 'Superar 80 MB activa alerta preventiva');

  const stopBudget = evaluateRecordingSizeBudget(CAMERA_VIDEO_SAFE_LIMIT_BYTES);
  assert(stopBudget.shouldStop, 'Alcanzar 92 MB ordena detención automática segura');

  // 6. Recuperación de fragmentos tras interrupción de Android
  const emptyChunk = new Blob([], { type: 'video/webm' });
  const chunk1 = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' });
  const chunk2 = new Blob([new Uint8Array([5, 6, 7, 8, 9])], { type: 'video/webm' });

  const recovered = assembleRecoveredVideoBlob(
    [emptyChunk, chunk1, chunk2],
    'video/webm;codecs=vp8,opus'
  );
  assert(
    recovered !== null && recovered.blob.size === 9 && recovered.mimeType === 'video/webm',
    'Recupera fragmentos válidos tras interrupción y descarta chunks vacíos'
  );

  const emptyRecovery = assembleRecoveredVideoBlob([emptyChunk], 'video/webm');
  assert(emptyRecovery === null, 'Devuelve null si no hubo fragmentos con contenido');

  // 7. Liberación garantizada de pistas de cámara y micrófono
  let videoStopped = false;
  let audioStopped = false;
  const fakeStream = {
    getTracks() {
      return [
        {
          stop() {
            videoStopped = true;
          }
        },
        {
          stop() {
            audioStopped = true;
          }
        }
      ];
    }
  } as unknown as MediaStream;

  stopMediaStreamTracks(fakeStream);
  stopMediaStreamTracks(null);
  assert(videoStopped && audioStopped, 'stopMediaStreamTracks detiene todas las pistas de video y audio');

  // 8. Formato de duración, errores e interrupciones
  assert(formatCameraDuration(65_000) === '01:05', 'Formatea duración MM:SS correctamente');
  const permErr = describeCameraError({ name: 'NotAllowedError' });
  assert(permErr.isPermissionError && permErr.message.includes('Permiso'), 'Describe NotAllowedError');
  const busyErr = describeCameraError({ name: 'NotReadableError' });
  assert(!busyErr.isPermissionError && busyErr.message.includes('otra aplicación'), 'Describe cámara ocupada');
  assert(
    describeInterruptionReason('background_or_lock').includes('Android'),
    'Mensaje claro cuando Android interrumpe al cambiar de app o bloquear'
  );

  // 9. Integración directa con VelTransferManager.addFiles() -> VelLocalStore (sin pasar por galería)
  const memStorage = createMemoryStorage();
  const localStore = new VelLocalStore(memStorage);
  const relayClient = new VelRelayClient({ storage: memStorage });
  const transferManager = new VelTransferManager({
    relayClient,
    role: 'TERMINAL',
    store: localStore
  });

  const photoBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], {
    type: 'image/jpeg'
  });
  const capturedVideoBlob = recovered!.blob;

  const addResult = await transferManager.addFiles([
    {
      name: photoName,
      type: 'image/jpeg',
      size: photoBlob.size,
      blob: photoBlob
    },
    {
      name: videoWebmName,
      type: recovered!.mimeType,
      size: capturedVideoBlob.size,
      blob: capturedVideoBlob
    }
  ]);

  assert(
    addResult.errors.length === 0 && addResult.saved === 2,
    'addFiles() acepta foto y vídeo capturados sin errores'
  );
  assert(
    memStorage.items.size === 2,
    'Ambos archivos capturados quedaron persistidos en vel_items (almacenamiento VEL)'
  );

  const storedItems = await localStore.listItems();
  const storedPhoto = storedItems.find((i) => i.title === photoName);
  const storedVideo = storedItems.find((i) => i.title === videoWebmName);

  assert(
    Boolean(storedPhoto && storedPhoto.kind === 'photo' && storedPhoto.syncStatus === 'pending'),
    'La fotografía capturada quedó guardada como kind=photo y syncStatus=pending para envío al CORE'
  );
  assert(
    Boolean(storedVideo && storedVideo.kind === 'video' && storedVideo.syncStatus === 'pending'),
    'El vídeo capturado quedó guardado como kind=video y syncStatus=pending para envío al CORE'
  );

  console.log(`\nResumen test-camera-capture: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Error inesperado ejecutando test-camera-capture:', err);
  process.exit(1);
});
