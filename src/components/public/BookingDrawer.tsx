import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Calendar,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  MapPin,
  MessageCircle,
  Printer,
  Sparkles,
} from 'lucide-react';
import QRCode from 'qrcode';
import { apiRequest } from '../../lib/api.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { Modal } from '../ui/Modal.tsx';
import { buildWhatsappUrl } from '../../utils/media.ts';
import {
  addDays,
  DAY_LABELS,
  DEFAULT_TIMEZONE,
  formatCurrencyBRL,
  formatDateLongBR,
  formatDateShortBR,
  formatPhoneBR,
  formatRelativeDateLabel,
  getDayKey,
  getProfessionalDisplayName,
  getTodayKeyInZone,
  minutesToTime,
  parseDateKey,
  type NextAvailableSlot,
  type SlotOption,
} from '../../utils/scheduling.ts';
import { EDITORIAL_EASE } from '../ui/MotionPrimitives.tsx';
import type { Professional, ServiceItem, WeeklySchedule } from '../../types/index.ts';

export interface BookingTicket {
  code: string;
  barbershopName: string;
  barbershopAddress: string;
  barbershopWhatsapp: string;
  serviceName: string;
  professionalName: string;
  date: string;
  startMinutes: number;
  endMinutes: number;
  priceCents: number;
  clientName: string;
  status: string;
}

interface BookingDrawerProps {
  open: boolean;
  onClose: () => void;
  shop: {
    name: string;
    slug: string;
    logoUrl: string | null;
    accentColor: string;
    whatsapp: string;
    address: string;
    city: string;
    state: string;
    businessHoursJson: WeeklySchedule;
  };
  professionals: Professional[];
  services: ServiceItem[];
  initialServiceId: number | null;
  initialProfId: number | null;
}

function buildGoogleCalendarUrl(ticket: BookingTicket): string {
  const startH = String(Math.floor(ticket.startMinutes / 60)).padStart(2, '0');
  const startM = String(ticket.startMinutes % 60).padStart(2, '0');
  const endH = String(Math.floor(ticket.endMinutes / 60)).padStart(2, '0');
  const endM = String(ticket.endMinutes % 60).padStart(2, '0');
  const cleanDate = ticket.date.replace(/-/g, '');
  const dates = `${cleanDate}T${startH}${startM}00/${cleanDate}T${endH}${endM}00`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${ticket.serviceName} — ${ticket.barbershopName}`,
    dates,
    details: `Código: ${ticket.code}\nProfissional: ${ticket.professionalName}`,
    location: ticket.barbershopAddress || ticket.barbershopName,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function downloadIcsFile(ticket: BookingTicket) {
  const cleanDate = ticket.date.replace(/-/g, '');
  const fmt = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`;
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//IBarbear//Booking//PT',
    'BEGIN:VEVENT',
    `UID:${ticket.code}@ibarbear.app`,
    `DTSTART:${cleanDate}T${fmt(ticket.startMinutes)}`,
    `DTEND:${cleanDate}T${fmt(ticket.endMinutes)}`,
    `SUMMARY:${ticket.serviceName} — ${ticket.barbershopName}`,
    `DESCRIPTION:Código ${ticket.code} · Profissional: ${ticket.professionalName}`,
    `LOCATION:${ticket.barbershopAddress || ticket.barbershopName}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `reserva-${ticket.code}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function BookingDrawer({
  open,
  onClose,
  shop,
  professionals,
  services,
  initialServiceId,
  initialProfId,
}: BookingDrawerProps) {
  const [shopTodayKey, setShopTodayKey] = useState<string>(() =>
    getTodayKeyInZone(DEFAULT_TIMEZONE),
  );
  const [selectedServiceId, setSelectedServiceId] = useState<number | null>(initialServiceId);
  const [selectedProfId, setSelectedProfId] = useState<number | null>(initialProfId);
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getTodayKeyInZone(DEFAULT_TIMEZONE),
  );
  const [showFullCalendar, setShowFullCalendar] = useState(false);

  const [slots, setSlots] = useState<SlotOption[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [selectedStart, setSelectedStart] = useState<number | null>(null);
  const [showAllSlots, setShowAllSlots] = useState(false);
  const [openGroups, setOpenGroups] = useState({ morning: true, afternoon: true, evening: true });
  const [nextAvailable, setNextAvailable] = useState<NextAvailableSlot | null>(null);
  const [nextLoading, setNextLoading] = useState(false);
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(null);
  const [suggestionWarning, setSuggestionWarning] = useState<string | null>(null);
  const [revalidateNonce, setRevalidateNonce] = useState(0);
  const [refreshNextNonce, setRefreshNextNonce] = useState(0);

  const pendingSuggestionRef = useRef<NextAvailableSlot | null>(null);
  const availReqIdRef = useRef(0);
  const nextReqIdRef = useRef(0);
  const manualNavRef = useRef(false);
  const clientNameRef = useRef<HTMLInputElement | null>(null);
  const clientSectionRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollToClientRef = useRef(false);

  const [clientName, setClientName] = useState('');
  const [clientWhatsapp, setClientWhatsapp] = useState('');
  const [showExtraInfo, setShowExtraInfo] = useState(false);
  const [clientEmail, setClientEmail] = useState('');
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<BookingTicket | null>(null);
  const [ticketQr, setTicketQr] = useState<string | null>(null);

  const dateStrip = useMemo(() => {
    return Array.from({ length: 14 }, (_, i) => {
      const dk = addDays(shopTodayKey, i);
      const dayKey = getDayKey(dk);
      const d = parseDateKey(dk);
      return {
        key: dk,
        weekday: i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : DAY_LABELS[dayKey].short,
        dayNum: d.getUTCDate(),
        enabled: Boolean(shop.businessHoursJson[dayKey]?.enabled),
      };
    });
  }, [shop.businessHoursJson, shopTodayKey]);

  const relativeSelectedDate = useMemo(
    () => formatRelativeDateLabel(selectedDate, shopTodayKey),
    [selectedDate, shopTodayKey],
  );

  const formattedSelectedDateSummary = useMemo(() => {
    if (selectedDate === shopTodayKey) {
      return `Hoje, ${formatDateShortBR(selectedDate)}`;
    }
    if (selectedDate === addDays(shopTodayKey, 1)) {
      return `Amanhã, ${formatDateShortBR(selectedDate)}`;
    }
    return relativeSelectedDate;
  }, [selectedDate, shopTodayKey, relativeSelectedDate]);

  // Reset state whenever drawer opens for a service/professional
  useEffect(() => {
    if (!open) return;
    const todayInZone = getTodayKeyInZone(DEFAULT_TIMEZONE);
    setShopTodayKey(todayInZone);
    pendingSuggestionRef.current = null;
    manualNavRef.current = false;
    shouldScrollToClientRef.current = false;
    setSelectedServiceId(initialServiceId);
    setSelectedProfId(initialProfId);
    setTicket(null);
    setBookingError(null);
    setSuggestionNotice(null);
    setSuggestionWarning(null);
    setSelectedStart(null);
    setShowAllSlots(false);
    setShowExtraInfo(false);
    setSuggestionDismissed(false);
    setOpenGroups({ morning: true, afternoon: true, evening: true });
    let firstOpen = todayInZone;
    for (let i = 0; i < 14; i++) {
      const candidate = addDays(todayInZone, i);
      const dk = getDayKey(candidate);
      if (shop.businessHoursJson[dk]?.enabled) {
        firstOpen = candidate;
        break;
      }
    }
    setSelectedDate(firstOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialServiceId, initialProfId, shop.slug]);

  // Real next available slot lookup (scans shop hours, pro schedules, breaks, past-time cutoff, and bookings)
  useEffect(() => {
    if (!open || !selectedServiceId) return;
    // Skip re-fetching suggestion while applying a specific pending suggestion so we don't race against it
    if (pendingSuggestionRef.current) return;
    const reqId = ++nextReqIdRef.current;
    setNextLoading(true);
    const profParam = selectedProfId === null ? 'any' : String(selectedProfId);
    apiRequest<{
      next: NextAvailableSlot | null;
      todayKey?: string;
    }>(
      `/api/public/${encodeURIComponent(shop.slug)}/next-available?serviceId=${selectedServiceId}&professionalId=${profParam}`,
    )
      .then((res) => {
        if (reqId !== nextReqIdRef.current) return;
        if (res.todayKey) setShopTodayKey(res.todayKey);
        setNextAvailable(res.next);
        // Only auto-advance selectedDate on initial open when user has NOT manually navigated
        if (res.next && !manualNavRef.current && !pendingSuggestionRef.current) {
          setSelectedDate((prev) => (res.next && res.next.date > prev ? res.next.date : prev));
        }
      })
      .catch(() => {
        if (reqId === nextReqIdRef.current) setNextAvailable(null);
      })
      .finally(() => {
        if (reqId === nextReqIdRef.current) setNextLoading(false);
      });
  }, [open, selectedServiceId, selectedProfId, shop.slug, refreshNextNonce]);

  // Real availability lookup + deterministic pending-suggestion revalidation
  useEffect(() => {
    if (!open || !selectedServiceId) return;
    const reqId = ++availReqIdRef.current;
    const pending = pendingSuggestionRef.current;
    const matchesPending =
      pending !== null &&
      pending.date === selectedDate &&
      pending.professionalId === selectedProfId;

    setSlotsLoading(true);
    if (!matchesPending) {
      setSelectedStart(null);
    }

    const profParam = selectedProfId === null ? 'any' : String(selectedProfId);
    apiRequest<{ slots: SlotOption[]; todayKey?: string }>(
      `/api/public/${encodeURIComponent(shop.slug)}/availability?date=${selectedDate}&serviceId=${selectedServiceId}&professionalId=${profParam}`,
    )
      .then((res) => {
        if (reqId !== availReqIdRef.current) return;
        if (res.todayKey) setShopTodayKey(res.todayKey);
        setSlots(res.slots);

        const activePending = pendingSuggestionRef.current;
        if (
          activePending &&
          activePending.date === selectedDate &&
          activePending.professionalId === selectedProfId
        ) {
          const foundIdx = res.slots.findIndex((s) => s.startMinutes === activePending.startMinutes);
          pendingSuggestionRef.current = null;
          if (foundIdx >= 0) {
            const groupKey =
              activePending.startMinutes < 12 * 60
                ? 'morning'
                : activePending.startMinutes < 18 * 60
                  ? 'afternoon'
                  : 'evening';
            setOpenGroups((prev) => ({ ...prev, [groupKey]: true }));
            if (foundIdx >= 9) setShowAllSlots(true);
            setSelectedStart(activePending.startMinutes);
            setSuggestionWarning(null);
            setSuggestionNotice(
              `Horário reservado para você: ${activePending.displayText}. Preencha seus dados abaixo para confirmar.`,
            );
            shouldScrollToClientRef.current = true;
          } else {
            setSelectedStart(null);
            setSuggestionNotice(null);
            setNextAvailable(null);
            setSuggestionWarning(
              'O horário sugerido acabou de ser reservado. Buscamos uma nova sugestão para você.',
            );
            setSuggestionDismissed(false);
            setRefreshNextNonce((n) => n + 1);
          }
        }
      })
      .catch(() => {
        if (reqId !== availReqIdRef.current) return;
        setSlots([]);
        if (pendingSuggestionRef.current) {
          pendingSuggestionRef.current = null;
          setSelectedStart(null);
          setSuggestionWarning('Não foi possível validar o horário sugerido. Tente novamente.');
          setSuggestionDismissed(false);
        }
      })
      .finally(() => {
        if (reqId === availReqIdRef.current) setSlotsLoading(false);
      });
  }, [open, selectedServiceId, selectedProfId, selectedDate, shop.slug, revalidateNonce]);

  // Smoothly scroll to and focus the client identification fields after auto-selecting a suggested slot
  useEffect(() => {
    if (selectedStart === null || !shouldScrollToClientRef.current) return;
    shouldScrollToClientRef.current = false;
    const timer = window.setTimeout(() => {
      clientSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      clientNameRef.current?.focus({ preventScroll: true });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [selectedStart]);

  const handleApplySuggestion = (suggestion: NextAvailableSlot) => {
    manualNavRef.current = true;
    pendingSuggestionRef.current = suggestion;
    setBookingError(null);
    setSuggestionWarning(null);
    setSuggestionNotice(null);
    setSuggestionDismissed(true);
    setSelectedProfId(suggestion.professionalId);
    setSelectedDate(suggestion.date);
    setSelectedStart(null);
    setRevalidateNonce((n) => n + 1);
  };

  const handleManualProfChange = (profId: number | null) => {
    manualNavRef.current = true;
    pendingSuggestionRef.current = null;
    setSuggestionNotice(null);
    setSuggestionWarning(null);
    setSelectedProfId(profId);
  };

  const handleManualDateChange = (dateKey: string) => {
    if (!dateKey) return;
    manualNavRef.current = true;
    pendingSuggestionRef.current = null;
    setSuggestionNotice(null);
    setSuggestionWarning(null);
    setSelectedDate(dateKey);
  };

  const handleManualServiceChange = (serviceId: number) => {
    manualNavRef.current = false;
    pendingSuggestionRef.current = null;
    setSuggestionNotice(null);
    setSuggestionWarning(null);
    setSuggestionDismissed(false);
    setSelectedServiceId(serviceId);
  };

  useEffect(() => {
    if (!ticket) {
      setTicketQr(null);
      return;
    }
    QRCode.toDataURL(
      `${ticket.code}|${ticket.barbershopName}|${ticket.date}|${minutesToTime(ticket.startMinutes)}`,
      { width: 148, margin: 1 },
    )
      .then(setTicketQr)
      .catch(() => setTicketQr(null));
  }, [ticket]);

  const groupedSlots = useMemo(() => {
    const visible = showAllSlots ? slots : slots.slice(0, 9);
    return {
      morning: visible.filter((s) => s.startMinutes < 12 * 60),
      afternoon: visible.filter((s) => s.startMinutes >= 12 * 60 && s.startMinutes < 18 * 60),
      evening: visible.filter((s) => s.startMinutes >= 18 * 60),
    };
  }, [slots, showAllSlots]);

  const selectedService = services.find((s) => s.id === selectedServiceId) || null;
  const selectedProf = professionals.find((p) => p.id === selectedProfId) || null;
  const accent = shop.accentColor || '#6842FF';
  const earliestSlot = slots[0]?.startMinutes ?? null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedService || selectedStart === null) {
      setBookingError('Selecione um horário disponível para continuar.');
      return;
    }
    setBookingError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ticket: BookingTicket }>(
        `/api/public/${encodeURIComponent(shop.slug)}/appointments`,
        {
          method: 'POST',
          body: JSON.stringify({
            serviceId: selectedService.id,
            professionalId: selectedProfId,
            date: selectedDate,
            startMinutes: selectedStart,
            clientName,
            clientWhatsapp,
            clientEmail: clientEmail || null,
            notes,
          }),
        },
      );
      setTicket(res.ticket);
      setNotes('');
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : 'Não foi possível concluir sua reserva.');
      const profParam = selectedProfId === null ? 'any' : String(selectedProfId);
      apiRequest<{ slots: SlotOption[] }>(
        `/api/public/${encodeURIComponent(shop.slug)}/availability?date=${selectedDate}&serviceId=${selectedService.id}&professionalId=${profParam}`,
      )
        .then((r) => setSlots(r.slots))
        .catch(() => {});
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      variant="drawer"
      title={ticket ? 'Comprovante digital' : 'Reservar horário'}
      description={ticket ? 'Guarde o código da sua solicitação.' : shop.name}
    >
      {ticket ? (
        <motion.div
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.4, ease: EDITORIAL_EASE }}
          className="space-y-5"
        >
          {/* Premium digital ticket */}
          <div className="rounded-[28px] bg-[#141416] text-white overflow-hidden relative shadow-xl">
            <div className="p-6 text-center space-y-2">
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: 'spring', stiffness: 280, damping: 18 }}
                className="h-12 w-12 rounded-full bg-[#B8F36B] text-[#141416] mx-auto inline-flex items-center justify-center"
              >
                <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
              </motion.div>
              <p className="text-xs font-semibold text-[#B8F36B]">
                {ticket.status === 'confirmed'
                  ? 'Reserva confirmada'
                  : 'Aguardando confirmação da barbearia'}
              </p>
              <p className="font-mono text-2xl font-bold tracking-[0.18em]">{ticket.code}</p>
              <p className="text-xs text-white/65">{ticket.barbershopName}</p>
            </div>

            <div className="relative flex items-center">
              <span className="h-5 w-5 -ml-2.5 rounded-full bg-white dark:bg-[#141416] shrink-0" />
              <div className="flex-1 border-t border-dashed border-white/25" />
              <span className="h-5 w-5 -mr-2.5 rounded-full bg-white dark:bg-[#141416] shrink-0" />
            </div>

            <div className="p-6 space-y-3 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-white/60">Serviço</span>
                <span className="font-semibold text-right">{ticket.serviceName}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-white/60">Profissional</span>
                <span className="font-semibold text-right">{ticket.professionalName}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-white/60">Data</span>
                <span className="font-semibold capitalize text-right">
                  {formatDateLongBR(ticket.date)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-white/60">Horário</span>
                <span className="font-mono font-semibold tabular-nums text-[#B8F36B]">
                  {minutesToTime(ticket.startMinutes)} – {minutesToTime(ticket.endMinutes)}
                </span>
              </div>
              <div className="flex justify-between gap-3 pt-3 border-t border-white/10">
                <span className="text-white/60">Valor</span>
                <span className="font-display font-bold text-lg tabular-nums">
                  {formatCurrencyBRL(ticket.priceCents)}
                </span>
              </div>
              {ticket.barbershopAddress && (
                <p className="text-xs text-white/55 pt-1">{ticket.barbershopAddress}</p>
              )}
              {ticketQr && (
                <div className="pt-3 flex justify-center">
                  <img
                    src={ticketQr}
                    alt={`QR Code da reserva ${ticket.code}`}
                    className="h-28 w-28 rounded-2xl bg-white p-2"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Ticket utility actions */}
          <div className="grid grid-cols-2 gap-2 text-xs font-semibold">
            <a
              href={buildGoogleCalendarUrl(ticket)}
              target="_blank"
              rel="noopener noreferrer"
              className="py-2.5 px-3 rounded-xl bg-[#F0F0F2] dark:bg-[#1E1E24] inline-flex items-center justify-center gap-1.5 hover:opacity-85 transition-opacity"
            >
              <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Google Agenda
            </a>
            <button
              type="button"
              onClick={() => downloadIcsFile(ticket)}
              className="py-2.5 px-3 rounded-xl bg-[#F0F0F2] dark:bg-[#1E1E24] inline-flex items-center justify-center gap-1.5 hover:opacity-85 transition-opacity"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Salvar no calendário
            </button>
            {ticket.barbershopAddress && (
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ticket.barbershopAddress)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="py-2.5 px-3 rounded-xl bg-[#F0F0F2] dark:bg-[#1E1E24] inline-flex items-center justify-center gap-1.5 hover:opacity-85 transition-opacity"
              >
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                Abrir localização
              </a>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="py-2.5 px-3 rounded-xl bg-[#F0F0F2] dark:bg-[#1E1E24] inline-flex items-center justify-center gap-1.5 hover:opacity-85 transition-opacity"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              Salvar comprovante
            </button>
          </div>

          {ticket.barbershopWhatsapp && (
            <a
              href={buildWhatsappUrl(
                ticket.barbershopWhatsapp,
                `Olá ${ticket.barbershopName}! Solicitei um agendamento:\nCódigo: *${ticket.code}*\nServiço: ${ticket.serviceName}\nProfissional: ${ticket.professionalName}\nData: ${formatDateShortBR(ticket.date)} às ${minutesToTime(ticket.startMinutes)}\nValor: ${formatCurrencyBRL(ticket.priceCents)}\nCliente: ${ticket.clientName}`,
              )}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-3.5 rounded-2xl bg-[#16A875] text-white text-sm font-bold inline-flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
            >
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
              Compartilhar pelo WhatsApp
            </a>
          )}

          <button
            type="button"
            onClick={() => {
              setTicket(null);
              setSelectedStart(null);
            }}
            className="w-full py-3 rounded-2xl border border-[#141416]/12 dark:border-white/15 text-xs font-semibold hover:bg-[#F0F0F2] dark:hover:bg-white/8 transition-colors"
          >
            Fazer outro agendamento
          </button>
        </motion.div>
      ) : (
        <form onSubmit={handleConfirm} className="space-y-6 pb-2">
          {/* Compact sticky service summary */}
          {selectedService && (
            <div className="p-4 rounded-2xl bg-[#F0F0F2] dark:bg-[#1D1D22] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display font-bold text-sm truncate">{selectedService.name}</p>
                <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                  {selectedService.durationMinutes} min · {formatCurrencyBRL(selectedService.priceCents)}
                </p>
              </div>
              <select
                aria-label="Trocar serviço"
                value={selectedServiceId ?? ''}
                onChange={(e) => handleManualServiceChange(Number(e.target.value))}
                className="text-xs font-semibold bg-white dark:bg-[#141416] border border-[#141416]/10 dark:border-white/12 rounded-xl px-2.5 py-1.5 max-w-[130px]"
              >
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Suggestion validation notices */}
          {suggestionWarning && (
            <div
              role="alert"
              className="rounded-2xl border border-[#F5A524]/40 bg-[#F5A524]/12 px-4 py-3 text-xs font-medium text-[#8C5800] dark:text-[#FCD34D]"
            >
              {suggestionWarning}
            </div>
          )}
          {suggestionNotice && !suggestionWarning && (
            <div
              role="status"
              className="rounded-2xl border border-[#16A875]/35 bg-[#16A875]/10 px-4 py-3 text-xs font-medium text-[#0E6B4B] dark:text-[#6EE7B7] flex items-start gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{suggestionNotice}</span>
            </div>
          )}

          {/* Smart next available suggestion banner */}
          {!nextLoading && nextAvailable && !suggestionDismissed && (
            <div className="rounded-2xl border border-[#6842FF]/20 bg-[#EAE5FF]/55 dark:bg-[#6842FF]/12 p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 h-7 w-7 rounded-xl bg-[#6842FF] text-white inline-flex items-center justify-center shrink-0">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#6842FF] dark:text-[#C4B5FD]">
                    Próximo horário disponível
                  </p>
                  <p className="font-display text-sm font-bold text-[#141416] dark:text-white mt-0.5">
                    {nextAvailable.displayText}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleApplySuggestion(nextAvailable)}
                  className="rounded-full bg-[#141416] dark:bg-white text-white dark:text-[#141416] px-4 py-1.5 text-xs font-semibold hover:bg-[#6842FF] hover:text-white transition-colors cursor-pointer"
                >
                  Selecionar horário
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAllSlots(true);
                    setSuggestionDismissed(true);
                  }}
                  className="rounded-full border border-[#141416]/15 dark:border-white/20 px-3.5 py-1.5 text-xs font-semibold text-[#141416] dark:text-white hover:bg-white/60 dark:hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Ver outras opções
                </button>
              </div>
            </div>
          )}

          {/* Circular barber selector + "Primeiro horário disponível" */}
          <div className="space-y-2.5">
            <p className="text-xs font-bold">Profissional</p>
            <div className="flex items-start gap-3 overflow-x-auto no-scrollbar pb-1">
              <button
                type="button"
                onClick={() => handleManualProfChange(null)}
                aria-pressed={selectedProfId === null}
                className="flex flex-col items-center gap-1.5 shrink-0 w-18 text-center"
              >
                <span
                  className={`h-14 w-14 rounded-full inline-flex items-center justify-center border-2 transition-colors ${
                    selectedProfId === null
                      ? 'bg-[#6842FF] border-[#6842FF] text-white'
                      : 'bg-[#F0F0F2] dark:bg-[#1D1D22] border-transparent text-[#5F5F68] dark:text-[#A0A0AA]'
                  }`}
                >
                  <Sparkles className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="text-[11px] font-semibold leading-tight">Primeiro livre</span>
              </button>

              {professionals.map((p) => {
                const active = selectedProfId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleManualProfChange(p.id)}
                    aria-pressed={active}
                    className="flex flex-col items-center gap-1.5 shrink-0 w-16 text-center"
                  >
                    <span
                      className={`p-0.5 rounded-full border-2 transition-colors ${
                        active ? 'border-[#6842FF]' : 'border-transparent'
                      }`}
                    >
                      <Avatar src={p.photoUrl} name={getProfessionalDisplayName(p)} size="md" rounded="full" />
                    </span>
                    <span className="text-[11px] font-semibold truncate w-full">
                      {getProfessionalDisplayName(p).split(' ')[0]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Horizontal interactive calendar strip */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                Data
              </p>
              <button
                type="button"
                onClick={() => setShowFullCalendar((v) => !v)}
                className="text-[11px] font-semibold text-[#6842FF] hover:underline"
              >
                {showFullCalendar ? 'Fechar calendário' : 'Calendário completo'}
              </button>
            </div>

            {showFullCalendar ? (
              <input
                type="date"
                aria-label="Selecionar data no calendário"
                min={shopTodayKey}
                value={selectedDate}
                onChange={(e) => handleManualDateChange(e.target.value)}
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
              />
            ) : (
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                {dateStrip.map((d) => {
                  const active = selectedDate === d.key;
                  return (
                    <button
                      key={d.key}
                      type="button"
                      disabled={!d.enabled}
                      onClick={() => handleManualDateChange(d.key)}
                      aria-pressed={active}
                      style={active ? { backgroundColor: accent, borderColor: accent } : undefined}
                      className={`min-w-[60px] py-2.5 px-2 rounded-2xl border text-center shrink-0 transition-colors disabled:opacity-35 ${
                        active
                          ? 'text-white'
                          : 'border-[#141416]/10 dark:border-white/12 hover:bg-[#F0F0F2] dark:hover:bg-[#1D1D22]'
                      }`}
                    >
                      <span className="block text-[10px] font-medium opacity-80">{d.weekday}</span>
                      <span className="block font-display text-sm font-bold tabular-nums mt-0.5">
                        {d.dayNum}
                      </span>
                      {d.enabled && (
                        <span
                          aria-hidden="true"
                          className={`block h-1 w-1 rounded-full mx-auto mt-1 ${
                            active ? 'bg-[#B8F36B]' : 'bg-[#16A875]'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Collapsible Manhã / Tarde / Noite slots */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold inline-flex items-center gap-1.5">
                <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
                Horários disponíveis
              </p>
              {slots.length > 9 && (
                <button
                  type="button"
                  onClick={() => setShowAllSlots((v) => !v)}
                  className="text-[11px] font-semibold text-[#6842FF] hover:underline"
                >
                  {showAllSlots ? 'Mostrar menos' : `Ver todos (${slots.length})`}
                </button>
              )}
            </div>

            {slotsLoading ? (
              <div className="grid grid-cols-4 gap-2">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-9 rounded-xl bg-[#F0F0F2] dark:bg-[#1D1D22] animate-pulse"
                  />
                ))}
              </div>
            ) : slots.length === 0 ? (
              <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] py-3">
                Nenhum horário livre nesta data. Experimente outro dia ou profissional.
              </p>
            ) : (
              <div className="space-y-2.5">
                {(
                  [
                    { key: 'morning' as const, label: 'Manhã', list: groupedSlots.morning },
                    { key: 'afternoon' as const, label: 'Tarde', list: groupedSlots.afternoon },
                    { key: 'evening' as const, label: 'Noite', list: groupedSlots.evening },
                  ]
                )
                  .filter((g) => g.list.length > 0)
                  .map((group) => {
                    const isOpen = openGroups[group.key];
                    return (
                      <div key={group.key} className="space-y-2">
                        <button
                          type="button"
                          onClick={() =>
                            setOpenGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                          }
                          aria-expanded={isOpen}
                          className="w-full flex items-center justify-between text-[11px] font-semibold text-[#5F5F68] dark:text-[#A0A0AA]"
                        >
                          <span>
                            {group.label} · {group.list.length}
                          </span>
                          <ChevronDown
                            className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                          />
                        </button>
                        {isOpen && (
                          <div className="grid grid-cols-4 gap-2">
                            {group.list.map((s) => {
                              const active = selectedStart === s.startMinutes;
                              const isNearest = s.startMinutes === earliestSlot;
                              return (
                                <button
                                  key={s.startMinutes}
                                  type="button"
                                  onClick={() => setSelectedStart(s.startMinutes)}
                                  aria-pressed={active}
                                  style={
                                    active ? { backgroundColor: accent, borderColor: accent } : undefined
                                  }
                                  className={`py-2 rounded-xl border text-xs font-mono font-semibold tabular-nums transition-colors ${
                                    active
                                      ? 'text-white'
                                      : isNearest
                                        ? 'border-[#6842FF]/50 bg-[#EAE5FF]/45 dark:bg-[#6842FF]/15 hover:bg-[#EAE5FF]'
                                        : 'border-[#141416]/10 dark:border-white/12 hover:bg-[#F0F0F2] dark:hover:bg-[#1D1D22]'
                                  }`}
                                >
                                  {s.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          {/* Progressive identification: appears clearly once a slot is selected */}
          {selectedStart !== null && (
            <motion.div
              ref={clientSectionRef}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: EDITORIAL_EASE }}
              className="space-y-3 pt-4 border-t border-[#141416]/10 dark:border-white/10"
            >
              <div>
                <label htmlFor="bk-name" className="block text-xs font-semibold mb-1">
                  Seu nome
                </label>
                <input
                  ref={clientNameRef}
                  id="bk-name"
                  type="text"
                  required
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="Nome completo"
                  className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>
              <div>
                <label htmlFor="bk-wa" className="block text-xs font-semibold mb-1">
                  WhatsApp
                </label>
                <input
                  id="bk-wa"
                  type="tel"
                  required
                  value={clientWhatsapp}
                  onChange={(e) => setClientWhatsapp(formatPhoneBR(e.target.value))}
                  placeholder="(11) 99999-0000"
                  className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowExtraInfo((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white"
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${showExtraInfo ? 'rotate-180' : ''}`}
                />
                Adicionar informações
              </button>

              {showExtraInfo && (
                <div className="space-y-3 pt-1">
                  <div>
                    <label htmlFor="bk-email" className="block text-xs font-medium mb-1">
                      E-mail (opcional)
                    </label>
                    <input
                      id="bk-email"
                      type="email"
                      value={clientEmail}
                      onChange={(e) => setClientEmail(e.target.value)}
                      placeholder="voce@email.com"
                      className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="bk-notes" className="block text-xs font-medium mb-1">
                      Observações (opcional)
                    </label>
                    <input
                      id="bk-notes"
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Alguma preferência para o corte?"
                      className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    />
                  </div>
                </div>
              )}
            </motion.div>
          )}

          {bookingError && (
            <p role="alert" className="text-xs font-medium text-[#C9363B] dark:text-[#F87171]">
              {bookingError}
            </p>
          )}

          {/* Persistent summary & confirm action */}
          <div className="sticky bottom-0 pt-3 bg-white dark:bg-[#141416] border-t border-[#141416]/8 dark:border-white/8 space-y-2.5">
            {selectedService && (
              <div className="flex items-center justify-between gap-3 text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                <div className="min-w-0">
                  <p className="font-semibold text-[#141416] dark:text-white truncate">
                    {selectedService.name} ·{' '}
                    {selectedProf ? selectedProf.name.split(' ')[0] : 'Primeiro livre'}
                  </p>
                  <p className="truncate tabular-nums">
                    {formattedSelectedDateSummary}
                    {selectedStart !== null ? ` · às ${minutesToTime(selectedStart)}` : ''}
                  </p>
                </div>
                <span className="font-mono font-bold text-[#141416] dark:text-white tabular-nums shrink-0">
                  {formatCurrencyBRL(selectedService.priceCents)}
                </span>
              </div>
            )}
            <button
              type="submit"
              disabled={submitting || selectedStart === null}
              style={{ backgroundColor: accent }}
              className="w-full py-3.5 rounded-2xl text-white text-sm font-bold hover:opacity-90 transition-opacity disabled:opacity-45"
            >
              {submitting ? 'Confirmando reserva...' : 'Confirmar agendamento'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
