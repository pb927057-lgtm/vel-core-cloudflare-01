import {
  VelSharedInboxFile,
  VelSharedInboxRecord,
  VelSharedInboxStorageAdapter,
  velDb
} from '../db/db';
import { formatBytesHuman, MAX_VEL_FILE_BYTES } from '../db/velLocalStore';

export const MAX_SHARE_BATCH_TOTAL_BYTES = 150 * 1024 * 1024; // 150 MB por lote para proteger RAM móvil

export interface NormalizedSharedNote {
  title: string;
  textContent: string;
}

export interface PreparedSharedBatch {
  entryIds: string[];
  notes: NormalizedSharedNote[];
  files: VelSharedInboxFile[];
  totalBytes: number;
  warnings: string[];
  receivedAt: number;
}

export interface ShareTransferTarget {
  addNote(title: string, textContent: string): Promise<void>;
  addFiles(
    files: Array<{ name: string; type?: string; size: number; blob: Blob }>
  ): Promise<{ saved: number; errors: string[] }>;
}

const inFlightEntryLocks = new Set<string>();
const recentlyCommittedEntryIds = new Set<string>();

export function resetShareTargetBridgeLocksForTests(): void {
  inFlightEntryLocks.clear();
  recentlyCommittedEntryIds.clear();
}

export function inferMimeTypeFromFilename(fileName: string, rawType?: string): string {
  const cleaned = String(rawType || '').trim();
  if (cleaned && cleaned !== 'application/octet-stream') {
    return cleaned;
  }
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.opus')) return 'audio/opus';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.amr')) return 'audio/amr';
  if (lower.endsWith('.vcf')) return 'text/vcard';
  if (lower.endsWith('.txt')) return 'text/plain;charset=utf-8';
  if (lower.endsWith('.zip')) return 'application/zip';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
  if (lower.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return cleaned || 'application/octet-stream';
}

export function normalizeSharedTextAndLink(input: {
  title?: string;
  text?: string;
  url?: string;
}): NormalizedSharedNote | null {
  const cleanTitle = String(input.title || '').trim();
  const cleanText = String(input.text || '').trim();
  const cleanUrl = String(input.url || '').trim();

  if (!cleanTitle && !cleanText && !cleanUrl) {
    return null;
  }

  let body = cleanText;
  if (cleanUrl) {
    if (!body) {
      body = cleanUrl;
    } else if (!body.includes(cleanUrl)) {
      body = `${body}\n\n${cleanUrl}`;
    }
  }

  if (!body && cleanTitle) {
    body = cleanTitle;
  }

  const finalTitle =
    cleanTitle ||
    (cleanUrl && !cleanText
      ? 'Enlace compartido'
      : 'Contenido compartido desde WhatsApp / Android');

  return {
    title: finalTitle,
    textContent: body
  };
}

export function describeShareErrorCode(code: string | null): string | null {
  if (!code) return null;
  switch (code) {
    case 'local_sw_required':
      return 'No pudo recibirse el contenido porque el Service Worker local de VEL no estaba activo. Abre VEL instalada en Android (HTTPS) e inténtalo de nuevo; ningún dato se envió al servidor.';
    case 'local_receive_failed':
      return 'No se pudo guardar localmente en el teléfono el contenido compartido. Verifica el espacio disponible e inténtalo nuevamente.';
    case 'empty':
      return 'La aplicación de origen no entregó archivos ni texto utilizables para guardar en VEL.';
    default:
      return 'No se pudo completar la recepción local del contenido compartido.';
  }
}

export async function inspectPendingSharedInbox(
  storage: VelSharedInboxStorageAdapter = velDb
): Promise<PreparedSharedBatch | null> {
  const entries = await storage.getAllSharedInboxEntries();
  if (!entries || entries.length === 0) {
    return null;
  }

  const entryIds: string[] = [];
  const notes: NormalizedSharedNote[] = [];
  const files: VelSharedInboxFile[] = [];
  const warnings: string[] = [];
  const seenNoteSignatures = new Set<string>();
  const seenFileSignatures = new Set<string>();
  let totalBytes = 0;
  let latestReceivedAt = 0;

  for (const entry of entries) {
    if (!entry || !entry.id) continue;
    if (recentlyCommittedEntryIds.has(entry.id) || inFlightEntryLocks.has(entry.id)) {
      continue;
    }

    entryIds.push(entry.id);
    if ((entry.receivedAt || 0) > latestReceivedAt) {
      latestReceivedAt = entry.receivedAt || 0;
    }

    if (entry.errorMessage) {
      warnings.push(entry.errorMessage);
    }

    const normalizedNote = normalizeSharedTextAndLink({
      title: entry.title,
      text: entry.text,
      url: entry.url
    });

    if (normalizedNote) {
      const noteSig = `${normalizedNote.title}\u0000${normalizedNote.textContent}`;
      if (!seenNoteSignatures.has(noteSig)) {
        seenNoteSignatures.add(noteSig);
        notes.push(normalizedNote);
      }
    }

    const entryFiles = Array.isArray(entry.files) ? entry.files : [];
    for (const file of entryFiles) {
      const cleanName = String(file?.name || '').trim() || `archivo-${files.length + 1}`;
      const size = Number.isFinite(file?.size) ? file.size : file?.blob?.size || 0;
      const mimeType = inferMimeTypeFromFilename(cleanName, file?.type || file?.blob?.type);

      if (!file?.blob || size <= 0) {
        warnings.push(`El archivo "${cleanName}" está vacío y fue omitido.`);
        continue;
      }
      if (size > MAX_VEL_FILE_BYTES) {
        warnings.push(
          `El archivo "${cleanName}" (${formatBytesHuman(size)}) supera el límite de ${formatBytesHuman(MAX_VEL_FILE_BYTES)}.`
        );
        continue;
      }
      if (totalBytes + size > MAX_SHARE_BATCH_TOTAL_BYTES) {
        warnings.push(
          `El lote supera el límite seguro de ${formatBytesHuman(MAX_SHARE_BATCH_TOTAL_BYTES)} al llegar a "${cleanName}".`
        );
        continue;
      }

      const fileSig = `${cleanName}:${size}:${mimeType}`;
      if (seenFileSignatures.has(fileSig)) {
        continue;
      }
      seenFileSignatures.add(fileSig);
      totalBytes += size;
      files.push({
        name: cleanName,
        type: mimeType,
        size,
        blob: file.blob
      });
    }
  }

  if (entryIds.length === 0) {
    return null;
  }

  return {
    entryIds,
    notes,
    files,
    totalBytes,
    warnings,
    receivedAt: latestReceivedAt || Date.now()
  };
}

export async function commitSharedInboxBatch(
  batch: PreparedSharedBatch,
  transferManager: ShareTransferTarget,
  storage: VelSharedInboxStorageAdapter = velDb
): Promise<{ notesSaved: number; filesSaved: number; errors: string[] }> {
  const lockedIds: string[] = [];
  for (const id of batch.entryIds) {
    if (!inFlightEntryLocks.has(id) && !recentlyCommittedEntryIds.has(id)) {
      inFlightEntryLocks.add(id);
      lockedIds.push(id);
    }
  }

  if (lockedIds.length === 0) {
    return { notesSaved: 0, filesSaved: 0, errors: [] };
  }

  const errors: string[] = [...batch.warnings];
  let notesSaved = 0;
  let filesSaved = 0;

  try {
    // Limpieza previa y atómica en IndexedDB para evitar reingesta duplicada si el usuario recarga durante el envío
    await storage.deleteSharedInboxEntries(lockedIds);
    for (const id of lockedIds) {
      recentlyCommittedEntryIds.add(id);
    }

    for (const note of batch.notes) {
      try {
        await transferManager.addNote(note.title, note.textContent);
        notesSaved++;
      } catch (err: any) {
        errors.push(err?.message || `No se pudo guardar la nota "${note.title}".`);
      }
    }

    if (batch.files.length > 0) {
      const fileResult = await transferManager.addFiles(batch.files);
      filesSaved += fileResult.saved;
      if (fileResult.errors.length > 0) {
        errors.push(...fileResult.errors);
      }
    }

    return { notesSaved, filesSaved, errors };
  } finally {
    for (const id of lockedIds) {
      inFlightEntryLocks.delete(id);
    }
  }
}

export async function discardSharedInboxBatch(
  batch: Pick<PreparedSharedBatch, 'entryIds'>,
  storage: VelSharedInboxStorageAdapter = velDb
): Promise<number> {
  const ids = Array.isArray(batch?.entryIds) ? batch.entryIds : [];
  if (ids.length === 0) return 0;
  for (const id of ids) {
    recentlyCommittedEntryIds.add(id);
  }
  return storage.deleteSharedInboxEntries(ids);
}
