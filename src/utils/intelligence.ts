import type {
  AdminModule,
  Appointment,
  Barbershop,
  ProductItem,
  Professional,
  ServiceItem,
} from '../types/index.ts';
import {
  addDays,
  computeAvailableSlots,
  formatCurrencyBRL,
  minutesToTime,
  toDateKey,
} from './scheduling.ts';
import { classifyProductStockAlert, comparePeriodMetrics } from './erpFinance.ts';

export type IntelligenceDomain = 'agenda' | 'financeiro' | 'estoque' | 'operacional';

export interface IntelligenceOpportunity {
  id: string;
  index: string;
  domain: IntelligenceDomain;
  tone: 'positive' | 'opportunity' | 'warning' | 'critical';
  title: string;
  detail: string;
  actionLabel: string;
  actionModule?: AdminModule;
  whatsappText?: string;
}

export interface IntelligenceReport {
  greetingSummary: string;
  completedToday: number;
  expectedToday: number;
  progressPercent: number;
  opportunities: IntelligenceOpportunity[];
  peakHourLabel: string | null;
  topServiceName: string | null;
  weekDeltaPercent: number | null;
  lowStockCount: number;
  mostAvailableProfName: string | null;
}

/**
 * Pure deterministic analytics engine powering IBarbear Intelligence.
 * Operates strictly on real persisted records — never invents fake operational data.
 * Designed as a modular layer ready to incorporate LLM-generated narratives in the future.
 */
export function computeIntelligenceReport(params: {
  barbershop: Barbershop;
  appointments: Appointment[];
  products: ProductItem[];
  professionals: Professional[];
  services: ServiceItem[];
  now?: Date;
}): IntelligenceReport {
  const {
    barbershop,
    appointments,
    products,
    professionals,
    services,
    now = new Date(),
  } = params;

  const todayKey = toDateKey(now);
  const todayActive = appointments.filter((a) => a.date === todayKey && a.status !== 'canceled');
  const completedToday = todayActive.filter((a) => a.status === 'completed').length;
  const expectedToday = todayActive.length;
  const progressPercent =
    expectedToday > 0 ? Math.min(100, Math.round((completedToday / expectedToday) * 100)) : 0;

  const opportunities: IntelligenceOpportunity[] = [];
  const activeProfs = professionals.filter((p) => p.isActive);
  const activeServices = services.filter((s) => s.isActive);

  // 1. Schedule Intelligence — idle slot window & compatible services
  const minDuration =
    activeServices.length > 0 ? Math.min(...activeServices.map((s) => s.durationMinutes)) : 30;
  const openSlotsToday = computeAvailableSlots({
    date: todayKey,
    durationMinutes: Math.max(20, Math.min(40, minDuration)),
    businessHours: barbershop.businessHoursJson,
    professionals: activeProfs,
    existingAppointments: appointments,
    now,
    stepMinutes: 30,
  });

  if (openSlotsToday.length > 0) {
    const first = openSlotsToday[0];
    const nextProf = activeProfs.find((p) => first.availableProfessionalIds.includes(p.id));
    const compatibleCount = activeServices.filter((s) => s.durationMinutes <= 60).length;
    const profName = nextProf ? nextProf.name.split(' ')[0] : 'A equipe';
    const timeLabel = minutesToTime(first.startMinutes);
    opportunities.push({
      id: 'intel-idle-slot',
      index: String(opportunities.length + 1).padStart(2, '0'),
      domain: 'agenda',
      tone: 'opportunity',
      title: 'Aproveite um horário disponível',
      detail: `${profName} tem encaixe livre às ${timeLabel}. Existem ${compatibleCount} ${
        compatibleCount === 1 ? 'serviço compatível' : 'serviços compatíveis'
      } com essa janela.`,
      actionLabel: 'Compartilhar horário',
      actionModule: 'agenda',
      whatsappText: `Olá! Temos horário livre hoje às ${timeLabel}${nextProf ? ` com ${nextProf.name}` : ''} na ${barbershop.name}. Reserve online agora!`,
    });
  }

  // 2. Inventory Intelligence — DEF-010 strict visibility & active state matrix
  const classifiedAlerts = products
    .map((p) => ({ product: p, cls: classifyProductStockAlert(p) }))
    .filter((x) => x.cls.shouldAlert)
    .sort((a, b) => {
      if (a.cls.severity === 'critical' && b.cls.severity !== 'critical') return -1;
      if (b.cls.severity === 'critical' && a.cls.severity !== 'critical') return 1;
      return a.product.stockQuantity - b.product.stockQuantity;
    });

  if (classifiedAlerts.length > 0) {
    const first = classifiedAlerts[0];
    const extraCount = classifiedAlerts.length - 1;
    opportunities.push({
      id: 'intel-stock',
      index: String(opportunities.length + 1).padStart(2, '0'),
      domain: 'estoque',
      tone: first.cls.severity === 'critical' ? 'critical' : 'warning',
      title: first.cls.title,
      detail: `${first.cls.detail}${extraCount > 0 ? ` (+${extraCount} item(ns) em alerta)` : ''}`,
      actionLabel: 'Consultar estoque',
      actionModule: 'produtos',
    });
  }
  const lowStock = classifiedAlerts.map((x) => x.product);

  // 3. Financial Intelligence — 7-day completed revenue delta vs previous 7 days
  const wStart = addDays(todayKey, -6);
  const pwStart = addDays(todayKey, -13);
  const pwEnd = addDays(todayKey, -7);

  let currentWeekCompleted = 0;
  let prevWeekCompleted = 0;
  const hourCounts = new Map<number, number>();
  const serviceCounts = new Map<string, number>();

  for (const a of appointments) {
    if (a.status === 'canceled') continue;
    if (a.date >= wStart && a.date <= todayKey) {
      if (a.status === 'completed') currentWeekCompleted += a.priceCentsSnapshot;
      const h = Math.floor(a.startMinutes / 60);
      hourCounts.set(h, (hourCounts.get(h) ?? 0) + 1);
      serviceCounts.set(a.serviceNameSnapshot, (serviceCounts.get(a.serviceNameSnapshot) ?? 0) + 1);
    } else if (a.date >= pwStart && a.date <= pwEnd && a.status === 'completed') {
      prevWeekCompleted += a.priceCentsSnapshot;
    }
  }

  const weekCmp = comparePeriodMetrics(currentWeekCompleted, prevWeekCompleted);
  const weekDeltaPercent = weekCmp.percent;

  const topPeakHour = [...hourCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const peakHourLabel = topPeakHour ? `${String(topPeakHour[0]).padStart(2, '0')}h00` : null;

  const topService = [...serviceCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const topServiceName = topService ? topService[0] : null;

  if (weekCmp.status === 'no_base') {
    opportunities.push({
      id: 'intel-revenue',
      index: String(opportunities.length + 1).padStart(2, '0'),
      domain: 'financeiro',
      tone: 'opportunity',
      title: 'Desempenho da semana',
      detail: `Atendimentos concluídos somam ${formatCurrencyBRL(currentWeekCompleted)}. Sem base percentual de comparação (semana anterior zerada).`,
      actionLabel: 'Abrir relatório',
      actionModule: 'financeiro',
    });
  } else if (weekDeltaPercent !== null) {
    opportunities.push({
      id: 'intel-revenue',
      index: String(opportunities.length + 1).padStart(2, '0'),
      domain: 'financeiro',
      tone: weekDeltaPercent >= 0 ? 'positive' : 'warning',
      title: 'Desempenho da semana',
      detail:
        weekDeltaPercent >= 0
          ? `Atendimentos concluídos somam ${formatCurrencyBRL(currentWeekCompleted)} (+${weekDeltaPercent}% vs. semana anterior).`
          : `Faturamento concluído caiu ${Math.abs(weekDeltaPercent)}% frente à semana anterior (${formatCurrencyBRL(currentWeekCompleted)}).`,
      actionLabel: 'Abrir relatório',
      actionModule: 'financeiro',
    });
  }

  // 4. Operational Intelligence — pending confirmations & most available professional
  const pendingCount = appointments.filter((a) => a.status === 'pending' && a.date >= todayKey).length;
  if (pendingCount > 0) {
    opportunities.push({
      id: 'intel-pending',
      index: String(opportunities.length + 1).padStart(2, '0'),
      domain: 'operacional',
      tone: 'warning',
      title: `${pendingCount} ${pendingCount === 1 ? 'confirmação pendente' : 'confirmações pendentes'}`,
      detail: 'Confirmar reservas rapidamente reduz faltas e estabiliza a ocupação do dia.',
      actionLabel: 'Ver horários',
      actionModule: 'agenda',
    });
  }

  let mostAvailableProfName: string | null = null;
  if (activeProfs.length > 0) {
    const loads = activeProfs.map((p) => ({
      name: p.name,
      count: todayActive.filter((a) => a.professionalId === p.id).length,
    }));
    loads.sort((a, b) => a.count - b.count);
    mostAvailableProfName = loads[0].name;
  }

  if (opportunities.length === 0) {
    opportunities.push({
      id: 'intel-clear',
      index: '01',
      domain: 'operacional',
      tone: 'positive',
      title: 'Operação equilibrada hoje',
      detail: 'Agenda, estoque e indicadores estão em ordem. Novas oportunidades aparecerão automaticamente.',
      actionLabel: 'Ver agenda',
      actionModule: 'agenda',
    });
  }

  const countWord =
    opportunities.length === 1
      ? '1 oportunidade identificada'
      : `${opportunities.length} oportunidades identificadas`;

  return {
    greetingSummary:
      expectedToday > 0
        ? `Você já concluiu ${completedToday} dos ${expectedToday} atendimentos previstos para hoje · ${countWord}.`
        : `Sem atendimentos marcados para hoje · ${countWord}.`,
    completedToday,
    expectedToday,
    progressPercent,
    opportunities: opportunities.slice(0, 4),
    peakHourLabel,
    topServiceName,
    weekDeltaPercent,
    lowStockCount: lowStock.length,
    mostAvailableProfName,
  };
}

export interface CostSimulatorInput {
  professionals: number;
  cutsPerDayPerProf: number;
  workingDaysPerMonth: number;
  averageTicketBRL: number;
  billing: 'monthly' | 'annual';
}

export interface CostSimulatorResult {
  monthlyAppointments: number;
  monthlyGrossBRL: number;
  monthlyPlatformCostBRL: number;
  annualSavingsBRL: number;
  costPerAppointmentBRL: number;
  revenueSharePercent: number;
}

export function calculateCostPerBooking(input: CostSimulatorInput): CostSimulatorResult {
  const professionals = Math.max(1, Math.round(input.professionals));
  const cutsPerDay = Math.max(1, Math.round(input.cutsPerDayPerProf));
  const workingDays = Math.max(1, Math.min(31, Math.round(input.workingDaysPerMonth)));
  const ticket = Math.max(1, input.averageTicketBRL);

  const monthlyAppointments = professionals * cutsPerDay * workingDays;
  const monthlyGrossBRL = monthlyAppointments * ticket;
  const monthlyPlatformCostBRL = input.billing === 'annual' ? 890 / 12 : 89;
  const annualSavingsBRL = 89 * 12 - 890; // 178
  const costPerAppointmentBRL = monthlyPlatformCostBRL / monthlyAppointments;
  const revenueSharePercent = (monthlyPlatformCostBRL / monthlyGrossBRL) * 100;

  return {
    monthlyAppointments,
    monthlyGrossBRL,
    monthlyPlatformCostBRL,
    annualSavingsBRL,
    costPerAppointmentBRL,
    revenueSharePercent,
  };
}
