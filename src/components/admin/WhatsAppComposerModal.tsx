import { useEffect, useState } from 'react';
import { MessageCircle, AlertCircle, RotateCcw } from 'lucide-react';
import { Modal } from '../ui/Modal.tsx';
import { renderMessageTemplate } from '../../utils/crm.ts';
import type { WhatsAppTemplates } from '../../types/index.ts';

interface WhatsAppComposerModalProps {
  open: boolean;
  onClose: () => void;
  clientName: string;
  clientWhatsapp: string;
  promoConsent: boolean;
  barbershopName: string;
  barbershopSlug: string;
  templates: WhatsAppTemplates;
  initialTemplate?: keyof WhatsAppTemplates;
  professionalName?: string | null;
  suggestedDate?: string;
  suggestedTime?: string;
}

const TEMPLATE_META: Record<keyof WhatsAppTemplates, { label: string; isPromo: boolean }> = {
  returnReminder: { label: 'Lembrete de retorno', isPromo: true },
  birthday: { label: 'Aniversário', isPromo: false },
  availableSlot: { label: 'Horário disponível', isPromo: true },
};

function buildSafeWhatsAppUrl(phone: string, text: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  const full = digits.startsWith('55') ? digits : `55${digits}`;
  return `https://wa.me/${full}?text=${encodeURIComponent(text)}`;
}

export function WhatsAppComposerModal({
  open,
  onClose,
  clientName,
  clientWhatsapp,
  promoConsent,
  barbershopName,
  barbershopSlug,
  templates,
  initialTemplate = 'returnReminder',
  professionalName,
  suggestedDate,
  suggestedTime,
}: WhatsAppComposerModalProps) {
  const [selectedKey, setSelectedKey] = useState<keyof WhatsAppTemplates>(initialTemplate);
  const [message, setMessage] = useState('');

  const bookingUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/b/${barbershopSlug}`
      : `/b/${barbershopSlug}`;

  const renderForKey = (key: keyof WhatsAppTemplates) =>
    renderMessageTemplate(templates[key], {
      nome_cliente: clientName.split(/\s+/)[0] || clientName,
      barbearia: barbershopName,
      link_agendamento: bookingUrl,
      profissional: professionalName?.split(/\s+/)[0] || professionalName || 'nossa equipe',
      data: suggestedDate || 'esta semana',
      horario: suggestedTime || 'horário a combinar',
    });

  useEffect(() => {
    if (!open) return;
    setSelectedKey(initialTemplate);
    setMessage(renderForKey(initialTemplate));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTemplate, clientName, professionalName, suggestedDate, suggestedTime]);

  const handleTemplateChange = (key: keyof WhatsAppTemplates) => {
    setSelectedKey(key);
    setMessage(renderForKey(key));
  };

  const waUrl = buildSafeWhatsAppUrl(clientWhatsapp, message);
  const promoBlocked = !promoConsent && TEMPLATE_META[selectedKey].isPromo;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Preparar mensagem no WhatsApp"
      description={`Para ${clientName} · ${clientWhatsapp}. O envio é sempre confirmado manualmente por você.`}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {(Object.keys(TEMPLATE_META) as (keyof WhatsAppTemplates)[]).map((key) => {
            const active = selectedKey === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleTemplateChange(key)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#6842FF] text-white'
                    : 'bg-[#F0F0F2] dark:bg-[#1E1E24] text-[#141416] dark:text-white/85 hover:bg-[#EAE5FF] dark:hover:bg-[#6842FF]/20'
                }`}
              >
                {TEMPLATE_META[key].label}
              </button>
            );
          })}
        </div>

        {promoBlocked && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-[#F5A524]/35 bg-[#F5A524]/10 p-3.5 text-xs text-[#92400E] dark:text-[#FCD34D]">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Este cliente não autorizou mensagens promocionais ou lembretes de retorno. Respeite a
              preferência de contato ou escolha um modelo não promocional.
            </span>
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="wa-message-editor" className="text-xs font-semibold text-[var(--korte-muted)]">
              Texto editável antes de abrir o WhatsApp
            </label>
            <button
              type="button"
              onClick={() => setMessage(renderForKey(selectedKey))}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6842FF] hover:underline cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Restaurar modelo
            </button>
          </div>
          <textarea
            id="wa-message-editor"
            rows={7}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="korte-input w-full rounded-2xl p-3.5 text-sm leading-relaxed resize-y"
          />
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto rounded-full border border-[var(--korte-border)] px-5 py-2.5 text-xs font-semibold hover:bg-[var(--korte-surface-2)] cursor-pointer"
          >
            Cancelar
          </button>
          {waUrl && !promoBlocked ? (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#16A875] px-5 py-2.5 text-xs font-bold text-white hover:opacity-90 transition-opacity"
            >
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
              Abrir no WhatsApp
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#16A875]/40 px-5 py-2.5 text-xs font-bold text-white cursor-not-allowed"
            >
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
              {promoBlocked ? 'Consentimento pendente' : 'Telefone inválido'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
