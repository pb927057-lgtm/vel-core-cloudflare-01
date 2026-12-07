/**
 * Utilidad de tipos MIME para compartir contenido desde VEL.
 *
 * El antiguo Web Share Target persistía archivos recibidos en IndexedDB.
 * Esa recepción fue deshabilitada para respetar la custodia exclusiva en CORE.
 * Este módulo ya no contiene funciones de almacenamiento ni recepción.
 */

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
