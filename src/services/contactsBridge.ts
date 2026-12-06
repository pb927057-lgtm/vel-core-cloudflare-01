export interface VelContactEntry {
  name: string;
  phoneRaw: string;
  phoneNormalized: string;
}

export interface ContactPickerResultItem {
  name?: string[];
  tel?: string[];
}

export interface NavigatorContactsLike {
  contacts?: {
    select?: (
      properties: string[],
      options?: { multiple?: boolean }
    ) => Promise<ContactPickerResultItem[]>;
    getProperties?: () => Promise<string[]>;
  };
}

export type CallRecordDirection = 'entrante' | 'saliente' | 'perdida';

export interface CallRecordInput {
  contactName?: string;
  phoneNumber?: string;
  direction: CallRecordDirection;
  date: string;
  time: string;
  durationApprox?: string;
  notes?: string;
  attachmentNames?: string[];
}

function getDefaultContactsNavigator(): NavigatorContactsLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator as unknown as NavigatorContactsLike;
}

export function isContactPickerSupported(
  nav: NavigatorContactsLike | undefined = getDefaultContactsNavigator()
): boolean {
  return Boolean(nav && nav.contacts && typeof nav.contacts.select === 'function');
}

export function normalizePhoneNumber(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';

  // Eliminar prefijo URI si viene de tel:
  const withoutScheme = trimmed.replace(/^tel:/i, '').trim();
  const hasLeadingPlus = withoutScheme.startsWith('+');
  const digitsOnly = withoutScheme.replace(/\D/g, '');
  if (!digitsOnly) return '';

  if (hasLeadingPlus) {
    return `+${digitsOnly}`;
  }
  if (withoutScheme.startsWith('00') && digitsOnly.length > 4) {
    return `+${digitsOnly.slice(2)}`;
  }
  return digitsOnly;
}

export function buildTelUri(rawPhone: string): string | null {
  const normalized = normalizePhoneNumber(rawPhone);
  const digitCount = normalized.replace(/\D/g, '').length;
  if (digitCount < 3) return null;
  return `tel:${normalized}`;
}

export function buildWhatsAppUri(
  rawPhone: string,
  prefillText?: string,
  defaultCountryPrefix?: string
): string | null {
  let normalized = normalizePhoneNumber(rawPhone);
  let digits = normalized.replace(/\D/g, '');
  if (!digits || digits.length < 6) return null;

  if (!normalized.startsWith('+') && defaultCountryPrefix) {
    const cleanPrefix = defaultCountryPrefix.replace(/\D/g, '');
    if (cleanPrefix && !digits.startsWith(cleanPrefix)) {
      digits = `${cleanPrefix}${digits.replace(/^0+/, '')}`;
    }
  }

  const base = `https://wa.me/${digits}`;
  const cleanText = String(prefillText || '').trim();
  if (!cleanText) return base;
  return `${base}?text=${encodeURIComponent(cleanText)}`;
}

export async function pickContactsWithPicker(
  opts: { multiple?: boolean } = {},
  nav: NavigatorContactsLike | undefined = getDefaultContactsNavigator()
): Promise<{
  status: 'selected' | 'cancelled' | 'unsupported' | 'failed';
  contacts: VelContactEntry[];
  error?: string;
}> {
  if (!isContactPickerSupported(nav) || !nav?.contacts?.select) {
    return {
      status: 'unsupported',
      contacts: [],
      error:
        'El selector de contactos del sistema solo está disponible en navegadores compatibles (como Chrome en Android). Puedes escribir el contacto manualmente o importar un archivo .vcf.'
    };
  }

  try {
    const rawList = await nav.contacts.select(['name', 'tel'], {
      multiple: Boolean(opts.multiple)
    });
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return { status: 'cancelled', contacts: [] };
    }

    const entries: VelContactEntry[] = [];
    const seen = new Set<string>();

    for (const item of rawList) {
      const name = Array.isArray(item.name) && item.name[0] ? String(item.name[0]).trim() : '';
      const tels = Array.isArray(item.tel) ? item.tel : [];
      if (tels.length === 0) {
        if (name) {
          const key = `${name}|`;
          if (!seen.has(key)) {
            seen.add(key);
            entries.push({ name, phoneRaw: '', phoneNormalized: '' });
          }
        }
        continue;
      }

      for (const tel of tels) {
        const phoneRaw = String(tel || '').trim();
        const phoneNormalized = normalizePhoneNumber(phoneRaw);
        const key = `${name}|${phoneNormalized || phoneRaw}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          name: name || phoneNormalized || phoneRaw,
          phoneRaw,
          phoneNormalized
        });
      }
    }

    if (entries.length === 0) {
      return { status: 'cancelled', contacts: [] };
    }

    return { status: 'selected', contacts: entries };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { status: 'cancelled', contacts: [] };
    }
    return {
      status: 'failed',
      contacts: [],
      error:
        err?.message ||
        'No se pudo abrir el selector de contactos del teléfono. Usa ingreso manual o un archivo .vcf.'
    };
  }
}

export function parseVcfContacts(vcfContent: string): VelContactEntry[] {
  const raw = String(vcfContent || '');
  if (!raw.trim()) return [];

  // Desdoblar líneas plegadas según RFC 2426 / RFC 6350
  const unfolded = raw.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const results: VelContactEntry[] = [];
  const seen = new Set<string>();

  let inCard = false;
  let fullName = '';
  let structuredName = '';
  let phones: string[] = [];

  const flushCard = () => {
    const resolvedName = fullName || structuredName;
    if (phones.length === 0) {
      if (resolvedName) {
        const key = `${resolvedName}|`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({ name: resolvedName, phoneRaw: '', phoneNormalized: '' });
        }
      }
      return;
    }

    for (const rawPhone of phones) {
      const normalized = normalizePhoneNumber(rawPhone);
      if (!normalized && !rawPhone) continue;
      const finalName = resolvedName || normalized || rawPhone;
      const key = `${finalName}|${normalized || rawPhone}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        name: finalName,
        phoneRaw: rawPhone,
        phoneNormalized: normalized
      });
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      inCard = true;
      fullName = '';
      structuredName = '';
      phones = [];
      continue;
    }

    if (/^END:VCARD$/i.test(trimmed)) {
      if (inCard) flushCard();
      inCard = false;
      continue;
    }

    if (!inCard) continue;

    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;

    const leftPart = trimmed.slice(0, colonIndex).replace(/^item\d+\./i, '');
    const propName = leftPart.split(';')[0].trim().toUpperCase();
    const rawValue = trimmed.slice(colonIndex + 1).trim();

    if (propName === 'FN' && rawValue) {
      fullName = rawValue.replace(/\\,/g, ',').replace(/\\;/g, ';').trim();
    } else if (propName === 'N' && rawValue && !structuredName) {
      const parts = rawValue
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        structuredName = `${parts[1]} ${parts[0]}`.trim();
      } else if (parts.length === 1) {
        structuredName = parts[0];
      }
    } else if (propName === 'TEL' && rawValue) {
      const cleanedTel = rawValue.replace(/^tel:/i, '').trim();
      if (cleanedTel) {
        phones.push(cleanedTel);
      }
    }
  }

  return results;
}

export function formatCallRecordNote(input: CallRecordInput): {
  title: string;
  textContent: string;
} {
  const cleanName = String(input.contactName || '').trim();
  const cleanPhone = String(input.phoneNumber || '').trim();
  const normalizedPhone = normalizePhoneNumber(cleanPhone);
  const displayPhone = normalizedPhone || cleanPhone;
  const cleanDate = String(input.date || '').trim() || new Date().toISOString().slice(0, 10);
  const cleanTime = String(input.time || '').trim() || '00:00';
  const cleanDuration = String(input.durationApprox || '').trim();
  const cleanNotes = String(input.notes || '').trim();
  const attachments = (input.attachmentNames || []).map((n) => n.trim()).filter(Boolean);

  if (!cleanName && !displayPhone && !cleanNotes && attachments.length === 0) {
    throw new Error('Ingresa al menos un contacto, número telefónico o nota antes de guardar.');
  }

  const directionLabel =
    input.direction === 'entrante'
      ? 'Entrante'
      : input.direction === 'perdida'
      ? 'Perdida'
      : 'Saliente';

  const targetSummary =
    cleanName && displayPhone && cleanName !== displayPhone
      ? `${cleanName} (${displayPhone})`
      : cleanName || displayPhone || 'Contacto sin especificar';

  const title = `Llamada ${directionLabel.toLowerCase()} · ${targetSummary}`;

  const lines: string[] = [
    '[REGISTRO DE LLAMADA VEL]',
    `Tipo: ${directionLabel}`,
    `Contacto: ${cleanName || 'No especificado'}`,
    `Teléfono: ${displayPhone || 'No especificado'}`,
    `Fecha: ${cleanDate}`,
    `Hora: ${cleanTime}`,
    `Duración aproximada: ${cleanDuration || 'No indicada'}`
  ];

  if (attachments.length > 0) {
    lines.push(`Adjuntos vinculados: ${attachments.join(', ')}`);
  }

  lines.push('');
  lines.push('Notas y acuerdos:');
  lines.push(cleanNotes || '(Sin notas adicionales)');

  return {
    title,
    textContent: lines.join('\n')
  };
}
