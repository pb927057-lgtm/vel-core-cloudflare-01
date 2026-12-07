import {
  VelSharedInboxFile,
  VelSharedInboxStorageAdapter,
  velDb
} from '../db/db';
import { formatBytesHuman, MAX_VEL_FILE_BYTES } from '../db/velLocalStore';

export const MAX_SHARE_BATCH_TOTAL_BYTES = 150 * 1024 * 1024;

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
  addFiles(files: Array<{ name: string; type?: string; size: number; blob: Blob }>): Promise<{ saved: number; errors: string[] }>;
}

const inFlightEntryLocks = new Set<string>();
const recentlyCommittedEntryIds = new Set<string>();

export function resetShareTargetBridgeLocksForTests(): void {
  inFlightEntryLocks.clear();
  recentlyCommittedEntryIds.clear();
}

export function inferMimeTypeFromFilename(fileName: string, rawType?: string): string {
  const cleaned = String(rawType || '').trim();
  if (cleaned && cleaned !== 'application/octet-stream') return cleaned;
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
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  return cleaned || 'application/octet-stream';
}

export function normalizeSharedTextAndLink(input: { title?: string; text?: string; url?: string }): NormalizedSharedNote | null {
  const title = String(input.title || '').trim();
  const text = String(input.text || '').trim();
  const url = String(input.url || '').trim();
  if (!title && !text && !url) return null;
  const body = url && !text ? url : url && !text.includes(url) ? `${text}\n\n${url}` : text;
  return {
    title: title || (url && !text ? 'Enlace compartido' : 'Contenido compartido desde WhatsApp / Android'),
    textContent: body || title
  };
}

export function describeShareErrorCode(code: string | null): string | null {
  if (!code) return null;
  if (code === 'local_sw_required') {
    return 'No pudo recibirse el contenido porque VEL no tiene activo su Service Worker local. Abre VEL instalada en Android e inténtalo de nuevo; ningún dato se envió al servidor.';
  }
  if (code === 'local_receive_failed') {
    return 'No se pudo recibir el contenido en este teléfono. Comprueba el espacio disponible e inténtalo nuevamente.';
  }
  if (code === 'empty') return 'La aplicación de origen no entregó archivos ni texto utilizables.';
  return 'No se pudo completar la recepción del contenido compartido.';
}

export async function inspectPendingSharedInbox(
  storage: VelSharedInboxStorageAdapter = velDb
): Promise<PreparedSharedBatch | null> {
  const entries = await storage.getAllSharedInboxEntries();
  const entryIds: string[] = [];
  const notes: NormalizedSharedNote[] = [];
  const files: VelSharedInboxFile[] = [];
  const warnings: string[] = [];
  const noteKeys = new Set<string>();
  const fileKeys = new Set<string>();
  let totalBytes = 0;
  let receivedAt = 0;

  for (const entry of entries || []) {
    if (!entry?.id || inFlightEntryLocks.has(entry.id) || recentlyCommittedEntryIds.has(entry.id)) continue;
    entryIds.push(entry.id);
    receivedAt = Math.max(receivedAt, entry.receivedAt || 0);
    if (entry.errorMessage) warnings.push(entry.errorMessage);

    const note = normalizeSharedTextAndLink({title:entry.title,text:entry.text,url:entry.url});
    if (note) {
      const key = note.title + '\u0000' + note.textContent;
      if (!noteKeys.has(key)) { noteKeys.add(key); notes.push(note); }
    }

    for (const file of Array.isArray(entry.files) ? entry.files : []) {
      const name = String(file?.name || '').trim() || `archivo-${files.length+1}`;
      const size = Number.isFinite(file?.size) ? file.size : file?.blob?.size || 0;
      const type = inferMimeTypeFromFilename(name, file?.type || file?.blob?.type);
      if (!file?.blob || size <= 0) { warnings.push(`El archivo "${name}" está vacío y fue omitido.`); continue; }
      if (size > MAX_VEL_FILE_BYTES) { warnings.push(`El archivo "${name}" supera el límite de ${formatBytesHuman(MAX_VEL_FILE_BYTES)}.`); continue; }
      if (totalBytes + size > MAX_SHARE_BATCH_TOTAL_BYTES) { warnings.push(`El lote supera el límite de ${formatBytesHuman(MAX_SHARE_BATCH_TOTAL_BYTES)}.`); continue; }
      const key = `${name}:${size}:${type}`;
      if (fileKeys.has(key)) continue;
      fileKeys.add(key);
      totalBytes += size;
      files.push({name,type,size,blob:file.blob});
    }
  }
  if (!entryIds.length) return null;
  return {entryIds,notes,files,totalBytes,warnings,receivedAt:receivedAt || Date.now()};
}

export async function commitSharedInboxBatch(
  batch: PreparedSharedBatch,
  transferManager: ShareTransferTarget,
  storage: VelSharedInboxStorageAdapter = velDb
): Promise<{notesSaved:number;filesSaved:number;errors:string[]}> {
  const lockedIds = batch.entryIds.filter(id => !inFlightEntryLocks.has(id) && !recentlyCommittedEntryIds.has(id));
  if (!lockedIds.length) return {notesSaved:0,filesSaved:0,errors:[]};
  lockedIds.forEach(id => inFlightEntryLocks.add(id));
  const errors: string[] = [];
  let notesSaved = 0;
  let filesSaved = 0;
  try {
    for (const note of batch.notes) {
      try { await transferManager.addNote(note.title,note.textContent); notesSaved++; }
      catch (err:any) { errors.push(err?.message || `No se pudo enviar la nota "${note.title}".`); }
    }
    if (batch.files.length) {
      try {
        const result = await transferManager.addFiles(batch.files);
        filesSaved += result.saved;
        errors.push(...result.errors);
        if (result.errors.length > 0 || result.saved < batch.files.length) {
          errors.push('No se confirmó el envío de todos los archivos recibidos.');
        }
      } catch (err:any) {
        errors.push(err?.message || 'No se pudieron enviar los archivos recibidos.');
      }
    }

    // No borrar el contenido recibido si la transferencia falla: queda pendiente
    // para que el usuario decida reintentar o descartarlo. Nunca se reenvía solo.
    if (errors.length === 0) {
      lockedIds.forEach(id => recentlyCommittedEntryIds.add(id));
      await storage.deleteSharedInboxEntries(lockedIds);
    }
    return {notesSaved,filesSaved,errors};
  } finally {
    lockedIds.forEach(id => inFlightEntryLocks.delete(id));
  }
}

export async function discardSharedInboxBatch(
  batch: Pick<PreparedSharedBatch,'entryIds'>,
  storage: VelSharedInboxStorageAdapter = velDb
): Promise<number> {
  const ids = Array.isArray(batch?.entryIds) ? batch.entryIds : [];
  ids.forEach(id => recentlyCommittedEntryIds.add(id));
  return ids.length ? storage.deleteSharedInboxEntries(ids) : 0;
}
