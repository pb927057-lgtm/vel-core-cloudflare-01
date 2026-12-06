import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle,
  ExternalLink,
  FileAudio,
  FileText,
  MessageCircle,
  Paperclip,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Trash2,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { formatBytesHuman, MAX_VEL_FILE_BYTES } from '../db/velLocalStore';
import {
  buildTelUri,
  buildWhatsAppUri,
  CallRecordDirection,
  formatCallRecordNote,
  isContactPickerSupported,
  normalizePhoneNumber,
  parseVcfContacts,
  pickContactsWithPicker,
  VelContactEntry
} from '../services/contactsBridge';

export interface CallRecordSavePayload {
  title: string;
  textContent: string;
  attachments: Array<{ name: string; type?: string; size: number; blob: Blob }>;
}

interface CallRecordModalProps {
  open: boolean;
  onClose: () => void;
  onSaveCallRecord: (payload: CallRecordSavePayload) => Promise<{ ok: boolean; error?: string }>;
}

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentHhMm(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export const CallRecordModal: React.FC<CallRecordModalProps> = ({
  open,
  onClose,
  onSaveCallRecord
}) => {
  const [contactName, setContactName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [direction, setDirection] = useState<CallRecordDirection>('saliente');
  const [date, setDate] = useState<string>(() => getTodayIsoDate());
  const [time, setTime] = useState<string>(() => getCurrentHhMm());
  const [durationApprox, setDurationApprox] = useState('');
  const [notes, setNotes] = useState('');
  const [attachments, setAttachments] = useState<
    Array<{ name: string; type?: string; size: number; blob: Blob }>
  >([]);
  const [vcfCandidates, setVcfCandidates] = useState<VelContactEntry[]>([]);
  const [pendingAction, setPendingAction] = useState<'tel' | 'whatsapp' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; message: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const vcfInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  const pickerAvailable = useMemo(() => isContactPickerSupported(), []);
  const normalizedPhone = useMemo(() => normalizePhoneNumber(phoneNumber), [phoneNumber]);
  const telUri = useMemo(() => buildTelUri(phoneNumber), [phoneNumber]);
  const whatsappUri = useMemo(
    () => buildWhatsAppUri(phoneNumber, undefined, '+54'),
    [phoneNumber]
  );

  useEffect(() => {
    if (!open) return;
    setDate(getTodayIsoDate());
    setTime(getCurrentHhMm());
    setFeedback(null);
    setPendingAction(null);
  }, [open]);

  if (!open) return null;

  const handlePickSystemContact = async () => {
    setFeedback(null);
    setVcfCandidates([]);
    const result = await pickContactsWithPicker({ multiple: false });
    if (result.status === 'selected' && result.contacts.length > 0) {
      if (result.contacts.length === 1) {
        const chosen = result.contacts[0];
        setContactName(chosen.name);
        setPhoneNumber(chosen.phoneNormalized || chosen.phoneRaw);
      } else {
        setVcfCandidates(result.contacts);
      }
      return;
    }
    if (result.status === 'unsupported' || result.status === 'failed') {
      setFeedback({
        type: 'info',
        message:
          result.error ||
          'Selector de contactos no disponible en este navegador. Ingresa el contacto manualmente o importa un archivo .vcf.'
      });
    }
  };

  const handleVcfSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(null);
    try {
      const content = await file.text();
      const parsed = parseVcfContacts(content);
      if (parsed.length === 0) {
        setFeedback({
          type: 'error',
          message: `No se encontraron contactos válidos dentro de "${file.name}".`
        });
        return;
      }
      if (parsed.length === 1) {
        setContactName(parsed[0].name);
        setPhoneNumber(parsed[0].phoneNormalized || parsed[0].phoneRaw);
        setVcfCandidates([]);
        setFeedback({
          type: 'info',
          message: `Contacto importado desde "${file.name}".`
        });
        return;
      }
      setVcfCandidates(parsed);
      setFeedback({
        type: 'info',
        message: `Se encontraron ${parsed.length} entradas en "${file.name}". Selecciona una.`
      });
    } catch {
      setFeedback({
        type: 'error',
        message: 'No se pudo leer el archivo .vcf seleccionado.'
      });
    }
  };

  const handleAttachmentsSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    e.target.value = '';
    if (!list || list.length === 0) return;

    const next: Array<{ name: string; type?: string; size: number; blob: Blob }> = [];
    const errors: string[] = [];

    for (const file of Array.from(list)) {
      if (file.size <= 0) {
        errors.push(`"${file.name}" está vacío.`);
        continue;
      }
      if (file.size > MAX_VEL_FILE_BYTES) {
        errors.push(`"${file.name}" supera el límite de ${formatBytesHuman(MAX_VEL_FILE_BYTES)}.`);
        continue;
      }
      next.push({
        name: file.name,
        type: file.type,
        size: file.size,
        blob: file
      });
    }

    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next]);
    }
    if (errors.length > 0) {
      setFeedback({ type: 'error', message: errors.join(' ') });
    }
  };

  const handleRemoveAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleRequestAction = (action: 'tel' | 'whatsapp') => {
    setFeedback(null);
    if (action === 'tel' && !telUri) {
      setFeedback({
        type: 'error',
        message: 'Ingresa un número telefónico válido antes de abrir el marcador.'
      });
      return;
    }
    if (action === 'whatsapp' && !whatsappUri) {
      setFeedback({
        type: 'error',
        message:
          'Ingresa un número telefónico válido (preferentemente con código de país, ej. +549...) para abrir WhatsApp.'
      });
      return;
    }
    setPendingAction(action);
  };

  const handleSubmitRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    let formatted: { title: string; textContent: string };
    try {
      formatted = formatCallRecordNote({
        contactName,
        phoneNumber,
        direction,
        date,
        time,
        durationApprox,
        notes,
        attachmentNames: attachments.map((a) => a.name)
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Completa los datos del registro antes de guardar.'
      });
      return;
    }

    setIsSaving(true);
    try {
      const res = await onSaveCallRecord({
        title: formatted.title,
        textContent: formatted.textContent,
        attachments
      });
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error || 'No se pudo guardar el registro en VEL.'
        });
        return;
      }
      setContactName('');
      setPhoneNumber('');
      setDurationApprox('');
      setNotes('');
      setAttachments([]);
      setVcfCandidates([]);
      setPendingAction(null);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-[#111C2E] border-t sm:border border-[#22324C] rounded-t-3xl sm:rounded-3xl max-h-[92dvh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-[#22324C] rounded-full mx-auto mt-3 sm:hidden" />

        <div className="px-5 py-3.5 border-b border-[#22324C] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#00CFE8]/15 border border-[#00CFE8]/35 flex items-center justify-center text-[#00CFE8]">
              <Phone className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-white">Telefonía y registro de llamadas</h3>
              <p className="text-[11px] text-[#94A3B8]">
                Contactos voluntarios, llamadas y custodia E2EE en CORE
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl text-[#94A3B8] hover:text-white hover:bg-[#18263E] flex items-center justify-center cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmitRecord(e)}
          className="flex-1 overflow-y-auto p-5 space-y-4 bg-[#0B1220]"
        >
          {/* Selector de contacto o ingreso manual */}
          <div className="p-3.5 rounded-2xl bg-[#111C2E] border border-[#22324C] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#00CFE8]" />
                Contacto y número
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePickSystemContact()}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border cursor-pointer flex items-center gap-1 ${
                    pickerAvailable
                      ? 'bg-[#00CFE8]/15 border-[#00CFE8]/40 text-[#00CFE8] hover:bg-[#00CFE8]/25'
                      : 'bg-[#0B1220] border-[#22324C] text-[#94A3B8]'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Elegir contacto</span>
                </button>

                <button
                  type="button"
                  onClick={() => vcfInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-[#0B1220] border border-[#22324C] hover:border-[#00CFE8]/40 text-white cursor-pointer"
                >
                  Importar .vcf
                </button>
                <input
                  ref={vcfInputRef}
                  type="file"
                  accept=".vcf,text/vcard,text/x-vcard"
                  onChange={(e) => void handleVcfSelected(e)}
                  className="hidden"
                />
              </div>
            </div>

            {!pickerAvailable && (
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Contact Picker nativo solo está disponible en navegadores Android compatibles (Chrome). Aquí puedes ingresar los datos manualmente o importar un archivo <code className="text-white">.vcf</code>.
              </p>
            )}

            {vcfCandidates.length > 0 && (
              <div className="p-2.5 rounded-xl bg-[#0B1220] border border-[#00CFE8]/30 space-y-1.5 max-h-36 overflow-y-auto">
                <p className="text-[11px] font-semibold text-[#00CFE8]">
                  Selecciona una entrada:
                </p>
                {vcfCandidates.map((c, idx) => (
                  <button
                    key={`${c.name}-${c.phoneNormalized}-${idx}`}
                    type="button"
                    onClick={() => {
                      setContactName(c.name);
                      setPhoneNumber(c.phoneNormalized || c.phoneRaw);
                      setVcfCandidates([]);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg bg-[#111C2E] hover:bg-[#18263E] text-xs text-white flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="truncate font-semibold">{c.name}</span>
                    <span className="text-[#94A3B8] shrink-0">{c.phoneNormalized || c.phoneRaw}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={contactName}
                onChange={(e) => {
                  setContactName(e.target.value);
                  setPendingAction(null);
                }}
                placeholder="Nombre del contacto"
                className="h-11 px-3 rounded-xl bg-[#0B1220] border border-[#22324C] focus:border-[#00CFE8] text-sm text-white outline-none"
              />
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => {
                  setPhoneNumber(e.target.value);
                  setPendingAction(null);
                }}
                placeholder="Número (ej. +54911...)"
                className="h-11 px-3 rounded-xl bg-[#0B1220] border border-[#22324C] focus:border-[#00CFE8] text-sm text-white outline-none"
              />
            </div>

            {normalizedPhone && (
              <p className="text-[11px] text-[#94A3B8]">
                Número normalizado: <span className="text-white font-semibold">{normalizedPhone}</span>
              </p>
            )}

            {/* Acciones de llamada y WhatsApp con confirmación */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleRequestAction('tel')}
                className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#00CFE8]/15 hover:bg-[#00CFE8]/25 border border-[#00CFE8]/40 text-[#00CFE8] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Phone className="w-3.5 h-3.5" />
                <span>Llamar (marcador)</span>
              </button>
              <button
                type="button"
                onClick={() => handleRequestAction('whatsapp')}
                className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#10B981]/15 hover:bg-[#10B981]/25 border border-[#10B981]/40 text-[#10B981] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Abrir WhatsApp</span>
              </button>
            </div>

            {pendingAction && (
              <div className="p-3 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/40 space-y-2.5">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                  <div className="text-xs text-[#F8FAFC] space-y-0.5">
                    <p className="font-bold text-[#FDE68A]">
                      {pendingAction === 'tel'
                        ? 'Confirmar apertura del marcador telefónico'
                        : 'Confirmar apertura de chat en WhatsApp'}
                    </p>
                    <p>
                      Contacto: <strong>{contactName.trim() || 'Sin nombre'}</strong> · Número:{' '}
                      <strong>{normalizedPhone || phoneNumber.trim()}</strong>
                    </p>
                    <p className="text-[11px] text-[#CBD5E1]">
                      {pendingAction === 'tel'
                        ? 'Se abrirá el marcador nativo de tu teléfono para que confirmes la llamada.'
                        : 'Saldrás hacia WhatsApp mediante wa.me con el número indicado.'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {pendingAction === 'tel' && telUri && (
                    <a
                      href={telUri}
                      onClick={() => setPendingAction(null)}
                      className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#00CFE8] text-[#0B1220] font-extrabold text-xs flex items-center justify-center gap-1.5"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>Abrir marcador</span>
                    </a>
                  )}
                  {pendingAction === 'whatsapp' && whatsappUri && (
                    <a
                      href={whatsappUri}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setPendingAction(null)}
                      className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#10B981] text-[#0B1220] font-extrabold text-xs flex items-center justify-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir en WhatsApp</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setPendingAction(null)}
                    className="min-h-[40px] px-3 rounded-xl bg-[#111C2E] border border-[#22324C] text-xs text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Registro voluntario de llamada */}
          <div className="p-3.5 rounded-2xl bg-[#111C2E] border border-[#22324C] space-y-3">
            <p className="text-xs font-bold text-white flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#10B981]" />
              Registro voluntario para VEL CORE
            </p>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setDirection('saliente')}
                className={`min-h-[42px] px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  direction === 'saliente'
                    ? 'bg-[#00CFE8]/20 border-[#00CFE8] text-white'
                    : 'bg-[#0B1220] border-[#22324C] text-[#94A3B8]'
                }`}
              >
                <PhoneOutgoing className="w-3.5 h-3.5" />
                <span>Saliente</span>
              </button>
              <button
                type="button"
                onClick={() => setDirection('entrante')}
                className={`min-h-[42px] px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  direction === 'entrante'
                    ? 'bg-[#10B981]/20 border-[#10B981] text-white'
                    : 'bg-[#0B1220] border-[#22324C] text-[#94A3B8]'
                }`}
              >
                <PhoneIncoming className="w-3.5 h-3.5" />
                <span>Entrante</span>
              </button>
              <button
                type="button"
                onClick={() => setDirection('perdida')}
                className={`min-h-[42px] px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  direction === 'perdida'
                    ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-white'
                    : 'bg-[#0B1220] border-[#22324C] text-[#94A3B8]'
                }`}
              >
                <PhoneMissed className="w-3.5 h-3.5" />
                <span>Perdida</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Fecha</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full h-10 px-2.5 rounded-xl bg-[#0B1220] border border-[#22324C] focus:border-[#00CFE8] text-xs text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Hora</label>
                <input
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className="w-full h-10 px-2.5 rounded-xl bg-[#0B1220] border border-[#22324C] focus:border-[#00CFE8] text-xs text-white outline-none"
                />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[11px] text-[#94A3B8] mb-1">Duración aprox.</label>
                <input
                  type="text"
                  value={durationApprox}
                  onChange={(e) => setDurationApprox(e.target.value)}
                  placeholder="Ej. 8 min"
                  className="w-full h-10 px-2.5 rounded-xl bg-[#0B1220] border border-[#22324C] focus:border-[#00CFE8] text-xs text-white outline-none"
                />
              </div>
            </div>

            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Notas y acuerdos de la llamada..."
              className="w-full p-3 rounded-xl bg-[#0B1220] border border-[#22324C] focus:border-[#00CFE8] text-sm text-white outline-none resize-none"
            />

            {/* Adjuntos voluntarios */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#94A3B8]">
                  Adjuntos voluntarios (grabación o documento, máx. 100 MB c/u)
                </span>
                <button
                  type="button"
                  onClick={() => attachmentInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-xl bg-[#0B1220] border border-[#22324C] hover:border-[#00CFE8]/40 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Paperclip className="w-3.5 h-3.5 text-[#00CFE8]" />
                  <span>Adjuntar</span>
                </button>
                <input
                  ref={attachmentInputRef}
                  type="file"
                  multiple
                  accept="audio/*,.m4a,.mp3,.wav,.amr,.ogg,.opus,application/pdf,.txt,image/*,video/*"
                  onChange={handleAttachmentsSelected}
                  className="hidden"
                />
              </div>

              {attachments.length > 0 && (
                <div className="space-y-1.5">
                  {attachments.map((att, index) => (
                    <div
                      key={`${att.name}-${att.size}-${index}`}
                      className="px-3 py-2 rounded-xl bg-[#0B1220] border border-[#22324C] flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileAudio className="w-4 h-4 text-[#00CFE8] shrink-0" />
                        <span className="text-xs text-white truncate">{att.name}</span>
                        <span className="text-[11px] text-[#94A3B8] shrink-0">
                          {formatBytesHuman(att.size)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveAttachment(index)}
                        className="p-1.5 rounded-lg text-[#94A3B8] hover:text-[#EF4444] cursor-pointer shrink-0"
                        aria-label="Quitar adjunto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {feedback && (
            <div
              className={`p-3 rounded-xl border text-xs leading-relaxed ${
                feedback.type === 'error'
                  ? 'bg-[#EF4444]/10 border-[#EF4444]/35 text-[#FCA5A5]'
                  : 'bg-[#00CFE8]/10 border-[#00CFE8]/35 text-[#BAE6FD]'
              }`}
            >
              {feedback.message}
            </div>
          )}

          <button
            type="submit"
            disabled={isSaving}
            className="w-full min-h-[48px] rounded-2xl bg-[#10B981] hover:bg-[#059669] text-[#0B1220] font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <CheckCircle className="w-4 h-4" />
            <span>
              {isSaving ? 'Guardando y cifrando...' : 'Guardar registro y enviar al CORE'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
};
