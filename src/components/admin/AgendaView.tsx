import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, GripVertical, Plus, Search } from 'lucide-react';
import { Avatar } from '../ui/Avatar.tsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.tsx';
import { AppointmentStatusText } from '../ui/StatusText.tsx';
import {
  addDays,
  DAY_LABELS,
  formatCurrencyBRL,
  formatDateLongBR,
  formatDateShortBR,
  getMonthGrid,
  getProfessionalDisplayName,
  getWeekDates,
  minutesToTime,
  parseDateKey,
  toDateKey,
} from '../../utils/scheduling.ts';
import type { Appointment, AppointmentStatus, DayKey, WorkspacePayload } from '../../types/index.ts';

type CalendarMode = 'day' | 'week' | 'month' | 'timeline';
type TimelineZoom = 'compact' | 'default' | 'detailed';

interface AgendaViewProps {
  workspace: WorkspacePayload;
  defaultMode?: CalendarMode;
  onSelectAppointment: (appt: Appointment) => void;
  onRescheduleAppointment?: (
    id: number,
    patch: { date: string; startMinutes: number; professionalId: number },
  ) => Promise<void>;
  onNewAppointment: (defaults?: { date?: string; professionalId?: number | null }) => void;
}

const HOURS = Array.from({ length: 14 }, (_, i) => i + 8); // 08:00 to 21:00
const START_BASE = HOURS[0] * 60;
const TOTAL_SPAN = HOURS.length * 60;

const ZOOM_WIDTHS: Record<TimelineZoom, string> = {
  compact: 'min-w-[840px]',
  default: 'min-w-[1080px]',
  detailed: 'min-w-[1560px]',
};

interface PendingDrop {
  appt: Appointment;
  targetProfId: number;
  targetProfName: string;
  targetStartMinutes: number;
}

export function AgendaView({
  workspace,
  defaultMode = 'day',
  onSelectAppointment,
  onRescheduleAppointment,
  onNewAppointment,
}: AgendaViewProps) {
  const { professionals, services, appointments } = workspace;
  const [mode, setMode] = useState<CalendarMode>(defaultMode);
  const [zoom, setZoom] = useState<TimelineZoom>('default');
  const [anchorDate, setAnchorDate] = useState(() => toDateKey(new Date()));
  const [filterProf, setFilterProf] = useState<string>('all');
  const [filterService, setFilterService] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<AppointmentStatus | 'all'>('all');
  const [search, setSearch] = useState('');

  // Live current-time indicator
  const [nowMins, setNowMins] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  useEffect(() => {
    const id = window.setInterval(() => {
      const d = new Date();
      setNowMins(d.getHours() * 60 + d.getMinutes());
    }, 30000);
    return () => window.clearInterval(id);
  }, []);

  // Drag-and-drop state
  const [dragApptId, setDragApptId] = useState<number | null>(null);
  const [hoverTarget, setHoverTarget] = useState<{ profId: number; startMinutes: number } | null>(null);
  const [pendingDrop, setPendingDrop] = useState<PendingDrop | null>(null);
  const [dropBusy, setDropBusy] = useState(false);

  const activeProfs = useMemo(() => {
    const list = professionals.filter((p) => p.isActive);
    return filterProf === 'all' ? list : list.filter((p) => String(p.id) === filterProf);
  }, [professionals, filterProf]);

  const filteredAppointments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return appointments.filter((a) => {
      if (filterProf !== 'all' && String(a.professionalId) !== filterProf) return false;
      if (filterService !== 'all' && String(a.serviceId) !== filterService) return false;
      if (filterStatus !== 'all' && a.status !== filterStatus) return false;
      if (q && !a.clientName.toLowerCase().includes(q) && !a.code.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [appointments, filterProf, filterService, filterStatus, search]);

  const stepDate = (dir: -1 | 1) => {
    if (mode === 'day' || mode === 'timeline') {
      setAnchorDate((d) => addDays(d, dir));
    } else if (mode === 'week') {
      setAnchorDate((d) => addDays(d, dir * 7));
    } else {
      const parsed = parseDateKey(anchorDate);
      parsed.setMonth(parsed.getMonth() + dir);
      setAnchorDate(toDateKey(parsed));
    }
  };

  const weekDates = useMemo(() => getWeekDates(anchorDate), [anchorDate]);
  const anchorParsed = parseDateKey(anchorDate);
  const monthGrid = useMemo(
    () => getMonthGrid(anchorParsed.getFullYear(), anchorParsed.getMonth()),
    [anchorParsed.getFullYear(), anchorParsed.getMonth()],
  );
  const monthTitle = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
  }).format(anchorParsed);

  const dayAppts = useMemo(
    () =>
      filteredAppointments
        .filter((a) => a.date === anchorDate)
        .sort((a, b) => a.startMinutes - b.startMinutes),
    [filteredAppointments, anchorDate],
  );

  const isToday = anchorDate === toDateKey(new Date());
  const nowLinePct = ((nowMins - START_BASE) / TOTAL_SPAN) * 100;
  const showNowLine = isToday && nowLinePct >= 0 && nowLinePct <= 100;

  const snapMinutesFromPointer = (clientX: number, rect: DOMRect): number => {
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const rawMins = START_BASE + ratio * TOTAL_SPAN;
    const snapped = Math.round(rawMins / 15) * 15;
    return Math.max(START_BASE, Math.min(START_BASE + TOTAL_SPAN - 30, snapped));
  };

  const handleConfirmDrop = async () => {
    if (!pendingDrop || !onRescheduleAppointment) return;
    setDropBusy(true);
    try {
      await onRescheduleAppointment(pendingDrop.appt.id, {
        date: anchorDate,
        startMinutes: pendingDrop.targetStartMinutes,
        professionalId: pendingDrop.targetProfId,
      });
    } finally {
      setDropBusy(false);
      setPendingDrop(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & mode switch */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em]">
            Agenda
          </h1>
          <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] capitalize">
            {mode === 'month'
              ? monthTitle
              : mode === 'week'
                ? `${formatDateShortBR(weekDates[0])} – ${formatDateShortBR(weekDates[6])}`
                : formatDateLongBR(anchorDate)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center p-1 rounded-xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10">
            {[
              { id: 'day' as const, label: 'Diário' },
              { id: 'week' as const, label: 'Semanal' },
              { id: 'month' as const, label: 'Mensal' },
              { id: 'timeline' as const, label: 'Linha do tempo' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMode(m.id)}
                aria-pressed={mode === m.id}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  mode === m.id
                    ? 'bg-[#141416] text-white dark:bg-[#6842FF]'
                    : 'text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => stepDate(-1)}
              aria-label="Período anterior"
              className="h-9 w-9 inline-flex items-center justify-center rounded-xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 hover:bg-[#F0F0F2] dark:hover:bg-[#1F1F26]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(toDateKey(new Date()))}
              className="h-9 px-3 rounded-xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 text-xs font-semibold hover:bg-[#F0F0F2] dark:hover:bg-[#1F1F26] whitespace-nowrap"
            >
              Hoje
            </button>
            <button
              type="button"
              onClick={() => stepDate(1)}
              aria-label="Próximo período"
              className="h-9 w-9 inline-flex items-center justify-center rounded-xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 hover:bg-[#F0F0F2] dark:hover:bg-[#1F1F26]"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => onNewAppointment({ date: anchorDate })}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#6842FF] hover:bg-[#5732EB] text-white text-xs font-semibold whitespace-nowrap transition-colors"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Novo horário
          </button>
        </div>
      </div>

      {/* Filters toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="h-4 w-4 text-[#5F5F68] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              aria-label="Pesquisar cliente"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar cliente ou código..."
              className="korte-input w-full rounded-xl pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <select
            aria-label="Filtrar por profissional"
            value={filterProf}
            onChange={(e) => setFilterProf(e.target.value)}
            className="korte-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="all">Todos os profissionais</option>
            {professionals.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {getProfessionalDisplayName(p)}
              </option>
            ))}
          </select>
          <select
            aria-label="Filtrar por serviço"
            value={filterService}
            onChange={(e) => setFilterService(e.target.value)}
            className="korte-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="all">Todos os serviços</option>
            {services.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filtrar por situação"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value as AppointmentStatus | 'all')}
            className="korte-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="all">Todas as situações</option>
            <option value="pending">Pendente</option>
            <option value="confirmed">Confirmado</option>
            <option value="in_progress">Em atendimento</option>
            <option value="awaiting_payment">Aguardando pagamento</option>
            <option value="completed">Concluído</option>
            <option value="canceled">Cancelado</option>
            <option value="no_show">Não compareceu</option>
          </select>
        </div>

        {mode === 'timeline' && (
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#F0F0F2] dark:bg-[#19191E] text-[11px] font-semibold">
            {(
              [
                { id: 'compact', label: 'Compacto' },
                { id: 'default', label: 'Padrão' },
                { id: 'detailed', label: 'Detalhado' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setZoom(opt.id)}
                aria-pressed={zoom === opt.id}
                className={`px-2.5 py-1 rounded-lg transition-colors whitespace-nowrap ${
                  zoom === opt.id
                    ? 'bg-white dark:bg-[#141416] text-[#141416] dark:text-white shadow-xs'
                    : 'text-[#5F5F68] dark:text-[#A0A0AA]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Mode: DAY */}
      {mode === 'day' && (
        <div className="overflow-x-auto pb-2">
          {activeProfs.length === 0 ? (
            <div className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 p-10 text-center text-sm text-[#5F5F68] dark:text-[#A0A0AA]">
              Cadastre ao menos um profissional ativo em Equipe para visualizar as colunas da agenda.
            </div>
          ) : (
            <div
              className="grid gap-4 min-w-[680px]"
              style={{ gridTemplateColumns: `repeat(${activeProfs.length}, minmax(220px, 1fr))` }}
            >
              {activeProfs.map((prof) => {
                const items = dayAppts.filter((a) => a.professionalId === prof.id);
                return (
                  <div
                    key={prof.id}
                    className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 flex flex-col overflow-hidden"
                  >
                    <div className="px-4 py-3.5 border-b border-[#141416]/8 dark:border-white/8 flex items-center justify-between gap-2 bg-[#FAFAF8] dark:bg-[#121216]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar src={prof.photoUrl} name={prof.name} size="sm" />
                        <div className="min-w-0">
                          <p className="text-sm font-bold truncate">{prof.name}</p>
                          <p className="text-[11px] text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                            {items.filter((i) => i.status !== 'canceled').length} reservas
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onNewAppointment({ date: anchorDate, professionalId: prof.id })
                        }
                        aria-label={`Novo horário para ${prof.name}`}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[#5F5F68] hover:text-[#6842FF] hover:bg-[#6842FF]/10"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="p-3 space-y-2 flex-1 min-h-[260px]">
                      {items.length === 0 ? (
                        <p className="py-12 text-center text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                          Agenda livre
                        </p>
                      ) : (
                        items.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => onSelectAppointment(a)}
                            className={`w-full text-left p-3.5 rounded-2xl transition-colors ${
                              a.status === 'canceled'
                                ? 'bg-[#F0F0F2] dark:bg-[#1F1F26] opacity-50'
                                : 'bg-[#F0F0F2] dark:bg-[#1F1F26] hover:bg-[#E5E5EB] dark:hover:bg-[#272730]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                              <span>
                                {minutesToTime(a.startMinutes)} – {minutesToTime(a.endMinutes)}
                              </span>
                              <span className="font-semibold text-[#141416] dark:text-white">
                                {formatCurrencyBRL(a.priceCentsSnapshot)}
                              </span>
                            </div>
                            <p className="mt-1 text-sm font-bold truncate">{a.clientName}</p>
                            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] truncate">
                              {a.serviceNameSnapshot}
                            </p>
                            <div className="mt-2">
                              <AppointmentStatusText status={a.status} />
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Mode: WEEK */}
      {mode === 'week' && (
        <div className="overflow-x-auto pb-2">
          <div className="grid grid-cols-7 gap-2.5 min-w-[820px]">
            {weekDates.map((dk) => {
              const d = parseDateKey(dk);
              const dayKey = String(d.getDay()) as DayKey;
              const todayFlag = dk === toDateKey(new Date());
              const list = filteredAppointments
                .filter((a) => a.date === dk)
                .sort((a, b) => a.startMinutes - b.startMinutes);
              return (
                <div
                  key={dk}
                  className="rounded-2xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 p-3 min-h-[300px] flex flex-col gap-2"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setAnchorDate(dk);
                      setMode('day');
                    }}
                    className="text-left pb-2 border-b border-[#141416]/6 dark:border-white/6"
                  >
                    <span className="text-[11px] font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
                      {DAY_LABELS[dayKey].short}
                    </span>
                    <span
                      className={`block font-display text-base font-bold tabular-nums ${
                        todayFlag ? 'text-[#6842FF] dark:text-[#B8F36B]' : ''
                      }`}
                    >
                      {d.getDate()}
                    </span>
                  </button>
                  {list.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => onSelectAppointment(a)}
                      className={`w-full text-left p-2 rounded-xl text-[11px] transition-colors ${
                        a.status === 'canceled'
                          ? 'bg-[#F0F0F2] dark:bg-[#1F1F26] opacity-45 line-through'
                          : a.status === 'completed'
                            ? 'bg-[#16A875]/12 text-[#0D6B4A] dark:text-[#B8F36B]'
                            : a.status === 'confirmed'
                              ? 'bg-[#6842FF]/12 text-[#4524D4] dark:text-[#C8B9FF]'
                              : 'bg-[#F5A524]/14 text-[#8F5905] dark:text-[#FCD34D]'
                      }`}
                    >
                      <span className="font-mono font-semibold tabular-nums">
                        {minutesToTime(a.startMinutes)}
                      </span>{' '}
                      <span className="font-semibold truncate block">{a.clientName}</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Mode: MONTH */}
      {mode === 'month' && (
        <div className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[#141416]/8 dark:border-white/8 text-[11px] font-semibold text-[#5F5F68] dark:text-[#A0A0AA] bg-[#FAFAF8] dark:bg-[#121216]">
            {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((l) => (
              <div key={l} className="px-3 py-2.5 text-center">
                {l}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-[#141416]/6 dark:divide-white/6">
            {monthGrid.map((dk, idx) => {
              if (!dk) {
                return <div key={`empty-${idx}`} className="min-h-[86px] bg-[#FAFAF8]/50 dark:bg-[#0E0E11]/30" />;
              }
              const list = filteredAppointments.filter((a) => a.date === dk && a.status !== 'canceled');
              const todayFlag = dk === toDateKey(new Date());
              return (
                <button
                  key={dk}
                  type="button"
                  onClick={() => {
                    setAnchorDate(dk);
                    setMode('day');
                  }}
                  className="min-h-[86px] p-2.5 text-left hover:bg-[#F0F0F2] dark:hover:bg-[#1F1F26] transition-colors flex flex-col justify-between"
                >
                  <span
                    className={`text-xs font-semibold tabular-nums ${
                      todayFlag ? 'text-[#6842FF] dark:text-[#B8F36B] font-bold' : ''
                    }`}
                  >
                    {parseDateKey(dk).getDate()}
                  </span>
                  {list.length > 0 && (
                    <span className="text-[11px] font-medium text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                      {list.length} {list.length === 1 ? 'reserva' : 'reservas'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Mode: TIMELINE (horizontal per professional with live time line + drag & drop rescheduling) */}
      {mode === 'timeline' && (
        <div className="space-y-2.5">
          {onRescheduleAppointment && (
            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] inline-flex items-center gap-1.5">
              <GripVertical className="h-3.5 w-3.5 text-[#6842FF]" aria-hidden="true" />
              Arraste qualquer atendimento para outro horário ou profissional — a alteração é validada automaticamente pelo servidor.
            </p>
          )}
          <div className="overflow-x-auto rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10">
            <div className={ZOOM_WIDTHS[zoom]}>
              <div className="grid grid-cols-[190px_1fr] border-b border-[#141416]/8 dark:border-white/8 bg-[#FAFAF8] dark:bg-[#121216]">
                <div className="px-4 py-3 text-xs font-semibold text-[#5F5F68] dark:text-[#A0A0AA]">
                  Profissional
                </div>
                <div className="relative grid" style={{ gridTemplateColumns: `repeat(${HOURS.length}, 1fr)` }}>
                  {HOURS.map((h) => (
                    <div
                      key={h}
                      className="px-1.5 py-3 text-[11px] font-mono text-[#5F5F68] dark:text-[#A0A0AA] border-l border-[#141416]/6 dark:border-white/6 tabular-nums"
                    >
                      {String(h).padStart(2, '0')}h
                    </div>
                  ))}
                  {showNowLine && (
                    <div
                      style={
                        nowLinePct > 92
                          ? { right: '4px' }
                          : nowLinePct < 6
                            ? { left: '4px' }
                            : { left: `${nowLinePct}%`, transform: 'translateX(-50%)' }
                      }
                      className="absolute top-1 px-1.5 py-0.5 rounded bg-[#6842FF] text-white font-mono text-[9px] font-semibold pointer-events-none z-20"
                    >
                      {minutesToTime(nowMins)}
                    </div>
                  )}
                </div>
              </div>

              {activeProfs.map((prof) => {
                const items = dayAppts.filter(
                  (a) => a.professionalId === prof.id && a.status !== 'canceled',
                );
                const isHoverRow = hoverTarget?.profId === prof.id;
                return (
                  <div
                    key={prof.id}
                    className="grid grid-cols-[190px_1fr] border-b last:border-b-0 border-[#141416]/6 dark:border-white/6 h-[74px]"
                  >
                    <div className="px-4 flex items-center gap-2.5 border-r border-[#141416]/6 dark:border-white/6 min-w-0">
                      <Avatar src={prof.photoUrl} name={prof.name} size="xs" />
                      <div className="min-w-0">
                        <span className="block text-xs font-bold truncate">{prof.name}</span>
                        <span className="block text-[10px] text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                          {items.length} {items.length === 1 ? 'reserva' : 'reservas'}
                        </span>
                      </div>
                    </div>

                    <div
                      className="relative"
                      onDragOver={(e) => {
                        if (!onRescheduleAppointment || dragApptId === null) return;
                        e.preventDefault();
                        const rect = e.currentTarget.getBoundingClientRect();
                        const mins = snapMinutesFromPointer(e.clientX, rect);
                        setHoverTarget({ profId: prof.id, startMinutes: mins });
                      }}
                      onDragLeave={() => {
                        if (isHoverRow) setHoverTarget(null);
                      }}
                      onDrop={(e) => {
                        if (!onRescheduleAppointment || dragApptId === null) return;
                        e.preventDefault();
                        const dragged = dayAppts.find((a) => a.id === dragApptId);
                        const rect = e.currentTarget.getBoundingClientRect();
                        const targetStartMinutes = snapMinutesFromPointer(e.clientX, rect);
                        setDragApptId(null);
                        setHoverTarget(null);
                        if (!dragged) return;
                        if (
                          dragged.professionalId === prof.id &&
                          dragged.startMinutes === targetStartMinutes
                        ) {
                          return;
                        }
                        setPendingDrop({
                          appt: dragged,
                          targetProfId: prof.id,
                          targetProfName: prof.name,
                          targetStartMinutes,
                        });
                      }}
                    >
                      <div
                        className="absolute inset-0 grid pointer-events-none"
                        style={{ gridTemplateColumns: `repeat(${HOURS.length}, 1fr)` }}
                      >
                        {HOURS.map((h) => (
                          <div key={h} className="border-l border-[#141416]/5 dark:border-white/5" />
                        ))}
                      </div>

                      {showNowLine && (
                        <div
                          aria-hidden="true"
                          style={{ left: `${nowLinePct}%` }}
                          className="absolute top-0 bottom-0 w-px bg-[#6842FF] pointer-events-none z-10"
                        />
                      )}

                      {isHoverRow && hoverTarget && (
                        <div
                          style={{
                            left: `${((hoverTarget.startMinutes - START_BASE) / TOTAL_SPAN) * 100}%`,
                          }}
                          className="absolute top-2 bottom-2 w-1 rounded-full bg-[#B8F36B] pointer-events-none z-20"
                        >
                          <span className="absolute -top-0.5 left-2 px-1.5 py-0.5 rounded bg-[#141416] text-[#B8F36B] font-mono text-[10px] whitespace-nowrap">
                            {minutesToTime(hoverTarget.startMinutes)}
                          </span>
                        </div>
                      )}

                      {items.map((a) => {
                        const leftPct = Math.max(0, ((a.startMinutes - START_BASE) / TOTAL_SPAN) * 100);
                        const widthPct = Math.min(
                          100 - leftPct,
                          (a.durationMinutesSnapshot / TOTAL_SPAN) * 100,
                        );
                        const canDrag =
                          Boolean(onRescheduleAppointment) &&
                          a.status !== 'completed' &&
                          a.status !== 'canceled';
                        return (
                          <button
                            key={a.id}
                            type="button"
                            draggable={canDrag}
                            onDragStart={(e) => {
                              if (!canDrag) return;
                              setDragApptId(a.id);
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', String(a.id));
                            }}
                            onDragEnd={() => {
                              setDragApptId(null);
                              setHoverTarget(null);
                            }}
                            onClick={() => onSelectAppointment(a)}
                            style={{ left: `${leftPct}%`, width: `${Math.max(widthPct, 4.2)}%` }}
                            className={`absolute top-2 bottom-2 rounded-2xl px-2.5 text-left transition-all flex flex-col justify-center overflow-hidden ${
                              canDrag ? 'cursor-grab active:cursor-grabbing' : ''
                            } ${dragApptId === a.id ? 'opacity-45 scale-[0.98]' : 'hover:brightness-105'} ${
                              a.status === 'completed'
                                ? 'bg-[#16A875] text-white'
                                : a.status === 'confirmed'
                                  ? 'bg-[#6842FF] text-white'
                                  : 'bg-[#F5A524] text-[#141416]'
                            }`}
                          >
                            <span className="text-[11px] font-bold truncate leading-tight">
                              {a.clientName}
                            </span>
                            <span className="text-[10px] font-mono opacity-85 truncate leading-tight tabular-nums">
                              {minutesToTime(a.startMinutes)} · {a.serviceNameSnapshot}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Server-validated drag-and-drop confirmation */}
      <ConfirmDialog
        open={Boolean(pendingDrop)}
        title="Confirmar reagendamento"
        description={
          pendingDrop
            ? `Mover ${pendingDrop.appt.clientName} (${pendingDrop.appt.serviceNameSnapshot}) de ${pendingDrop.appt.professionalName} às ${minutesToTime(pendingDrop.appt.startMinutes)} para ${pendingDrop.targetProfName} às ${minutesToTime(pendingDrop.targetStartMinutes)}?`
            : ''
        }
        confirmLabel="Mover horário"
        loading={dropBusy}
        onConfirm={() => void handleConfirmDrop()}
        onCancel={() => setPendingDrop(null)}
      />
    </div>
  );
}
