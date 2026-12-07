import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Mic,
  MicOff,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Video,
  X
} from 'lucide-react';
import { formatBytesHuman } from '../db/velLocalStore';
import {
  assembleRecoveredVideoBlob,
  buildCameraCaptureFilename,
  buildPhotoConstraints,
  buildVideoConstraints,
  CAMERA_AUDIO_BITS_PER_SECOND,
  CAMERA_PHOTO_JPEG_QUALITY,
  CAMERA_VIDEO_BITS_PER_SECOND,
  CAMERA_VIDEO_SAFE_LIMIT_BYTES,
  CAMERA_VIDEO_TIMESLICE_MS,
  CameraCaptureMode,
  CameraFacingMode,
  CapturedVelFile,
  describeCameraError,
  describeInterruptionReason,
  evaluateRecordingSizeBudget,
  formatCameraDuration,
  selectSupportedVideoMimeType,
  stopMediaStreamTracks,
  VideoInterruptionReason
} from '../services/cameraCapture';

export interface CameraConfirmSaveResult {
  saved: boolean;
  error?: string;
}

interface CameraCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onConfirmCapture: (file: CapturedVelFile) => Promise<CameraConfirmSaveResult>;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  open,
  onClose,
  onConfirmCapture
}) => {
  const [mode, setMode] = useState<CameraCaptureMode>('photo');
  const [facingMode, setFacingMode] = useState<CameraFacingMode>('environment');
  const [wantMicForVideo, setWantMicForVideo] = useState(true);
  const [hasActiveAudioTrack, setHasActiveAudioTrack] = useState(false);

  const [isInitializing, setIsInitializing] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState(0);
  const [recordingBytes, setRecordingBytes] = useState(0);

  const [captured, setCaptured] = useState<CapturedVelFile | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordedBytesRef = useRef(0);
  const recordingStartAtRef = useRef(0);
  const recordingMimeRef = useRef<string | null>(null);
  const interruptionReasonRef = useRef<VideoInterruptionReason | null>(null);
  const recorderStopRequestedRef = useRef(false);
  const recorderFinalizedRef = useRef(false);
  const stopFallbackTimerRef = useRef<number | null>(null);
  const trackEndedCleanupRef = useRef<(() => void) | null>(null);
  const preserveCapturedOnCloseRef = useRef(false);
  const wakeLockRef = useRef<any>(null);
  const requestIdRef = useRef(0);
  const isMountedRef = useRef(true);

  const releaseWakeLock = useCallback(async () => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    if (sentinel && typeof sentinel.release === 'function') {
      try {
        await sentinel.release();
      } catch {
        // Ignorar errores al liberar WakeLock
      }
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    try {
      const nav = navigator as any;
      if (nav?.wakeLock && typeof nav.wakeLock.request === 'function' && !wakeLockRef.current) {
        const sentinel = await nav.wakeLock.request('screen');
        wakeLockRef.current = sentinel;
      }
    } catch {
      // WakeLock es opcional en Android/Chrome
    }
  }, []);

  const cleanupLiveStream = useCallback(() => {
    stopMediaStreamTracks(streamRef.current);
    streamRef.current = null;
    setHasActiveAudioTrack(false);
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // Ignorar
      }
    }
  }, []);

  const clearStopFallbackTimer = useCallback(() => {
    if (stopFallbackTimerRef.current !== null) {
      window.clearTimeout(stopFallbackTimerRef.current);
      stopFallbackTimerRef.current = null;
    }
  }, []);

  const clearTrackEndedListeners = useCallback(() => {
    if (trackEndedCleanupRef.current) {
      try {
        trackEndedCleanupRef.current();
      } catch {
        // Ignorar errores al remover listeners de pista
      }
      trackEndedCleanupRef.current = null;
    }
  }, []);

  const finalizeRecoveredOrStoppedVideo = useCallback(
    (interruptionReason: VideoInterruptionReason | null) => {
      if (recorderFinalizedRef.current) return;
      recorderFinalizedRef.current = true;
      recorderStopRequestedRef.current = false;
      clearStopFallbackTimer();
      clearTrackEndedListeners();

      const durationMs =
        recordingStartAtRef.current > 0 ? Date.now() - recordingStartAtRef.current : 0;
      const recovered = assembleRecoveredVideoBlob(
        recordedChunksRef.current,
        recordingMimeRef.current
      );

      mediaRecorderRef.current = null;
      recordedChunksRef.current = [];
      recordedBytesRef.current = 0;
      recordingStartAtRef.current = 0;
      interruptionReasonRef.current = null;

      // Liberar cámara/micrófono y WakeLock siempre tras completar la recepción de fragmentos
      cleanupLiveStream();
      void releaseWakeLock();

      if (!isMountedRef.current) return;
      setIsRecording(false);
      setRecordingMs(0);
      setRecordingBytes(0);

      if (!recovered) {
        preserveCapturedOnCloseRef.current = false;
        setCaptured(null);
        setSaveError(null);
        if (interruptionReason === 'recorder_error') {
          setCameraError(
            'La grabadora del navegador informó un error y no entregó fragmentos de vídeo válidos.'
          );
        } else if (interruptionReason) {
          setCameraNotice(
            'La grabación se interrumpió antes de recibir fragmentos de vídeo válidos. Podés volver a intentarlo.'
          );
        } else {
          setCameraNotice(
            'No se recibieron fragmentos de vídeo válidos en esa grabación. Intentá grabar al menos un segundo.'
          );
        }
        return;
      }

      if (recovered.blob.size > CAMERA_VIDEO_SAFE_LIMIT_BYTES && !interruptionReason) {
        setCameraNotice(
          'El vídeo alcanzó el límite máximo permitido y no se pudo superar los 100 MB.'
        );
      }

      const file: CapturedVelFile = {
        name: buildCameraCaptureFilename('video', recovered.mimeType),
        type: recovered.mimeType,
        size: recovered.blob.size,
        blob: recovered.blob,
        kind: 'video',
        durationMs,
        wasInterrupted: Boolean(interruptionReason),
        interruptionReason: interruptionReason ?? undefined
      };

      setCameraError(null);
      setSaveError(null);
      setCaptured(file);
    },
    [cleanupLiveStream, clearStopFallbackTimer, clearTrackEndedListeners, releaseWakeLock]
  );

  const scheduleStopFallbackIfNeeded = useCallback(
    (
      recorder: MediaRecorder,
      fallbackReason: VideoInterruptionReason | null,
      refresh = false
    ) => {
      if (recorderFinalizedRef.current || mediaRecorderRef.current !== recorder) return;
      if (stopFallbackTimerRef.current !== null) {
        if (!refresh) return;
        window.clearTimeout(stopFallbackTimerRef.current);
        stopFallbackTimerRef.current = null;
      }
      // Respaldo controlado por si MediaRecorder pasa a 'inactive' sin emitir 'onstop'.
      // Se cancela al recibir 'onstop' y se renueva si siguen llegando fragmentos 'dataavailable'.
      stopFallbackTimerRef.current = window.setTimeout(() => {
        stopFallbackTimerRef.current = null;
        if (!recorderFinalizedRef.current && mediaRecorderRef.current === recorder) {
          finalizeRecoveredOrStoppedVideo(interruptionReasonRef.current ?? fallbackReason);
        }
      }, 1200);
    },
    [finalizeRecoveredOrStoppedVideo]
  );

  const stopRecording = useCallback(
    (interruptionReason: VideoInterruptionReason | null = null) => {
      const recorder = mediaRecorderRef.current;

      if (!recorder || recorderFinalizedRef.current) {
        if (interruptionReason && !interruptionReasonRef.current) {
          interruptionReasonRef.current = interruptionReason;
        }
        if (!recorderFinalizedRef.current && recordedChunksRef.current.length > 0) {
          finalizeRecoveredOrStoppedVideo(interruptionReasonRef.current);
        } else {
          recorderStopRequestedRef.current = false;
          clearStopFallbackTimer();
          clearTrackEndedListeners();
          setIsRecording(false);
          void releaseWakeLock();
        }
        return;
      }

      // Si ya solicitamos stop() o ya estamos esperando onstop/respaldo sobre esta instancia,
      // no volver a invocar stop() ni sobreescribir una detención ya iniciada.
      if (recorderStopRequestedRef.current) {
        return;
      }

      if (interruptionReason && !interruptionReasonRef.current) {
        interruptionReasonRef.current = interruptionReason;
      }

      recorderStopRequestedRef.current = true;

      if (recorder.state === 'inactive') {
        // El navegador detuvo MediaRecorder internamente: esperar su evento 'stop' nativo
        // tras el último 'dataavailable' o finalizar mediante respaldo si no llegara 'onstop'.
        scheduleStopFallbackIfNeeded(
          recorder,
          interruptionReasonRef.current ?? 'recorder_error'
        );
        return;
      }

      try {
        recorder.stop();
        // Respaldo controlado para toda detención solicitada por si el navegador omite 'onstop'
        scheduleStopFallbackIfNeeded(recorder, interruptionReasonRef.current);
      } catch {
        // No finalizar prematuramente: registrar motivo si no había otro y esperar posibles
        // fragmentos dataavailable / evento onstop mediante el respaldo controlado existente.
        if (!interruptionReasonRef.current) {
          interruptionReasonRef.current = 'recorder_error';
        }
        scheduleStopFallbackIfNeeded(recorder, interruptionReasonRef.current);
      }
    },
    [
      clearStopFallbackTimer,
      clearTrackEndedListeners,
      finalizeRecoveredOrStoppedVideo,
      releaseWakeLock,
      scheduleStopFallbackIfNeeded
    ]
  );

  const startLiveCamera = useCallback(
    async (
      targetMode: CameraCaptureMode,
      targetFacing: CameraFacingMode,
      includeAudio: boolean
    ) => {
      const reqId = ++requestIdRef.current;
      cleanupLiveStream();
      setIsInitializing(true);
      setCameraError(null);

      if (!navigator?.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setIsInitializing(false);
        setCameraError(
          'Este navegador no permite acceso directo a la cámara propia (revisá que estés usando HTTPS en Chrome).'
        );
        return;
      }

      const acquireStream = async (): Promise<{
        stream: MediaStream;
        audioFallbackNotice: string | null;
      }> => {
        if (targetMode === 'photo') {
          // Nunca solicitar micrófono para fotografías
          try {
            const s = await navigator.mediaDevices.getUserMedia(
              buildPhotoConstraints(targetFacing, false)
            );
            return { stream: s, audioFallbackNotice: null };
          } catch (err: any) {
            if (
              err?.name === 'OverconstrainedError' ||
              err?.name === 'ConstraintNotSatisfiedError'
            ) {
              const s = await navigator.mediaDevices.getUserMedia(
                buildPhotoConstraints(targetFacing, true)
              );
              return { stream: s, audioFallbackNotice: null };
            }
            throw err;
          }
        }

        // Modo vídeo: micrófono opcional
        if (includeAudio) {
          try {
            const s = await navigator.mediaDevices.getUserMedia(
              buildVideoConstraints(targetFacing, true, false)
            );
            return { stream: s, audioFallbackNotice: null };
          } catch (err: any) {
            // Reintentar con video relajado + audio o sin audio si micrófono falló/fue denegado
            if (
              err?.name === 'NotAllowedError' ||
              err?.name === 'PermissionDeniedError' ||
              err?.name === 'NotFoundError' ||
              err?.name === 'NotReadableError' ||
              err?.name === 'OverconstrainedError' ||
              err?.name === 'ConstraintNotSatisfiedError'
            ) {
              try {
                const videoOnly = await navigator.mediaDevices.getUserMedia(
                  buildVideoConstraints(targetFacing, false, false)
                );
                return {
                  stream: videoOnly,
                  audioFallbackNotice:
                    'Micrófono no disponible o sin permiso: podés grabar vídeo sin audio.'
                };
              } catch (videoOnlyErr: any) {
                if (
                  videoOnlyErr?.name === 'OverconstrainedError' ||
                  videoOnlyErr?.name === 'ConstraintNotSatisfiedError'
                ) {
                  const relaxedVideoOnly = await navigator.mediaDevices.getUserMedia(
                    buildVideoConstraints(targetFacing, false, true)
                  );
                  return {
                    stream: relaxedVideoOnly,
                    audioFallbackNotice:
                      'Micrófono no disponible o sin permiso: podés grabar vídeo sin audio.'
                  };
                }
                throw videoOnlyErr;
              }
            }
            throw err;
          }
        }

        try {
          const s = await navigator.mediaDevices.getUserMedia(
            buildVideoConstraints(targetFacing, false, false)
          );
          return { stream: s, audioFallbackNotice: null };
        } catch (err: any) {
          if (
            err?.name === 'OverconstrainedError' ||
            err?.name === 'ConstraintNotSatisfiedError'
          ) {
            const s = await navigator.mediaDevices.getUserMedia(
              buildVideoConstraints(targetFacing, false, true)
            );
            return { stream: s, audioFallbackNotice: null };
          }
          throw err;
        }
      };

      try {
        const { stream, audioFallbackNotice } = await acquireStream();

        // Si el modal se cerró o cambió de parámetros mientras esperábamos permisos
        if (!isMountedRef.current || reqId !== requestIdRef.current) {
          stopMediaStreamTracks(stream);
          return;
        }

        streamRef.current = stream;
        setHasActiveAudioTrack(stream.getAudioTracks().length > 0);
        if (audioFallbackNotice) {
          setCameraNotice(audioFallbackNotice);
        }

        const videoEl = videoRef.current;
        if (videoEl) {
          videoEl.srcObject = stream;
          try {
            await videoEl.play();
          } catch {
            // Algunas versiones de Chrome resuelven reproducción en loadedmetadata
          }
        }
      } catch (err) {
        if (!isMountedRef.current || reqId !== requestIdRef.current) return;
        const described = describeCameraError(err);
        setCameraError(described.message);
      } finally {
        if (isMountedRef.current && reqId === requestIdRef.current) {
          setIsInitializing(false);
        }
      }
    },
    [cleanupLiveStream]
  );

  // Gestión de objectURL para vista previa de foto/vídeo capturado
  useEffect(() => {
    if (!captured) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(captured.blob);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [captured]);

  // Seguimiento de montaje
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Apertura/cierre e inicio de cámara
  useEffect(() => {
    if (!open) {
      requestIdRef.current++;
      const hasPendingRecording =
        Boolean(mediaRecorderRef.current && !recorderFinalizedRef.current) ||
        recorderStopRequestedRef.current;

      if (hasPendingRecording) {
        // Cierre externo con grabación en curso o pendiente de finalización:
        // conservar manejadores, recordedChunksRef, pistas y temporizador de respaldo
        // para completar vía 'onstop' o respaldo y preservar la vista previa recuperada.
        preserveCapturedOnCloseRef.current = true;
        stopRecording('background_or_lock');
        return;
      }

      if (preserveCapturedOnCloseRef.current) {
        // Conservar la vista previa ya recuperada tras un cierre externo mientras finalizaba.
        return;
      }

      clearStopFallbackTimer();
      clearTrackEndedListeners();
      mediaRecorderRef.current = null;
      recordedChunksRef.current = [];
      recordedBytesRef.current = 0;
      interruptionReasonRef.current = null;
      recorderStopRequestedRef.current = false;
      recorderFinalizedRef.current = false;
      cleanupLiveStream();
      void releaseWakeLock();
      setIsRecording(false);
      setRecordingMs(0);
      setRecordingBytes(0);
      setCaptured(null);
      setCameraError(null);
      setCameraNotice(null);
      setSaveError(null);
      setIsSaving(false);
      return;
    }

    if (!captured) {
      void startLiveCamera(mode, facingMode, mode === 'video' ? wantMicForVideo : false);
    }
  }, [
    open,
    mode,
    facingMode,
    wantMicForVideo,
    captured,
    startLiveCamera,
    stopRecording,
    cleanupLiveStream,
    clearStopFallbackTimer,
    clearTrackEndedListeners,
    releaseWakeLock
  ]);

  // Limpieza garantizada si el componente se desmonta abruptamente
  useEffect(() => {
    return () => {
      clearStopFallbackTimer();
      clearTrackEndedListeners();
      cleanupLiveStream();
      void releaseWakeLock();
    };
  }, [cleanupLiveStream, clearStopFallbackTimer, clearTrackEndedListeners, releaseWakeLock]);

  // Contador de tiempo durante la grabación
  useEffect(() => {
    if (!isRecording) return;
    const timer = window.setInterval(() => {
      if (recordingStartAtRef.current > 0) {
        setRecordingMs(Date.now() - recordingStartAtRef.current);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  // Protección ante cambio de app / bloqueo de pantalla en Chrome Android
  useEffect(() => {
    if (!open) return;

    const handleBackgroundInterruption = () => {
      const recorder = mediaRecorderRef.current;
      if (recorder && !recorderFinalizedRef.current) {
        // Aunque MediaRecorder ya esté en 'inactive', puede tener pendiente el último
        // dataavailable u onstop; delegar en stopRecording para esperar o usar respaldo
        // sin liberar las pistas ni truncar fragmentos antes de finalizar.
        stopRecording('background_or_lock');
        return;
      }
      if (!recorderStopRequestedRef.current && !captured) {
        requestIdRef.current++;
        cleanupLiveStream();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleBackgroundInterruption();
      } else if (
        document.visibilityState === 'visible' &&
        open &&
        !captured &&
        !isRecording &&
        !recorderStopRequestedRef.current &&
        !mediaRecorderRef.current &&
        !streamRef.current
      ) {
        void startLiveCamera(mode, facingMode, mode === 'video' ? wantMicForVideo : false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handleBackgroundInterruption);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handleBackgroundInterruption);
    };
  }, [
    open,
    captured,
    isRecording,
    mode,
    facingMode,
    wantMicForVideo,
    stopRecording,
    cleanupLiveStream,
    startLiveCamera
  ]);

  if (!open) return null;

  const handleCloseModal = () => {
    // Si está grabando o finalizando la detención, esperar la vista previa para evitar descarte silencioso
    if (isRecording || recorderStopRequestedRef.current || (mediaRecorderRef.current && !recorderFinalizedRef.current)) {
      stopRecording(null);
      return;
    }
    preserveCapturedOnCloseRef.current = false;
    setCaptured(null);
    setSaveError(null);
    requestIdRef.current++;
    clearStopFallbackTimer();
    clearTrackEndedListeners();
    cleanupLiveStream();
    void releaseWakeLock();
    onClose();
  };

  const handleCapturePhoto = () => {
    const videoEl = videoRef.current;
    if (!videoEl || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) {
      setCameraNotice('La imagen de la cámara todavía se está estabilizando. Intentá de nuevo.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCameraError('No se pudo inicializar el lienzo para capturar la fotografía.');
      return;
    }

    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        if (!isMountedRef.current) return;
        if (!blob || blob.size <= 0) {
          setCameraError('No se pudo generar la fotografía en memoria.');
          return;
        }
        const mime = blob.type || 'image/jpeg';
        const file: CapturedVelFile = {
          name: buildCameraCaptureFilename('photo', mime),
          type: mime,
          size: blob.size,
          blob,
          kind: 'photo'
        };
        cleanupLiveStream();
        setSaveError(null);
        setCaptured(file);
      },
      'image/jpeg',
      CAMERA_PHOTO_JPEG_QUALITY
    );
  };

  const handleStartVideoRecording = () => {
    const stream = streamRef.current;
    if (!stream) {
      setCameraError('No hay una cámara activa para iniciar la grabación.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setCameraError('Este navegador no soporta grabación directa de vídeo (MediaRecorder).');
      return;
    }

    clearStopFallbackTimer();
    clearTrackEndedListeners();
    setCameraNotice(null);
    setCameraError(null);
    setSaveError(null);
    recordedChunksRef.current = [];
    recordedBytesRef.current = 0;
    interruptionReasonRef.current = null;
    recorderStopRequestedRef.current = false;
    recorderFinalizedRef.current = false;

    const selectedMime = selectSupportedVideoMimeType();
    let recorder: MediaRecorder;
    try {
      const options: MediaRecorderOptions = {
        videoBitsPerSecond: CAMERA_VIDEO_BITS_PER_SECOND,
        ...(stream.getAudioTracks().length > 0
          ? { audioBitsPerSecond: CAMERA_AUDIO_BITS_PER_SECOND }
          : {}),
        ...(selectedMime ? { mimeType: selectedMime } : {})
      };
      recorder = new MediaRecorder(stream, options);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch (err) {
        setCameraError(describeCameraError(err).message);
        return;
      }
    }

    recordingMimeRef.current = recorder.mimeType || selectedMime || 'video/webm';
    mediaRecorderRef.current = recorder;
    recordingStartAtRef.current = Date.now();
    setRecordingMs(0);
    setRecordingBytes(0);
    setIsRecording(true);
    void acquireWakeLock();

    // Detectar si Android corta una pista de vídeo durante la grabación
    const videoTracks = stream.getVideoTracks();
    const onTrackEnded = () => {
      if (mediaRecorderRef.current !== recorder || recorderFinalizedRef.current) return;
      stopRecording('track_ended');
    };
    for (const track of videoTracks) {
      track.addEventListener('ended', onTrackEnded, { once: true });
    }
    trackEndedCleanupRef.current = () => {
      for (const track of videoTracks) {
        track.removeEventListener('ended', onTrackEnded);
      }
    };

    recorder.ondataavailable = (event: BlobEvent) => {
      if (mediaRecorderRef.current !== recorder || recorderFinalizedRef.current) return;
      if (event.data && event.data.size > 0) {
        recordedChunksRef.current.push(event.data);
        recordedBytesRef.current += event.data.size;
        if (isMountedRef.current) {
          setRecordingBytes(recordedBytesRef.current);
        }
        const budget = evaluateRecordingSizeBudget(recordedBytesRef.current);
        if (budget.shouldStop && recorder.state === 'recording' && !recorderStopRequestedRef.current) {
          stopRecording('size_limit');
          return;
        }
      }
      // Si ya estamos en proceso de detención, renovar la ventana del respaldo para no cortar
      // fragmentos tardíos antes de que llegue 'onstop'.
      if (recorderStopRequestedRef.current || recorder.state === 'inactive') {
        scheduleStopFallbackIfNeeded(recorder, interruptionReasonRef.current, true);
      }
    };

    recorder.onerror = () => {
      if (mediaRecorderRef.current !== recorder || recorderFinalizedRef.current) return;
      if (!interruptionReasonRef.current) {
        interruptionReasonRef.current = 'recorder_error';
      }
      if (!recorderStopRequestedRef.current) {
        stopRecording('recorder_error');
      } else {
        scheduleStopFallbackIfNeeded(recorder, interruptionReasonRef.current);
      }
    };

    recorder.onstop = () => {
      clearTrackEndedListeners();
      if (mediaRecorderRef.current !== recorder) return;
      finalizeRecoveredOrStoppedVideo(interruptionReasonRef.current);
    };

    try {
      recorder.start(CAMERA_VIDEO_TIMESLICE_MS);
    } catch (err) {
      clearTrackEndedListeners();
      clearStopFallbackTimer();
      mediaRecorderRef.current = null;
      recorderStopRequestedRef.current = false;
      setIsRecording(false);
      void releaseWakeLock();
      setCameraError(describeCameraError(err).message);
    }
  };

  const handleRetake = () => {
    preserveCapturedOnCloseRef.current = false;
    setCaptured(null);
    setCameraNotice(null);
    setCameraError(null);
    setSaveError(null);
  };

  const handleConfirmAndSend = async () => {
    if (!captured || isSaving) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      const result = await onConfirmCapture(captured);
      if (!isMountedRef.current) return;
      if (!result || result.saved !== true) {
        setSaveError(
          result?.error ||
            'No se pudo enviar la captura a VEL CORE. Podés volver a intentarlo mientras esta pantalla siga abierta.'
        );
        return;
      }
      preserveCapturedOnCloseRef.current = false;
      setCaptured(null);
      cleanupLiveStream();
      void releaseWakeLock();
      onClose();
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setSaveError(
        err?.message ||
          'Ocurrió un error al enviar la captura a VEL CORE. Podés volver a intentarlo mientras esta pantalla siga abierta.'
      );
    } finally {
      if (isMountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const sizeBudget = evaluateRecordingSizeBudget(recordingBytes);

  return (
    <div
      className="fixed inset-0 z-[95] bg-black/90 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={() => {
        if (!isRecording && !recorderStopRequestedRef.current && !captured && !isSaving) {
          handleCloseModal();
        }
      }}
    >
      <div
        className="w-full sm:max-w-lg bg-[#0B1220] border-t sm:border border-[#22324C] rounded-t-3xl sm:rounded-3xl h-[92dvh] sm:h-auto sm:max-h-[92dvh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabecera */}
        <div className="px-4 py-3 bg-[#111C2E] border-b border-[#22324C] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#00CFE8]/15 border border-[#00CFE8]/35 flex items-center justify-center text-[#00CFE8] shrink-0">
              <Camera className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-white truncate">Cámara VEL</h3>
              <p className="text-[11px] text-[#94A3B8] truncate">
                Captura temporal en memoria; se enviará a CORE sin guardarse en MÓVIL, galería ni DCIM
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloseModal}
            disabled={isSaving}
            className="min-w-[44px] min-h-[44px] rounded-xl text-[#94A3B8] hover:text-white hover:bg-[#18263E] flex items-center justify-center cursor-pointer shrink-0"
            aria-label="Cerrar cámara"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Contenido principal: vista previa capturada O visor en vivo */}
        <div className="flex-1 flex flex-col justify-between overflow-y-auto p-4 gap-3">
          {captured && previewUrl ? (
            <>
              <div className="space-y-3 flex-1 flex flex-col justify-center">
                {captured.wasInterrupted && (
                  <div className="p-3 rounded-2xl bg-[#F59E0B]/10 border border-[#F59E0B]/40 flex items-start gap-2.5 text-xs text-[#FDE68A]">
                    <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold text-white">Vídeo recuperado tras interrupción</p>
                      <p>{describeInterruptionReason(captured.interruptionReason)}</p>
                    </div>
                  </div>
                )}

                <div className="rounded-2xl overflow-hidden bg-black border border-[#22324C] flex items-center justify-center max-h-[54dvh]">
                  {captured.kind === 'photo' ? (
                    <img
                      src={previewUrl}
                      alt={captured.name}
                      className="max-h-[54dvh] w-auto object-contain"
                    />
                  ) : (
                    <video
                      src={previewUrl}
                      controls
                      playsInline
                      className="w-full max-h-[54dvh] bg-black"
                    />
                  )}
                </div>

                <div className="px-3 py-2.5 rounded-2xl bg-[#111C2E] border border-[#22324C] flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold text-white truncate">{captured.name}</p>
                    <p className="text-[#94A3B8]">
                      {formatBytesHuman(captured.size)}
                      {captured.durationMs ? ` · ${formatCameraDuration(captured.durationMs)}` : ''}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#10B981]/15 border border-[#10B981]/30 text-[#6EE7B7] font-semibold shrink-0">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Solo VEL
                  </span>
                </div>
              </div>

              {saveError && (
                <div className="p-3 rounded-2xl bg-[#EF4444]/15 border border-[#EF4444]/45 flex items-start gap-2.5 text-xs text-[#FECACA]">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold text-white">No se pudo enviar al CORE</p>
                    <p>{saveError}</p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleRetake}
                  disabled={isSaving}
                  className="min-h-[48px] px-4 rounded-2xl bg-[#111C2E] hover:bg-[#18263E] border border-[#22324C] text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>{captured.wasInterrupted ? 'Descartar' : 'Repetir'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleConfirmAndSend()}
                  disabled={isSaving}
                  className="min-h-[48px] px-4 rounded-2xl bg-[#10B981] hover:bg-[#059669] text-[#0B1220] font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>
                    {isSaving
                      ? 'Enviando...'
                      : saveError
                      ? 'Reintentar envío'
                      : 'Enviar al CORE'}
                  </span>
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Selector de modo Foto / Vídeo */}
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex p-1 rounded-2xl bg-[#111C2E] border border-[#22324C]">
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => {
                      setCameraNotice(null);
                      setMode('photo');
                    }}
                    className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                      mode === 'photo'
                        ? 'bg-[#00CFE8] text-[#0B1220]'
                        : 'text-[#94A3B8] hover:text-white disabled:opacity-50'
                    }`}
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Foto</span>
                  </button>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => {
                      setCameraNotice(null);
                      setMode('video');
                    }}
                    className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                      mode === 'video'
                        ? 'bg-[#00CFE8] text-[#0B1220]'
                        : 'text-[#94A3B8] hover:text-white disabled:opacity-50'
                    }`}
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span>Vídeo</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  {mode === 'video' && (
                    <button
                      type="button"
                      disabled={isRecording}
                      onClick={() => setWantMicForVideo((v) => !v)}
                      title={wantMicForVideo ? 'Desactivar micrófono' : 'Activar micrófono'}
                      className={`min-h-[38px] px-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                        wantMicForVideo && hasActiveAudioTrack
                          ? 'bg-[#111C2E] border-[#10B981]/40 text-[#6EE7B7]'
                          : 'bg-[#111C2E] border-[#22324C] text-[#94A3B8]'
                      }`}
                    >
                      {wantMicForVideo && hasActiveAudioTrack ? (
                        <Mic className="w-3.5 h-3.5" />
                      ) : (
                        <MicOff className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {wantMicForVideo && hasActiveAudioTrack ? 'Audio' : 'Sin audio'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isRecording || isInitializing}
                    onClick={() =>
                      setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
                    }
                    className="min-h-[38px] px-3 rounded-xl bg-[#111C2E] hover:bg-[#18263E] border border-[#22324C] text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#00CFE8]" />
                    <span>{facingMode === 'environment' ? 'Trasera' : 'Frontal'}</span>
                  </button>
                </div>
              </div>

              {/* Visor de cámara */}
              <div className="relative flex-1 min-h-[260px] rounded-2xl overflow-hidden bg-black border border-[#22324C] flex items-center justify-center">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full max-h-[54dvh] object-cover ${
                    facingMode === 'user' ? 'scale-x-[-1]' : ''
                  }`}
                />

                {isInitializing && (
                  <div className="absolute inset-0 bg-[#0B1220]/80 flex flex-col items-center justify-center gap-2 text-xs text-[#94A3B8]">
                    <RefreshCw className="w-6 h-6 text-[#00CFE8] animate-spin" />
                    <span>Iniciando cámara...</span>
                  </div>
                )}

                {cameraError && (
                  <div className="absolute inset-0 bg-[#0B1220]/95 p-5 flex flex-col items-center justify-center text-center gap-3">
                    <AlertTriangle className="w-8 h-8 text-[#F59E0B]" />
                    <p className="text-sm font-bold text-white">No pudimos abrir la cámara</p>
                    <p className="text-xs text-[#CBD5E1] max-w-xs">{cameraError}</p>
                    <button
                      type="button"
                      onClick={() =>
                        void startLiveCamera(
                          mode,
                          facingMode,
                          mode === 'video' ? wantMicForVideo : false
                        )
                      }
                      className="min-h-[42px] px-4 rounded-xl bg-[#00CFE8] text-[#0B1220] font-bold text-xs cursor-pointer"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {isRecording && (
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none">
                    <div className="px-3 py-1.5 rounded-xl bg-black/75 border border-[#EF4444]/60 flex items-center gap-2 text-xs font-bold text-white">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#EF4444] animate-pulse" />
                      <span>{formatCameraDuration(recordingMs)}</span>
                    </div>
                    <div
                      className={`px-3 py-1.5 rounded-xl bg-black/75 border text-xs font-bold ${
                        sizeBudget.shouldWarn
                          ? 'border-[#F59E0B] text-[#FDE68A]'
                          : 'border-[#22324C] text-[#E2E8F0]'
                      }`}
                    >
                      {formatBytesHuman(sizeBudget.accumulatedBytes)} /{' '}
                      {formatBytesHuman(sizeBudget.safeLimitBytes)}
                    </div>
                  </div>
                )}
              </div>

              {cameraNotice && (
                <div className="px-3 py-2 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 text-[11px] text-[#FDE68A]">
                  {cameraNotice}
                </div>
              )}

              {isRecording && sizeBudget.shouldWarn && (
                <div className="px-3 py-2 rounded-xl bg-[#F59E0B]/15 border border-[#F59E0B]/45 text-[11px] text-[#FDE68A]">
                  Cerca del límite seguro ({sizeBudget.percentOfSafeLimit}%). Al llegar a 92 MB la
                  grabación se detendrá automáticamente para enviarse a VEL CORE.
                </div>
              )}

              {/* Controles de captura */}
              <div className="pt-1 flex flex-col items-center gap-2">
                {mode === 'photo' ? (
                  <button
                    type="button"
                    disabled={isInitializing || Boolean(cameraError)}
                    onClick={handleCapturePhoto}
                    className="w-full min-h-[52px] rounded-2xl bg-[#00CFE8] hover:bg-[#00b8ce] disabled:opacity-40 text-[#0B1220] font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99]"
                  >
                    <Camera className="w-5 h-5" />
                    <span>Tomar fotografía</span>
                  </button>
                ) : !isRecording ? (
                  <button
                    type="button"
                    disabled={isInitializing || Boolean(cameraError)}
                    onClick={handleStartVideoRecording}
                    className="w-full min-h-[52px] rounded-2xl bg-[#EF4444] hover:bg-[#dc2626] disabled:opacity-40 text-white font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99]"
                  >
                    <Video className="w-5 h-5" />
                    <span>Iniciar grabación</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => stopRecording(null)}
                    className="w-full min-h-[52px] rounded-2xl bg-[#EF4444] hover:bg-[#dc2626] text-white font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99]"
                  >
                    <Square className="w-4 h-4 fill-current" />
                    <span>Detener grabación ({formatCameraDuration(recordingMs)})</span>
                  </button>
                )}

                <p className="text-[11px] text-[#94A3B8] text-center">
                  {mode === 'photo'
                    ? 'La foto permanece en memoria hasta enviarse a CORE; no se guarda en MÓVIL ni en tu galería.'
                    : 'Límite seguro de 92 MB por vídeo. El vídeo permanece en memoria hasta enviarse a CORE.'}
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
