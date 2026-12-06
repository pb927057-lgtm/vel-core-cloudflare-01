import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Share2,
  X
} from 'lucide-react';
import { VelVaultItemRecord } from '../contracts/velContracts';
import { formatBytesHuman } from '../db/velLocalStore';
import {
  canBrowserShareVaultItem,
  OUTBOUND_SHARE_WARNING_TEXT,
  shareVaultItemOutbound
} from '../services/outboundShare';

interface ItemPreviewModalProps {
  item: VelVaultItemRecord | null;
  onClose: () => void;
}

export const ItemPreviewModal: React.FC<ItemPreviewModalProps> = ({ item, onClose }) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [showShareConfirm, setShowShareConfirm] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{
    type: 'info' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setShowShareConfirm(false);
    setShareFeedback(null);
    setIsSharing(false);

    if (!item?.blob) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(item.blob);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [item]);

  if (!item) return null;

  const isPdf =
    item.mimeType === 'application/pdf' || item.title.toLowerCase().endsWith('.pdf');
  const isAudio =
    item.mimeType.startsWith('audio/') ||
    /\.(opus|ogg|m4a|mp3|wav|amr)$/i.test(item.title || '');
  const shareCapability = canBrowserShareVaultItem(item);

  const handleDownload = () => {
    if (item.kind === 'note') {
      const textBlob = new Blob([`${item.title}\n\n${item.textContent || ''}`], {
        type: 'text/plain;charset=utf-8'
      });
      const url = URL.createObjectURL(textBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${item.title.replace(/[^\w\s-]/g, '').trim() || 'nota-vel'}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (!objectUrl) return;
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = item.title || 'archivo-vel';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleClickShare = () => {
    setShareFeedback(null);
    if (!shareCapability.supported) {
      setShareFeedback({
        type: 'info',
        message:
          shareCapability.reason ||
          'Este navegador no admite compartir este archivo directamente. Usa "Descargar en este teléfono" como alternativa.'
      });
      return;
    }
    setShowShareConfirm(true);
  };

  const handleConfirmOutboundShare = async () => {
    setIsSharing(true);
    setShareFeedback(null);
    try {
      const result = await shareVaultItemOutbound(item);
      if (result.status === 'shared') {
        setShowShareConfirm(false);
        setShareFeedback({
          type: 'info',
          message: 'Contenido compartido mediante el menú del sistema.'
        });
      } else if (result.status === 'cancelled') {
        setShowShareConfirm(false);
      } else if (result.status === 'unsupported') {
        setShowShareConfirm(false);
        setShareFeedback({
          type: 'info',
          message: result.reason
        });
      } else {
        setShareFeedback({
          type: 'error',
          message: result.error
        });
      }
    } finally {
      setIsSharing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl bg-[#111C2E] border-t sm:border border-[#22324C] rounded-t-3xl sm:rounded-3xl max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-[#22324C] rounded-full mx-auto mt-3 sm:hidden" />

        <div className="px-5 py-3.5 border-b border-[#22324C] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#0B1220] border border-[#22324C] flex items-center justify-center text-[#00CFE8] shrink-0">
              {item.kind === 'photo' ? (
                <ImageIcon className="w-4 h-4" />
              ) : item.kind === 'video' ? (
                <Film className="w-4 h-4" />
              ) : (
                <FileText className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">{item.title}</h3>
              <p className="text-xs text-[#94A3B8]">
                {formatBytesHuman(item.sizeBytes)} ·{' '}
                {new Date(item.createdAt).toLocaleString('es-AR', {
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit'
                })}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl text-[#94A3B8] hover:text-white hover:bg-[#18263E] flex items-center justify-center cursor-pointer shrink-0"
            aria-label="Cerrar vista"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 bg-[#0B1220] space-y-4">
          {item.kind === 'note' && (
            <div className="p-4 rounded-2xl bg-[#111C2E] border border-[#22324C] text-sm text-[#E2E8F0] whitespace-pre-wrap leading-relaxed">
              {item.textContent}
            </div>
          )}

          {item.kind === 'photo' && objectUrl && (
            <div className="flex items-center justify-center">
              <img
                src={objectUrl}
                alt={item.title}
                className="max-h-[60dvh] w-auto rounded-2xl object-contain border border-[#22324C]"
              />
            </div>
          )}

          {item.kind === 'video' && objectUrl && (
            <video
              src={objectUrl}
              controls
              playsInline
              className="w-full max-h-[60dvh] rounded-2xl bg-black border border-[#22324C]"
            />
          )}

          {item.kind === 'file' && isAudio && objectUrl && (
            <div className="p-5 rounded-2xl bg-[#111C2E] border border-[#22324C] space-y-3">
              <p className="text-xs font-semibold text-[#94A3B8] truncate">{item.title}</p>
              <audio src={objectUrl} controls className="w-full" />
            </div>
          )}

          {item.kind === 'file' && isPdf && objectUrl && (
            <iframe
              src={objectUrl}
              title={item.title}
              className="w-full h-[60dvh] rounded-2xl bg-white border border-[#22324C]"
            />
          )}

          {item.kind === 'file' && !isPdf && !isAudio && (
            <div className="p-6 rounded-2xl bg-[#111C2E] border border-[#22324C] text-center space-y-2">
              <FileText className="w-10 h-10 text-[#00CFE8] mx-auto" />
              <p className="text-sm font-semibold text-white">{item.title}</p>
              <p className="text-xs text-[#94A3B8]">
                Este tipo de archivo ({formatBytesHuman(item.sizeBytes)}) puede compartirse en Android o descargarse en tu teléfono.
              </p>
            </div>
          )}

          {showShareConfirm && (
            <div className="p-4 rounded-2xl bg-[#F59E0B]/10 border border-[#F59E0B]/40 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-[#FBBF24] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs font-bold text-[#FDE68A]">Aviso antes de compartir</p>
                  <p className="text-xs text-[#F8FAFC] leading-relaxed">
                    {OUTBOUND_SHARE_WARNING_TEXT}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isSharing}
                  onClick={() => void handleConfirmOutboundShare()}
                  className="flex-1 min-h-[44px] px-3 rounded-xl bg-[#F59E0B] hover:bg-[#D97706] text-[#0B1220] font-extrabold text-xs cursor-pointer disabled:opacity-60"
                >
                  {isSharing ? 'Abriendo menú...' : 'Confirmar y elegir aplicación'}
                </button>
                <button
                  type="button"
                  disabled={isSharing}
                  onClick={() => setShowShareConfirm(false)}
                  className="min-h-[44px] px-3 rounded-xl bg-[#111C2E] border border-[#22324C] text-xs font-semibold text-[#94A3B8] hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {shareFeedback && (
            <div
              className={`p-3.5 rounded-2xl border text-xs leading-relaxed ${
                shareFeedback.type === 'error'
                  ? 'bg-[#EF4444]/10 border-[#EF4444]/35 text-[#FCA5A5]'
                  : 'bg-[#00CFE8]/10 border-[#00CFE8]/35 text-[#BAE6FD]'
              }`}
            >
              {shareFeedback.message}
            </div>
          )}
        </div>

        <div className="p-4 border-t border-[#22324C] bg-[#111C2E] flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <button
            type="button"
            onClick={handleClickShare}
            className="flex-1 min-h-[48px] rounded-2xl bg-[#10B981] hover:bg-[#059669] text-[#0B1220] font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition-transform"
          >
            <Share2 className="w-4 h-4" />
            <span>COMPARTIR</span>
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="flex-1 min-h-[48px] rounded-2xl bg-[#00CFE8] hover:bg-[#00b8ce] text-[#0B1220] font-bold text-sm flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition-transform"
          >
            <Download className="w-4 h-4" />
            <span>Descargar en este teléfono</span>
          </button>
        </div>
      </div>
    </div>
  );
};

