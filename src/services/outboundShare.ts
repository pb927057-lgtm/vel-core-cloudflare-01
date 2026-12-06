import { VelVaultItemRecord } from '../contracts/velContracts';
import { inferMimeTypeFromFilename } from './shareTargetBridge';

export const OUTBOUND_SHARE_WARNING_TEXT =
  'Al compartir este contenido con otra aplicación, saldrá del entorno protegido E2EE de VEL.';

export interface NavigatorShareLike {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
}

export interface OutboundShareCapabilities {
  webShareSupported: boolean;
  canShareText: boolean;
  canEvaluateFiles: boolean;
}

export type OutboundShareResult =
  | { status: 'shared' }
  | { status: 'cancelled' }
  | { status: 'unsupported'; reason: string }
  | { status: 'failed'; error: string };

function getDefaultNavigator(): NavigatorShareLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator as NavigatorShareLike;
}

export function getOutboundShareCapabilities(
  nav: NavigatorShareLike | undefined = getDefaultNavigator()
): OutboundShareCapabilities {
  const webShareSupported = Boolean(nav && typeof nav.share === 'function');
  return {
    webShareSupported,
    canShareText: webShareSupported,
    canEvaluateFiles: webShareSupported && typeof nav?.canShare === 'function'
  };
}

export function sanitizeOutboundFilename(title: string, mimeType: string): string {
  const raw = String(title || '').trim();
  if (raw) {
    return raw.replace(/[/\\?%*:|"<>]/g, '_');
  }
  if (mimeType.startsWith('image/')) return 'imagen-vel.jpg';
  if (mimeType.startsWith('video/')) return 'video-vel.mp4';
  if (mimeType.startsWith('audio/')) return 'audio-vel.m4a';
  if (mimeType === 'application/pdf') return 'documento-vel.pdf';
  return 'archivo-vel';
}

export function buildOutboundShareFile(item: VelVaultItemRecord): File | null {
  if (!item.blob) return null;
  const mimeType = inferMimeTypeFromFilename(item.title, item.mimeType || item.blob.type);
  const fileName = sanitizeOutboundFilename(item.title, mimeType);
  if (typeof File === 'function') {
    return new File([item.blob], fileName, {
      type: mimeType,
      lastModified: item.createdAt || Date.now()
    });
  }
  return null;
}

export function extractFirstShareableUrl(text: string): string | undefined {
  const match = String(text || '').match(/https?:\/\/[^\s]+/i);
  return match ? match[0] : undefined;
}

export function canBrowserShareVaultItem(
  item: VelVaultItemRecord,
  nav: NavigatorShareLike | undefined = getDefaultNavigator()
): { supported: boolean; reason?: string } {
  if (!nav || typeof nav.share !== 'function') {
    return {
      supported: false,
      reason:
        'Este navegador no admite compartir directamente mediante Web Share API. Usa "Descargar en este teléfono" para guardarlo y enviarlo manualmente.'
    };
  }

  if (item.kind === 'note') {
    const text = (item.textContent || '').trim();
    const title = (item.title || '').trim();
    if (!text && !title) {
      return { supported: false, reason: 'La nota no contiene texto para compartir.' };
    }
    return { supported: true };
  }

  if (!item.blob) {
    return {
      supported: false,
      reason: 'El archivo aún no está disponible localmente en este dispositivo.'
    };
  }

  const file = buildOutboundShareFile(item);
  if (!file) {
    return {
      supported: false,
      reason:
        'Tu navegador no permite construir archivos para Web Share API. Usa "Descargar en este teléfono" como alternativa.'
    };
  }

  if (typeof nav.canShare !== 'function') {
    return {
      supported: false,
      reason:
        'Este navegador permite compartir texto, pero no confirma soporte para compartir archivos. Usa "Descargar en este teléfono" como alternativa.'
    };
  }

  try {
    const allowed = nav.canShare({ files: [file] });
    if (!allowed) {
      return {
        supported: false,
        reason:
          'Este navegador o formato de archivo no admite envío directo mediante Web Share. Usa "Descargar en este teléfono" como alternativa.'
      };
    }
    return { supported: true };
  } catch {
    return {
      supported: false,
      reason:
        'El navegador rechazó compartir este tipo de archivo directamente. Usa "Descargar en este teléfono" como alternativa.'
    };
  }
}

export async function shareVaultItemOutbound(
  item: VelVaultItemRecord,
  nav: NavigatorShareLike | undefined = getDefaultNavigator()
): Promise<OutboundShareResult> {
  const check = canBrowserShareVaultItem(item, nav);
  if (!check.supported || !nav?.share) {
    return {
      status: 'unsupported',
      reason:
        check.reason ||
        'Este navegador no admite compartir contenido directamente. Usa la descarga local.'
    };
  }

  try {
    if (item.kind === 'note') {
      const cleanText = (item.textContent || '').trim();
      const detectedUrl = extractFirstShareableUrl(cleanText);
      const shareData: ShareData = {
        title: item.title || 'Nota de VEL',
        text: cleanText || item.title || ''
      };
      if (detectedUrl && cleanText === detectedUrl) {
        shareData.url = detectedUrl;
      }
      await nav.share(shareData);
      return { status: 'shared' };
    }

    const file = buildOutboundShareFile(item);
    if (!file) {
      return {
        status: 'unsupported',
        reason: 'No se pudo preparar el archivo para compartir directamente.'
      };
    }

    await nav.share({
      title: item.title || file.name,
      files: [file]
    });
    return { status: 'shared' };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { status: 'cancelled' };
    }
    return {
      status: 'failed',
      error:
        err?.message ||
        'No se pudo abrir el menú compartir del dispositivo. Puedes usar "Descargar en este teléfono" como alternativa.'
    };
  }
}
