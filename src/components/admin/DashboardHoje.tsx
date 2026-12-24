import { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  CircleCheck,
  MessageCircle,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { Avatar } from '../ui/Avatar.tsx';
import { IntelligenceOrb } from '../ui/IntelligenceOrb.tsx';
import { CountUpValue } from '../ui/MotionPrimitives.tsx';
import { Modal } from '../ui/Modal.tsx';
import { AppointmentStatusText } from '../ui/StatusText.tsx';
import { apiRequest } from '../../lib/api.ts';
import {
  buildRevenueSeries,
  calculateDashboardMetrics,
  resolveDateRange,
  type PeriodPreset,
} from '../../utils/finance.ts';
import { computeIntelligenceReport } from '../../utils/intelligence.ts';
import { buildWhatsappUrl } from '../../utils/media.ts';
import {
  DEFAULT_TIMEZONE,
  formatCurrencyBRL,
  formatDateLongBR,
  getGreeting,
  getTodayKeyInZone,
  minutesToTime,
} from '../../utils/scheduling.ts';
import {
  comparePeriodMetrics,
  computeOnboardingChecklist,
  resolveFinanceConfig,
  type UnifiedKpisReport,
} from '../../utils/erpFinance.ts';
import {
  buildClientSummaries,
  computeTodayOpportunities,
  resolveCrmConfig,
  type RetentionOpportunity,
} from '../../utils/crm.ts';
import { WhatsAppComposerModal } from './WhatsAppComposerModal.tsx';
import type { AdminModule, Appointment, FinanceSection, WorkspacePayload } from '../../types/index.ts';

interface DashboardHojeProps {
  workspace: WorkspacePayload;
  period: PeriodPreset;
  onChangePeriod: (p: PeriodPreset) => void;
  customStart: string;
  customEnd: string;
  onChangeCustomStart: (v: string) => void;
  onChangeCustomEnd: (v: string) => void;
  onSelectAppointment: (appt: Appointment) => void;
  onQuickPatchAppointment?: (
    id: number,
    payload: Record<string, unknown>,
    message: string,
  ) => Promise<void>;
  onNewAppointment: () => void;
  onNavigateModule: (mod: AdminModule) => void;
  onNavigateFinanceSection?: (sec: FinanceSection) => void;
  onCopyPublicLink?: () => void;
  isDark: boolean;
}

const PERIOD_OPTIONS: { id: PeriodPreset; label: string }[] = [
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: 'month', label: 'Mês atual' },
  { id: 'custom', label: 'Personalizado' },
];

type SectionKey = 'kpis' | 'spotlight' | 'timeline' | 'intelligence' | 'chart';

interface DashboardPrefs {
  visible: Record<SectionKey, boolean>;
  order: SectionKey[];
}

const DEFAULT_PREFS: DashboardPrefs = {
  visible: {
    kpis: true,
    spotlight: true,
    timeline: true,
    intelligence: true,
    chart: true,
  },
  order: ['spotlight', 'kpis', 'timeline', 'intelligence', 'chart'],
};

const SECTION_LABELS: Record<SectionKey, string> = {
  spotlight: 'Próximo atendimento em destaque',
  kpis: 'Indicadores principais',
  timeline: 'Linha do tempo do dia',
  intelligence: 'IBarbear Intelligence',
  chart: 'Evolução financeira',
};

const PREFS_KEY = 'ibarbear_dashboard_prefs';

function loadPrefs(): DashboardPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<DashboardPrefs>;
    return {
      visible: { ...DEFAULT_PREFS.visible, ...(parsed.visible || {}) },
      order:
        Array.isArray(parsed.order) && parsed.order.length === DEFAULT_PREFS.order.length
          ? (parsed.order as SectionKey[])
          : DEFAULT_PREFS.order,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function DashboardHoje({
  workspace,
  period,
  onChangePeriod,
  customStart,
  customEnd,
  onChangeCustomStart,
  onChangeCustomEnd,
  onSelectAppointment,
  onQuickPatchAppointment,
  onNewAppointment,
  onNavigateModule,
  onNavigateFinanceSection,
  onCopyPublicLink,
  isDark,
}: DashboardHojeProps) {
  const { user, barbershop, professionals, services, products, appointments } = workspace;
  const [prefs, setPrefs] = useState<DashboardPrefs>(() => loadPrefs());
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [quickBusyId, setQuickBusyId] = useState<number | null>(null);
  const [waOpp, setWaOpp] = useState<RetentionOpportunity | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }, [prefs]);

  const now = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => getTodayKeyInZone(DEFAULT_TIMEZONE, now), [now]);
  const nowMins = now.getHours() * 60 + now.getMinutes();

  const onboarding = useMemo(
    () =>
      computeOnboardingChecklist({
        barbershop,
        professionals,
        services,
        financeConfig: resolveFinanceConfig(barbershop.financeConfigJson),
      }),
    [barbershop, professionals, services],
  );

  const range = useMemo(
    () => resolveDateRange(period, now, customStart, customEnd),
    [period, now, customStart, customEnd],
  );

  const [unifiedKpis, setUnifiedKpis] = useState<UnifiedKpisReport | null>(null);
  const [prevUnifiedKpis, setPrevUnifiedKpis] = useState<UnifiedKpisReport | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [currRes, prevRes] = await Promise.all([
          apiRequest<{ kpis: UnifiedKpisReport }>(
            `/api/finance/kpis?startDate=${encodeURIComponent(range.start)}&endDate=${encodeURIComponent(range.end)}`,
          ),
          apiRequest<{ kpis: UnifiedKpisReport }>(
            `/api/finance/kpis?startDate=${encodeURIComponent(range.prevStart)}&endDate=${encodeURIComponent(range.prevEnd)}`,
          ),
        ]);
        if (!cancelled) {
          setUnifiedKpis(currRes.kpis);
          setPrevUnifiedKpis(prevRes.kpis);
        }
      } catch {
        if (!cancelled) {
          setUnifiedKpis(null);
          setPrevUnifiedKpis(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range.start, range.end, range.prevStart, range.prevEnd, barbershop.id, workspace.isSandbox, appointments.length]);

  const metrics = useMemo(
    () =>
      calculateDashboardMetrics(
        appointments,
        barbershop,
        professionals,
        range.start,
        range.end,
        now,
      ),
    [appointments, barbershop, professionals, range, now],
  );

  const prevMetrics = useMemo(
    () =>
      calculateDashboardMetrics(
        appointments,
        barbershop,
        professionals,
        range.prevStart,
        range.prevEnd,
        now,
      ),
    [appointments, barbershop, professionals, range, now],
  );

  const revenueSeries = useMemo(
    () => buildRevenueSeries(appointments, range),
    [appointments, range],
  );

  const crmConfig = useMemo(
    () => resolveCrmConfig(barbershop.crmConfigJson),
    [barbershop.crmConfigJson],
  );

  const clientSummaries = useMemo(
    () =>
      buildClientSummaries({
        clients: workspace.clients || [],
        appointments,
        professionals,
        config: crmConfig,
        now,
      }),
    [workspace.clients, appointments, professionals, crmConfig, now],
  );

  const retentionOpportunities = useMemo(
    () =>
      computeTodayOpportunities({
        summaries: clientSummaries,
        barbershop,
        professionals,
        services,
        appointments,
        now,
      }),
    [clientSummaries, barbershop, professionals, services, appointments, now],
  );

  const intelligence = useMemo(
    () =>
      computeIntelligenceReport({
        barbershop,
        appointments,
        products,
        professionals,
        services,
        now,
      }),
    [barbershop, appointments, products, professionals, services, now],
  );

  const todayAppointments = useMemo(
    () =>
      appointments
        .filter((a) => a.date === todayKey)
        .sort((a, b) => a.startMinutes - b.startMinutes),
    [appointments, todayKey],
  );

  const { currentAppt, nextAppt } = useMemo(() => {
    const active = todayAppointments.filter(
      (a) =>
        a.status === 'confirmed' ||
        a.status === 'pending' ||
        a.status === 'in_progress' ||
        a.status === 'awaiting_payment',
    );
    const current =
      active.find((a) => a.status === 'in_progress') ||
      active.find((a) => nowMins >= a.startMinutes && nowMins < a.endMinutes) ||
      null;
    const next =
      active.find((a) => a.id !== current?.id && a.startMinutes >= nowMins) ||
      active.find((a) => a.id !== current?.id) ||
      null;
    return { currentAppt: current, nextAppt: next };
  }, [todayAppointments, nowMins]);

  const spotlightAppt = currentAppt || nextAppt;
  const spotlightIsCurrent = Boolean(currentAppt && spotlightAppt?.id === currentAppt.id);

  const countdownLabel = useMemo(() => {
    if (!spotlightAppt) return '';
    if (spotlightIsCurrent) return 'Em andamento agora';
    const diff = spotlightAppt.startMinutes - nowMins;
    if (diff > 60) {
      const h = Math.floor(diff / 60);
      const m = diff % 60;
      return `em ${h}h${m > 0 ? ` ${m}min` : ''}`;
    }
    if (diff > 0) return `em ${diff} min`;
    return 'horário próximo';
  }, [spotlightAppt, spotlightIsCurrent, nowMins]);

  const displayedRevenueCents = unifiedKpis ? unifiedKpis.netRevenueCents : metrics.expectedRevenueCents;
  const prevDisplayedRevenueCents = prevUnifiedKpis ? prevUnifiedKpis.netRevenueCents : prevMetrics.expectedRevenueCents;
  const displayedReceivedCents = unifiedKpis ? unifiedKpis.receivedCents : metrics.completedRevenueCents;
  const displayedAvgTicketCents = unifiedKpis
    ? unifiedKpis.completedSalesCount > 0
      ? unifiedKpis.avgSaleTicketCents
      : unifiedKpis.avgAppointmentTicketCents
    : metrics.averageTicketCents;
  const revComparison = comparePeriodMetrics(displayedRevenueCents, prevDisplayedRevenueCents);
  const firstName = user.name.split(' ')[0] || 'Proprietário';

  const runQuickAction = async (
    appt: Appointment,
    payload: Record<string, unknown>,
    message: string,
  ) => {
    if (!onQuickPatchAppointment) {
      onSelectAppointment(appt);
      return;
    }
    setQuickBusyId(appt.id);
    try {
      await onQuickPatchAppointment(appt.id, payload, message);
    } finally {
      setQuickBusyId(null);
    }
  };

  const toggleSection = (key: SectionKey) => {
    setPrefs((prev) => ({
      ...prev,
      visible: { ...prev.visible, [key]: !prev.visible[key] },
    }));
  };

  const moveSection = (key: SectionKey, dir: -1 | 1) => {
    setPrefs((prev) => {
      const idx = prev.order.indexOf(key);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.order.length) return prev;
      const copy = [...prev.order];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return { ...prev, order: copy };
    });
  };

  const renderSpotlight = () => {
    if (!prefs.visible.spotlight || !spotlightAppt) return null;
    const isBusy = quickBusyId === spotlightAppt.id;
    return (
      <section
        key="spotlight"
        className="relative overflow-hidden rounded-[2rem] bg-[#141416] text-white p-6 sm:p-8"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-[#6842FF]/25 blur-3xl"
        />
        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5 text-[#B8F36B]">
                <span className="h-2 w-2 rounded-full bg-[#B8F36B]" />
                {spotlightIsCurrent ? 'Na cadeira agora' : 'Próximo atendimento'}
              </span>
              <span className="text-white/55">·</span>
              <span className="font-mono text-white/80 tabular-nums">{countdownLabel}</span>
            </div>

            <div className="flex items-center gap-4">
              <Avatar
                src={spotlightAppt.professionalPhoto}
                name={spotlightAppt.clientName}
                size="lg"
                rounded="2xl"
              />
              <div className="min-w-0">
                <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em] truncate">
                  {spotlightAppt.clientName}
                </h2>
                <p className="text-sm text-white/75 truncate">
                  {spotlightAppt.serviceNameSnapshot} · {spotlightAppt.professionalName}
                </p>
                <p className="mt-1 font-mono text-xs text-white/60 tabular-nums">
                  {minutesToTime(spotlightAppt.startMinutes)} – {minutesToTime(spotlightAppt.endMinutes)} ·{' '}
                  {formatCurrencyBRL(spotlightAppt.priceCentsSnapshot)}
                </p>
              </div>
            </div>

            {spotlightAppt.notes && (
              <p className="text-xs text-white/65 italic max-w-xl">“{spotlightAppt.notes}”</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {spotlightAppt.status === 'pending' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void runQuickAction(
                    spotlightAppt,
                    { status: 'confirmed' },
                    'Agendamento confirmado.',
                  )
                }
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#6842FF] hover:bg-[#5732EB] text-white text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Confirmar
              </button>
            )}
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                void runQuickAction(
                  spotlightAppt,
                  { status: 'completed', paymentMethod: spotlightAppt.paymentMethod },
                  'Atendimento concluído.',
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#B8F36B] hover:bg-[#A9E956] text-[#141416] text-xs font-bold transition-colors disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Concluir
            </button>
            <button
              type="button"
              onClick={() => onSelectAppointment(spotlightAppt)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-semibold transition-colors"
            >
              <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
              Reagendar
            </button>
            {spotlightAppt.clientWhatsapp && (
              <a
                href={buildWhatsappUrl(
                  spotlightAppt.clientWhatsapp,
                  `Olá ${spotlightAppt.clientName}! Lembrando do seu atendimento (${spotlightAppt.serviceNameSnapshot}) hoje às ${minutesToTime(spotlightAppt.startMinutes)} na ${barbershop.name}.`,
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-semibold transition-colors"
              >
                <MessageCircle className="h-3.5 w-3.5 text-[#B8F36B]" aria-hidden="true" />
                WhatsApp
              </a>
            )}
          </div>
        </div>
      </section>
    );
  };

  const renderKpis = () => {
    if (!prefs.visible.kpis) return null;
    return (
      <section
        key="kpis"
        aria-label="Indicadores da operação"
        className="border-y border-[#141416]/8 dark:border-white/8 py-7 space-y-6"
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 lg:gap-8">
          <div>
            <p className="text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
              Receita líquida no período
            </p>
            <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em]">
              <CountUpValue
                value={displayedRevenueCents}
                format={(v) => formatCurrencyBRL(Math.round(v))}
              />
            </p>
            {revComparison.percent !== null ? (
              <p
                className={`mt-1 inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums ${
                  revComparison.percent >= 0
                    ? 'text-[#11845B] dark:text-[#B8F36B]'
                    : 'text-[#C9363B] dark:text-[#F87171]'
                }`}
              >
                {revComparison.percent >= 0 ? (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownRight className="h-3.5 w-3.5" />
                )}
                {revComparison.label}
              </p>
            ) : (
              <p className="mt-1 text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                {revComparison.label}
              </p>
            )}
          </div>

          <div>
            <p className="text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
              Receita efetivamente recebida
            </p>
            <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em] text-[#11845B] dark:text-[#B8F36B]">
              <CountUpValue
                value={displayedReceivedCents}
                format={(v) => formatCurrencyBRL(Math.round(v))}
              />
            </p>
            <p className="mt-1 text-xs text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
              {unifiedKpis
                ? unifiedKpis.completedSalesCount > 0
                  ? `${unifiedKpis.completedSalesCount} venda(s) e ${unifiedKpis.completedAppointmentsCount} atend. concluído(s)`
                  : unifiedKpis.emptySalesMessage || `${metrics.completedCount} atendimento(s) finalizado(s)`
                : `${metrics.completedCount} ${metrics.completedCount === 1 ? 'atendimento finalizado' : 'atendimentos finalizados'}`}
            </p>
          </div>

          <div>
            <p className="text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">Ticket médio</p>
            <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em]">
              <CountUpValue
                value={displayedAvgTicketCents}
                format={(v) => formatCurrencyBRL(Math.round(v))}
              />
            </p>
            <p className="mt-1 text-xs text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
              {unifiedKpis
                ? unifiedKpis.completedSalesCount > 0
                  ? `${unifiedKpis.completedSalesCount} venda(s) concluída(s) no período`
                  : unifiedKpis.completedAppointmentsCount > 0
                    ? `${unifiedKpis.completedAppointmentsCount} atendimento(s) concluído(s) (sem PDV)`
                    : unifiedKpis.emptySalesMessage || 'Sem vendas concluídas no período.'
                : `${metrics.totalAppointments} agendamentos no período`}
            </p>
          </div>

          <div>
            <p className="text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">Taxa de ocupação</p>
            <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em] text-[#6842FF] dark:text-[#B5A0FF]">
              <CountUpValue value={metrics.occupancyRate} format={(v) => `${Math.round(v)}%`} />
            </p>
            <p className="mt-1 text-xs text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
              {metrics.availableSlotsCount}{' '}
              {metrics.availableSlotsCount === 1 ? 'horário livre hoje' : 'horários livres hoje'}
            </p>
          </div>
        </div>

        <div className="pt-4 border-t border-[#141416]/6 dark:border-white/6 grid grid-cols-3 sm:grid-cols-6 gap-4 text-xs">
          <div>
            <span className="text-[#5F5F68] dark:text-[#A0A0AA]">Total</span>
            <p className="font-mono text-sm font-semibold tabular-nums mt-0.5">
              {metrics.totalAppointments}
            </p>
          </div>
          <div>
            <span className="text-[#5F5F68] dark:text-[#A0A0AA]">Concluídos</span>
            <p className="font-mono text-sm font-semibold text-[#11845B] dark:text-[#B8F36B] tabular-nums mt-0.5">
              {metrics.completedCount}
            </p>
          </div>
          <div>
            <span className="text-[#5F5F68] dark:text-[#A0A0AA]">Confirmados</span>
            <p className="font-mono text-sm font-semibold text-[#6842FF] dark:text-[#B5A0FF] tabular-nums mt-0.5">
              {metrics.confirmedCount}
            </p>
          </div>
          <div>
            <span className="text-[#5F5F68] dark:text-[#A0A0AA]">Pendentes</span>
            <p className="font-mono text-sm font-semibold text-[#B4720A] dark:text-[#FBBF24] tabular-nums mt-0.5">
              {metrics.pendingCount}
            </p>
          </div>
          <div>
            <span className="text-[#5F5F68] dark:text-[#A0A0AA]">Cancelamentos</span>
            <p className="font-mono text-sm font-semibold text-[#C9363B] dark:text-[#F87171] tabular-nums mt-0.5">
              {metrics.canceledCount}
            </p>
          </div>
          <div>
            <span className="text-[#5F5F68] dark:text-[#A0A0AA]">
              {metrics.noShowCount > 0 ? 'Faltas' : 'Livres hoje'}
            </span>
            <p
              className={`font-mono text-sm font-semibold tabular-nums mt-0.5 ${
                metrics.noShowCount > 0 ? 'text-[#9A3412] dark:text-[#FB923C]' : ''
              }`}
            >
              {metrics.noShowCount > 0 ? metrics.noShowCount : metrics.availableSlotsCount}
            </p>
          </div>
        </div>
      </section>
    );
  };

  const renderTimeline = () => {
    if (!prefs.visible.timeline) return null;
    return (
      <div key="timeline" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold tracking-[-0.02em]">Linha do tempo de hoje</h2>
            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
              {todayAppointments.length}{' '}
              {todayAppointments.length === 1 ? 'atendimento registrado' : 'atendimentos registrados'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateModule('agenda')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6842FF] dark:text-[#B5A0FF] hover:underline whitespace-nowrap"
          >
            Abrir agenda completa
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {todayAppointments.length === 0 ? (
          <div className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/8 p-10 text-center space-y-3">
            <p className="font-display font-semibold text-base">
              Nenhum atendimento agendado para hoje
            </p>
            <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] max-w-sm mx-auto">
              Adicione um horário manual ou compartilhe o link da sua barbearia para receber reservas.
            </p>
            <button
              type="button"
              onClick={onNewAppointment}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5732EB]"
            >
              <Plus className="h-3.5 w-3.5" />
              Criar primeiro agendamento
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {todayAppointments.map((appt) => {
              const isCurrent = appt.id === currentAppt?.id;
              const isNext = appt.id === nextAppt?.id;
              return (
                <button
                  key={appt.id}
                  type="button"
                  onClick={() => onSelectAppointment(appt)}
                  aria-label={`Abrir agendamento de ${appt.clientName} às ${minutesToTime(appt.startMinutes)}`}
                  className={`w-full text-left px-4 sm:px-5 py-4 rounded-2xl flex items-center justify-between gap-4 transition-colors ${
                    isCurrent
                      ? 'bg-[#6842FF] text-white'
                      : isNext
                        ? 'bg-white dark:bg-[#17171C] border border-[#6842FF]/45 dark:border-[#B5A0FF]/40'
                        : 'bg-white dark:bg-[#17171C] border border-[#141416]/6 dark:border-white/8 hover:border-[#141416]/18 dark:hover:border-white/20'
                  } ${appt.status === 'canceled' ? 'opacity-50' : ''}`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-14 shrink-0 font-mono tabular-nums">
                      <p className={`text-sm font-semibold ${isCurrent ? 'text-white' : ''}`}>
                        {minutesToTime(appt.startMinutes)}
                      </p>
                      <p className={`text-[11px] ${isCurrent ? 'text-white/75' : 'text-[#5F5F68] dark:text-[#A0A0AA]'}`}>
                        {minutesToTime(appt.endMinutes)}
                      </p>
                    </div>
                    <Avatar src={appt.professionalPhoto} name={appt.clientName} size="sm" />
                    <div className="min-w-0">
                      <p className={`text-sm font-bold truncate ${isCurrent ? 'text-white' : ''}`}>
                        {appt.clientName}
                        {(isCurrent || isNext) && (
                          <span
                            className={`ml-2 text-[11px] font-semibold ${
                              isCurrent ? 'text-[#B8F36B]' : 'text-[#6842FF] dark:text-[#B5A0FF]'
                            }`}
                          >
                            · {isCurrent ? 'Agora' : 'Próximo'}
                          </span>
                        )}
                      </p>
                      <p className={`text-xs truncate ${isCurrent ? 'text-white/80' : 'text-[#5F5F68] dark:text-[#A0A0AA]'}`}>
                        {appt.serviceNameSnapshot} · {appt.professionalName}
                      </p>
                    </div>
                  </div>

                  <div className="text-right shrink-0 space-y-1">
                    <p className={`font-mono text-sm font-semibold tabular-nums ${isCurrent ? 'text-white' : ''}`}>
                      {formatCurrencyBRL(appt.priceCentsSnapshot)}
                    </p>
                    {isCurrent ? (
                      <span className="text-[11px] font-medium text-[#B8F36B]">Em andamento</span>
                    ) : (
                      <AppointmentStatusText status={appt.status} />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderIntelligence = () => {
    if (!prefs.visible.intelligence) return null;
    return (
      <aside
        key="intelligence"
        className="rounded-3xl bg-[#EAE5FF]/60 dark:bg-[#1A1629] border border-[#6842FF]/15 dark:border-[#6842FF]/25 p-6 space-y-5"
      >
        <div className="flex items-center gap-4">
          <IntelligenceOrb size={68} subtle />
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
              IBarbear Intelligence
            </p>
            <h2 className="font-display text-lg font-bold tracking-[-0.02em]">
              Leitura em tempo real
            </h2>
            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
              Baseado nos dados reais da sua barbearia
            </p>
          </div>
        </div>

        <div className="divide-y divide-[#141416]/10 dark:divide-white/10">
          {intelligence.opportunities.slice(0, 4).map((opp) => (
            <div key={opp.id} className="py-4 first:pt-1 last:pb-0 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] font-semibold text-[#6842FF] dark:text-[#B8F36B]">
                  {opp.index}
                </span>
                <p
                  className={`text-sm font-bold ${
                    opp.tone === 'critical'
                      ? 'text-[#C9363B] dark:text-[#F87171]'
                      : opp.tone === 'warning'
                        ? 'text-[#B4720A] dark:text-[#FBBF24]'
                        : opp.tone === 'positive'
                          ? 'text-[#11845B] dark:text-[#B8F36B]'
                          : 'text-[#141416] dark:text-white'
                  }`}
                >
                  {opp.title}
                </p>
              </div>
              <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed pl-6">
                {opp.detail}
              </p>
              <div className="pl-6 pt-1 flex flex-wrap items-center gap-3">
                {opp.actionModule && (
                  <button
                    type="button"
                    onClick={() => onNavigateModule(opp.actionModule!)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#6842FF] dark:text-[#B5A0FF] hover:underline"
                  >
                    {opp.actionLabel}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
                {opp.whatsappText && (
                  <a
                    href={buildWhatsappUrl(barbershop.whatsapp || '', opp.whatsappText)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#11845B] dark:text-[#B8F36B] hover:underline"
                  >
                    <MessageCircle className="h-3 w-3" aria-hidden="true" />
                    Enviar no WhatsApp
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>

        {(intelligence.peakHourLabel || intelligence.topServiceName) && (
          <div className="pt-4 border-t border-[#141416]/10 dark:border-white/10 grid grid-cols-2 gap-3 text-xs">
            {intelligence.peakHourLabel && (
              <div>
                <p className="text-[#5F5F68] dark:text-[#A0A0AA]">Horário de pico</p>
                <p className="font-mono font-semibold mt-0.5">{intelligence.peakHourLabel}</p>
              </div>
            )}
            {intelligence.topServiceName && (
              <div>
                <p className="text-[#5F5F68] dark:text-[#A0A0AA]">Serviço líder</p>
                <p className="font-semibold truncate mt-0.5">{intelligence.topServiceName}</p>
              </div>
            )}
          </div>
        )}
      </aside>
    );
  };

  const renderChart = () => {
    if (!prefs.visible.chart) return null;
    return (
      <section
        key="chart"
        className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/8 p-6 sm:p-8 space-y-6"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold tracking-[-0.02em]">Evolução financeira</h2>
            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
              Previsto, concluído e comparativo com o período anterior
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-1 rounded-xl bg-[#F0F0F2] dark:bg-[#1F1F26] overflow-x-auto max-w-full">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangePeriod(opt.id)}
                  aria-pressed={period === opt.id}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    period === opt.id
                      ? 'bg-white dark:bg-[#141416] text-[#141416] dark:text-white shadow-xs'
                      : 'text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {period === 'custom' && (
              <div className="flex items-center gap-2 text-xs">
                <input
                  type="date"
                  aria-label="Data inicial"
                  value={customStart}
                  onChange={(e) => onChangeCustomStart(e.target.value)}
                  className="korte-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
                <span>até</span>
                <input
                  type="date"
                  aria-label="Data final"
                  value={customEnd}
                  onChange={(e) => onChangeCustomEnd(e.target.value)}
                  className="korte-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
            )}
          </div>
        </div>

        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={revenueSeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="ibPrevisto" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6842FF" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#6842FF" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="ibConcluido" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={isDark ? '#B8F36B' : '#16A875'} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={isDark ? '#B8F36B' : '#16A875'} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke={isDark ? 'rgba(255,255,255,0.06)' : 'rgba(20,20,22,0.06)'}
              />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: isDark ? '#A0A0AA' : '#5F5F68' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fontSize: 11, fill: isDark ? '#A0A0AA' : '#5F5F68' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v) => `R$${v}`}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: isDark ? '#1A1A20' : '#FFFFFF',
                  borderColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(20,20,22,0.1)',
                  borderRadius: 14,
                  fontSize: 12,
                }}
                formatter={(value: unknown, name: unknown) => [
                  formatCurrencyBRL(Math.round(Number(value || 0) * 100)),
                  name === 'previsto'
                    ? 'Previsto'
                    : name === 'concluido'
                      ? 'Concluído'
                      : 'Período anterior',
                ]}
              />
              <Area
                type="monotone"
                dataKey="anterior"
                stroke={isDark ? '#50505A' : '#C6C6CE'}
                strokeWidth={1.5}
                strokeDasharray="4 4"
                fill="none"
              />
              <Area
                type="monotone"
                dataKey="previsto"
                stroke="#6842FF"
                strokeWidth={2}
                fill="url(#ibPrevisto)"
              />
              <Area
                type="monotone"
                dataKey="concluido"
                stroke={isDark ? '#B8F36B' : '#16A875'}
                strokeWidth={2}
                fill="url(#ibConcluido)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>
    );
  };

  // Group timeline & intelligence side-by-side when both appear adjacent
  const renderOrderedSections = () => {
    const out: React.ReactNode[] = [];
    const seen = new Set<SectionKey>();
    for (const key of prefs.order) {
      if (seen.has(key)) continue;
      if (key === 'timeline' || key === 'intelligence') {
        const showTl = prefs.visible.timeline && !seen.has('timeline');
        const showIn = prefs.visible.intelligence && !seen.has('intelligence');
        if (showTl && showIn) {
          seen.add('timeline');
          seen.add('intelligence');
          const intelFirst = prefs.order.indexOf('intelligence') < prefs.order.indexOf('timeline');
          out.push(
            <section key="tl-in-grid" className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {intelFirst ? (
                <>
                  <div className="lg:col-span-5">{renderIntelligence()}</div>
                  <div className="lg:col-span-7">{renderTimeline()}</div>
                </>
              ) : (
                <>
                  <div className="lg:col-span-7">{renderTimeline()}</div>
                  <div className="lg:col-span-5">{renderIntelligence()}</div>
                </>
              )}
            </section>,
          );
          continue;
        }
      }
      seen.add(key);
      if (key === 'spotlight') out.push(renderSpotlight());
      if (key === 'kpis') out.push(renderKpis());
      if (key === 'timeline') out.push(renderTimeline());
      if (key === 'intelligence') out.push(renderIntelligence());
      if (key === 'chart') out.push(renderChart());
    }
    return out;
  };

  return (
    <div className="space-y-9">
      {/* Central do dia header with daily progress bar */}
      <section className="space-y-5">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#5F5F68] dark:text-[#A0A0AA] capitalize">
              Central do dia · {formatDateLongBR(todayKey)}
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] text-balance">
              {getGreeting(now)}, {firstName}.
            </h1>
            <p className="text-sm sm:text-base text-[#5F5F68] dark:text-[#A0A0AA]">
              {intelligence.greetingSummary}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start md:self-auto">
            <button
              type="button"
              onClick={() => setCustomizerOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-3 rounded-2xl bg-[#F0F0F2] dark:bg-[#19191E] hover:bg-[#E4E4E9] dark:hover:bg-[#23232A] text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Personalizar painel
            </button>
            <button
              type="button"
              onClick={onNewAppointment}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-[#6842FF] hover:bg-[#5732EB] text-white text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo agendamento
            </button>
          </div>
        </div>

        {/* Sleek day completion progress bar */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
              Progresso do dia ({intelligence.completedToday} de {intelligence.expectedToday} atendimentos concluídos)
            </span>
            <span className="font-mono font-semibold text-[#141416] dark:text-[#B8F36B] tabular-nums">
              {intelligence.progressPercent}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#F0F0F2] dark:bg-[#1F1F26] overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#6842FF] to-[#B8F36B] transition-all duration-700 ease-out"
              style={{ width: `${intelligence.progressPercent}%` }}
            />
          </div>
        </div>
      </section>

      {/* Smart Onboarding Checklist — DEF-004 */}
      {!onboarding.isComplete && (
        <section
          aria-label="Checklist de implantação"
          className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#6842FF]/20 dark:border-[#6842FF]/30 p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
                Configuração inicial
              </p>
              <h2 className="font-display text-lg font-bold tracking-[-0.02em]">
                {onboarding.completedCount} de {onboarding.totalCount} etapas concluídas
              </h2>
            </div>
            <span className="font-mono text-xl font-extrabold text-[#6842FF] dark:text-[#B8F36B] tabular-nums">
              {onboarding.percent}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#F0F0F2] dark:bg-[#1F1F26] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#6842FF] transition-all duration-500"
              style={{ width: `${onboarding.percent}%` }}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {onboarding.items.map((item) => (
              <div
                key={item.id}
                className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-xs ${
                  item.done
                    ? 'bg-[#16A875]/10 text-[#11845B] dark:text-[#34D399]'
                    : 'bg-[#F0F0F2] dark:bg-[#1F1F26] text-[#141416] dark:text-white'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <CheckCircle2
                    className={`h-3.5 w-3.5 shrink-0 ${item.done ? 'opacity-100' : 'opacity-30'}`}
                    aria-hidden="true"
                  />
                  <span className={`truncate font-medium ${item.done ? 'line-through opacity-80' : ''}`}>
                    {item.label}
                  </span>
                </span>
                {!item.done && (
                  <button
                    type="button"
                    onClick={() => {
                      if (item.id === 'share' && onCopyPublicLink) {
                        onCopyPublicLink();
                      } else if (item.id === 'payments' && onNavigateFinanceSection) {
                        onNavigateFinanceSection('configuracoes');
                      } else {
                        onNavigateModule(item.actionModule);
                      }
                    }}
                    className="shrink-0 font-semibold text-[#6842FF] dark:text-[#B5A0FF] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    {item.actionLabel}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {renderOrderedSections()}

      {/* IBarbear Intelligence — Retenção & Oportunidades de hoje */}
      {retentionOpportunities.length > 0 && (
        <section className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/8 p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
                IBarbear Intelligence · Retenção
              </p>
              <h2 className="font-display text-xl font-bold tracking-[-0.02em] mt-0.5">
                Oportunidades de hoje
              </h2>
              <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                Sugestões calculadas a partir do histórico real de visitas. Nenhum envio é automático.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateModule('clientes')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6842FF] dark:text-[#B5A0FF] hover:underline whitespace-nowrap self-start sm:self-auto cursor-pointer"
            >
              Ver todos os clientes
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {retentionOpportunities.slice(0, 4).map((opp) => (
              <div
                key={opp.id}
                className="rounded-2xl border border-[#141416]/8 dark:border-white/8 bg-[#FAFAF8] dark:bg-[#1D1D24] p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <span
                    className={`inline-block text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                      opp.tone === 'warning'
                        ? 'bg-[#F5A524]/15 text-[#92400E] dark:text-[#FCD34D]'
                        : opp.tone === 'positive'
                          ? 'bg-[#16A875]/15 text-[#0E744F] dark:text-[#6EE7B7]'
                          : 'bg-[#EAE5FF] text-[#6842FF] dark:bg-[#6842FF]/20 dark:text-[#C4B5FD]'
                    }`}
                  >
                    {opp.badgeLabel}
                  </span>
                  <p className="font-display text-sm font-bold leading-snug">{opp.title}</p>
                  <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                    {opp.detail}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setWaOpp(opp)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#16A875] text-white px-3.5 py-1.5 text-[11px] font-semibold hover:opacity-90 cursor-pointer"
                  >
                    <MessageCircle className="h-3 w-3" />
                    Preparar mensagem
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigateModule('agenda')}
                    className="inline-flex items-center gap-1 rounded-full border border-[#141416]/12 dark:border-white/15 px-3 py-1.5 text-[11px] font-semibold hover:bg-[#F0F0F2] dark:hover:bg-white/10 cursor-pointer"
                  >
                    Consultar disponibilidade
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigateModule('clientes')}
                    className="text-[11px] font-semibold text-[#6842FF] dark:text-[#B5A0FF] hover:underline px-1 cursor-pointer"
                  >
                    Ver cliente
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {waOpp && (
        <WhatsAppComposerModal
          open={Boolean(waOpp)}
          onClose={() => setWaOpp(null)}
          clientName={waOpp.clientName}
          clientWhatsapp={waOpp.clientWhatsapp}
          promoConsent={waOpp.promoConsent}
          barbershopName={barbershop.name}
          barbershopSlug={barbershop.slug}
          templates={crmConfig.templates}
          initialTemplate={waOpp.suggestedTemplate}
          professionalName={waOpp.preferredProfName}
          suggestedDate={waOpp.suggestedDate}
          suggestedTime={waOpp.suggestedTime}
        />
      )}

      {/* Dashboard Customization Drawer */}
      <Modal
        open={customizerOpen}
        onClose={() => setCustomizerOpen(false)}
        variant="drawer"
        title="Personalizar painel"
        description="Escolha quais módulos exibir e a ordem de prioridade no seu dia."
      >
        <div className="space-y-6">
          <div className="space-y-2">
            {prefs.order.map((key, idx) => (
              <div
                key={key}
                className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#F0F0F2] dark:bg-[#19191E]"
              >
                <label className="flex items-center gap-3 text-sm font-medium cursor-pointer flex-1 min-w-0">
                  <input
                    type="checkbox"
                    checked={prefs.visible[key]}
                    onChange={() => toggleSection(key)}
                    className="h-4 w-4 accent-[#6842FF]"
                  />
                  <span className="truncate">{SECTION_LABELS[key]}</span>
                </label>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveSection(key, -1)}
                    aria-label={`Subir ${SECTION_LABELS[key]}`}
                    className="h-7 w-7 rounded-lg bg-white dark:bg-[#26262E] text-xs font-bold disabled:opacity-30"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === prefs.order.length - 1}
                    onClick={() => moveSection(key, 1)}
                    aria-label={`Descer ${SECTION_LABELS[key]}`}
                    className="h-7 w-7 rounded-lg bg-white dark:bg-[#26262E] text-xs font-bold disabled:opacity-30"
                  >
                    ↓
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setPrefs(DEFAULT_PREFS)}
            className="w-full py-3 rounded-xl border border-[#141416]/12 dark:border-white/15 text-xs font-semibold hover:bg-[#F0F0F2] dark:hover:bg-[#19191E] transition-colors"
          >
            Restaurar padrão
          </button>
        </div>
      </Modal>
    </div>
  );
}
