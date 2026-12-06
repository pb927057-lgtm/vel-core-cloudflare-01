import { MAX_VEL_FILE_BYTES } from '../db/velLocalStore';

export type CameraCaptureMode = 'photo' | 'video';
export type CameraFacingMode = 'environment' | 'user';
export type VideoInterruptionReason =
  | 'background_or_lock'
  | 'track_ended'
  | 'size_limit'
  | 'recorder_error';

export interface CapturedVelFile {
  name: string;
  type: string;
  size: number;
  blob: Blob;
  kind: 'photo' | 'video';
  durationMs?: number;
  wasInterrupted?: boolean;
  interruptionReason?: VideoInterruptionReason;
}

export interface RecordingSizeBudget {
  accumulatedBytes: number;
  safeLimitBytes: number;
  hardLimitBytes: number;
  percentOfSafeLimit: number;
  shouldWarn: boolean;
  shouldStop: boolean;
}

export interface CameraErrorDescription {
  code: string;
  message: string;
  isPermissionError: boolean;
}

export const CAMERA_HARD_LIMIT_BYTES = MAX_VEL_FILE_BYTES; // 100 MB (velLocalStore)
export const CAMERA_VIDEO_SAFE_LIMIT_BYTES = 92 * 1024 * 1024; // 92 MB tope seguro antes de 100 MB
export const CAMERA_VIDEO_WARN_BYTES = 80 * 1024 * 1024; // 80 MB aviso previo
export const CAMERA_VIDEO_BITS_PER_SECOND = 1_800_000;
export const CAMERA_AUDIO_BITS_PER_SECOND = 96_000;
export const CAMERA_PHOTO_JPEG_QUALITY = 0.9;
export const CAMERA_VIDEO_TIMESLICE_MS = 1000;

export const PREFERRED_VIDEO_MIME_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm'
] as const;

export function selectSupportedVideoMimeType(
  isTypeSupportedFn?: (mimeType: string) => boolean
): string | null {
  const checker =
    isTypeSupportedFn ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);

  if (!checker) return null;

  for (const candidate of PREFERRED_VIDEO_MIME_TYPES) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // Ignorar errores puntuales de codecs no válidos en un navegador concreto
    }
  }
  return null;
}

export function normalizeBaseMimeType(mimeType: string | null | undefined, fallback: string): string {
  const raw = String(mimeType || '').split(';')[0].trim().toLowerCase();
  return raw || fallback;
}

export function extensionForMimeType(
  mimeType: string | null | undefined,
  fallbackKind: 'photo' | 'video'
): string {
  const base = normalizeBaseMimeType(mimeType, '');
  if (base === 'image/jpeg' || base === 'image/jpg') return 'jpg';
  if (base === 'image/webp') return 'webp';
  if (base === 'image/png') return 'png';
  if (base === 'video/mp4') return 'mp4';
  if (base === 'video/webm') return 'webm';
  if (base === 'video/quicktime') return 'mov';
  return fallbackKind === 'photo' ? 'jpg' : 'webm';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function buildCameraCaptureFilename(
  kind: 'photo' | 'video',
  mimeType: string | null | undefined,
  date: Date = new Date()
): string {
  const stamp = [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
    '-',
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds())
  ].join('');
  const ext = extensionForMimeType(mimeType, kind);
  const prefix = kind === 'photo' ? 'VEL-foto' : 'VEL-video';
  return `${prefix}-${stamp}.${ext}`;
}

export function evaluateRecordingSizeBudget(
  accumulatedBytes: number,
  safeLimitBytes = CAMERA_VIDEO_SAFE_LIMIT_BYTES,
  warnLimitBytes = CAMERA_VIDEO_WARN_BYTES
): RecordingSizeBudget {
  const safeBytes = Number.isFinite(accumulatedBytes) && accumulatedBytes > 0 ? accumulatedBytes : 0;
  const effectiveSafeLimit = Math.min(safeLimitBytes, CAMERA_HARD_LIMIT_BYTES);
  const percent =
    effectiveSafeLimit > 0
      ? Math.min(100, Math.round((safeBytes / effectiveSafeLimit) * 100))
      : 100;

  return {
    accumulatedBytes: safeBytes,
    safeLimitBytes: effectiveSafeLimit,
    hardLimitBytes: CAMERA_HARD_LIMIT_BYTES,
    percentOfSafeLimit: percent,
    shouldWarn: safeBytes >= warnLimitBytes,
    shouldStop: safeBytes >= effectiveSafeLimit
  };
}

export function assembleRecoveredVideoBlob(
  chunks: Blob[],
  preferredMimeType?: string | null
): { blob: Blob; mimeType: string } | null {
  const validChunks = chunks.filter((chunk) => chunk && chunk.size > 0);
  if (validChunks.length === 0) return null;

  const detectedChunkType = validChunks.find((chunk) => Boolean(chunk.type))?.type;
  const fullMime =
    (preferredMimeType && preferredMimeType.trim()) ||
    (detectedChunkType && detectedChunkType.trim()) ||
    'video/webm';
  const baseMime = normalizeBaseMimeType(fullMime, 'video/webm');

  const blob = new Blob(validChunks, { type: fullMime });
  if (blob.size <= 0) return null;

  return {
    blob,
    mimeType: baseMime
  };
}

export function formatCameraDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function buildPhotoConstraints(
  facingMode: CameraFacingMode,
  relaxed = false
): MediaStreamConstraints {
  return {
    video: relaxed
      ? { facingMode }
      : {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
    audio: false
  };
}

export function buildVideoConstraints(
  facingMode: CameraFacingMode,
  includeAudio: boolean,
  relaxed = false
): MediaStreamConstraints {
  return {
    video: relaxed
      ? { facingMode }
      : {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
    audio: includeAudio
  };
}

export function stopMediaStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignorar errores al detener pistas individuales
      }
    }
  } catch {
    // Ignorar errores de acceso a tracks
  }
}

export function describeCameraError(err: unknown): CameraErrorDescription {
  const name = String((err as any)?.name || '');
  const rawMessage = String((err as any)?.message || '');

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      code: name,
      isPermissionError: true,
      message:
        'Permiso de cámara denegado. Habilitá el permiso de cámara para este sitio en la configuración de Chrome y volvé a intentarlo.'
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: name,
      isPermissionError: false,
      message: 'No se detectó ninguna cámara disponible en este dispositivo.'
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: name,
      isPermissionError: false,
      message:
        'La cámara está siendo usada por otra aplicación o el sistema la bloqueó temporalmente. Cerrá la otra app e intentá de nuevo.'
    };
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: name,
      isPermissionError: false,
      message: 'La resolución o cámara solicitada no es compatible con este teléfono.'
    };
  }
  if (name === 'SecurityError') {
    return {
      code: name,
      isPermissionError: true,
      message: 'La cámara propia requiere una conexión segura (HTTPS).'
    };
  }

  return {
    code: name || 'CameraError',
    isPermissionError: false,
    message: rawMessage || 'No se pudo iniciar la cámara en este dispositivo.'
  };
}

export function describeInterruptionReason(reason?: VideoInterruptionReason): string {
  switch (reason) {
    case 'background_or_lock':
      return 'Android pausó la cámara al cambiar de aplicación o bloquear la pantalla. Recuperamos los fragmentos grabados para que no los pierdas.';
    case 'track_ended':
      return 'El sistema interrumpió la transmisión de la cámara durante la grabación. Recuperamos lo grabado hasta ese momento.';
    case 'size_limit':
      return 'La grabación se detuvo automáticamente al alcanzar el límite seguro de VEL (92 MB) para poder enviarse al CORE.';
    case 'recorder_error':
      return 'Ocurrió una interrupción en la grabadora del navegador. Recuperamos los fragmentos disponibles.';
    default:
      return 'La grabación se detuvo antes de tiempo, pero el vídeo quedó recuperado.';
  }
}
