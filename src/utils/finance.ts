import type {
  Appointment,
  Barbershop,
  ProductItem,
  Professional,
  ServiceItem,
  SmartInsight,
  SuperadminBarbershopRow,
} from '../types/index.ts';
import {
  addDays,
  computeAvailableSlots,
  formatDateShortBR,
  toDateKey,
  timeToMinutes,
  getDayKey,
} from './scheduling.ts';

export type PeriodPreset = 'today' | '7d' | '30d' | 'month' | 'custom';

export interface DateRange {
  start: string;
  end: string;
  prevStart: string;
  prevEnd: string;
}

export function resolveDateRange(
  preset: PeriodPreset,
  now = new Date(),
  customStart?: string,
  customEnd?: string,
): DateRange {
  const today = toDateKey(now);
  let start = today;
  let end = today;

  if (preset === '7d') {
    start = addDays(today, -6);
  } else if (preset === '30d') {
    start = addDays(today, -29);
  } else if (preset === 'month') {
    start = toDateKey(new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0));
  } else if (preset === 'custom' && customStart && customEnd) {
    start = customStart <= customEnd ? customStart : customEnd;
    end = customStart <= customEnd ? customEnd : customStart;
  }

  const startMs = new Date(`${start}T12:00:00`).getTime();
  const endMs = new Date(`${end}T12:00:00`).getTime();
  const spanDays = Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -(spanDays - 1));

  return { start, end, prevStart, prevEnd };
}

export function filterByDateRange<T extends { date: string }>(
  items: T[],
  start: string,
  end: string,
): T[] {
  return items.filter((i) => i.date >= start && i.date <= end);
}

export function percentDelta(current: number, previous: number): number | null {
  if (previous <= 0 && current <= 0) return 0;
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export interface CommissionSummary {
  professionalId: number;
  professionalName: string;
  professionalPhoto: string | null;
  completedCount: number;
  grossCents: number;
  cardFeeCents: number;
  netBaseCents: number;
  commissionRate: number;
  payoutCents: number;
  shopShareCents: number;
}

/**
 * Computes commissions strictly from COMPLETED appointments.
 * Uses historical snapshots captured when the appointment was recorded.
 */
export function calculateCommissions(
  appointments: Pick<
    Appointment,
    | 'professionalId'
    | 'status'
    | 'priceCentsSnapshot'
    | 'commissionRateSnapshot'
    | 'cardFeeRateSnapshot'
    | 'deductCardFeeSnapshot'
    | 'paymentMethod'
  >[],
  professionals: Pick<
    Professional,
    'id' | 'name' | 'photoUrl' | 'commissionRate'
  >[],
): CommissionSummary[] {
  const byProf = new Map<number, CommissionSummary>();
  for (const p of professionals) {
    byProf.set(p.id, {
      professionalId: p.id,
      professionalName: p.name,
      professionalPhoto: p.photoUrl,
      completedCount: 0,
      grossCents: 0,
      cardFeeCents: 0,
      netBaseCents: 0,
      commissionRate: p.commissionRate,
      payoutCents: 0,
      shopShareCents: 0,
    });
  }

  for (const appt of appointments) {
    if (appt.status !== 'completed') continue;
    const row = byProf.get(appt.professionalId);
    if (!row) continue;

    const gross = appt.priceCentsSnapshot;
    const isCard = appt.paymentMethod === 'credit' || appt.paymentMethod === 'debit';
    const fee =
      appt.deductCardFeeSnapshot && isCard
        ? Math.round((gross * appt.cardFeeRateSnapshot) / 10000)
        : 0;
    const net = Math.max(0, gross - fee);
    const payout = Math.round((net * appt.commissionRateSnapshot) / 100);
    const shopShare = net - payout;

    row.completedCount += 1;
    row.grossCents += gross;
    row.cardFeeCents += fee;
    row.netBaseCents += net;
    row.payoutCents += payout;
    row.shopShareCents += shopShare;
  }

  return [...byProf.values()].sort((a, b) => b.grossCents - a.grossCents);
}

export interface DashboardMetrics {
  totalAppointments: number;
  completedCount: number;
  pendingCount: number;
  confirmedCount: number;
  canceledCount: number;
  noShowCount: number;
  expectedRevenueCents: number;
  completedRevenueCents: number;
  averageTicketCents: number;
  occupancyRate: number;
  availableSlotsCount: number;
}

export function calculateDashboardMetrics(
  appointments: Appointment[],
  barbershop: Barbershop,
  professionals: Professional[],
  rangeStart: string,
  rangeEnd: string,
  now = new Date(),
): DashboardMetrics {
  const scoped = appointments.filter((a) => {
    const eff = a.effectiveDate || a.date;
    return eff >= rangeStart && eff <= rangeEnd;
  });
  let completedCount = 0;
  let pendingCount = 0;
  let confirmedCount = 0;
  let canceledCount = 0;
  let noShowCount = 0;
  let expectedRevenueCents = 0;
  let completedRevenueCents = 0;
  let bookedMinutes = 0;

  for (const a of scoped) {
    if (a.status === 'completed') {
      completedCount++;
      completedRevenueCents += a.priceCentsSnapshot;
      expectedRevenueCents += a.priceCentsSnapshot;
      bookedMinutes += a.durationMinutesSnapshot;
    } else if (
      a.status === 'confirmed' ||
      a.status === 'in_progress' ||
      a.status === 'awaiting_payment'
    ) {
      confirmedCount++;
      expectedRevenueCents += a.priceCentsSnapshot;
      bookedMinutes += a.durationMinutesSnapshot;
    } else if (a.status === 'pending') {
      pendingCount++;
      expectedRevenueCents += a.priceCentsSnapshot;
      bookedMinutes += a.durationMinutesSnapshot;
    } else if (a.status === 'canceled') {
      canceledCount++;
    } else if (a.status === 'no_show') {
      noShowCount++;
    }
  }

  const activeCount = completedCount + confirmedCount + pendingCount;
  const averageTicketCents =
    completedCount > 0
      ? Math.round(completedRevenueCents / completedCount)
      : activeCount > 0
        ? Math.round(expectedRevenueCents / activeCount)
        : 0;

  // Compute total working capacity across the date range
  const activeProfs = professionals.filter((p) => p.isActive);
  let totalCapacityMinutes = 0;
  const startMs = new Date(`${rangeStart}T12:00:00`).getTime();
  const endMs = new Date(`${rangeEnd}T12:00:00`).getTime();
  const spanDays = Math.min(90, Math.max(1, Math.round((endMs - startMs) / 86400000) + 1));

  for (let i = 0; i < spanDays; i++) {
    const dk = addDays(rangeStart, i);
    const dayKey = getDayKey(dk);
    const shopDay = barbershop.businessHoursJson[dayKey];
    if (!shopDay || !shopDay.enabled) continue;
    for (const p of activeProfs) {
      const pd = p.workHoursJson?.[dayKey];
      if (!pd || !pd.enabled) continue;
      const open = Math.max(timeToMinutes(shopDay.open), timeToMinutes(pd.open));
      const close = Math.min(timeToMinutes(shopDay.close), timeToMinutes(pd.close));
      let work = Math.max(0, close - open);
      if (pd.breakStart && pd.breakEnd) {
        work -= Math.max(0, timeToMinutes(pd.breakEnd) - timeToMinutes(pd.breakStart));
      }
      totalCapacityMinutes += Math.max(0, work);
    }
  }

  const occupancyRate =
    totalCapacityMinutes > 0
      ? Math.min(100, Math.round((bookedMinutes / totalCapacityMinutes) * 100))
      : 0;

  const todayKey = toDateKey(now);
  const availableSlots = computeAvailableSlots({
    date: todayKey,
    durationMinutes: 40,
    businessHours: barbershop.businessHoursJson,
    professionals: activeProfs,
    existingAppointments: appointments,
    now,
    stepMinutes: 30,
  });

  return {
    totalAppointments: scoped.length,
    completedCount,
    pendingCount,
    confirmedCount,
    canceledCount,
    noShowCount,
    expectedRevenueCents,
    completedRevenueCents,
    averageTicketCents,
    occupancyRate,
    availableSlotsCount: availableSlots.length,
  };
}

export interface RevenuePoint {
  date: string;
  label: string;
  concluido: number; // BRL float
  previsto: number; // BRL float
  anterior: number; // BRL float
  atendimentos: number;
}

export function buildRevenueSeries(
  appointments: Appointment[],
  range: DateRange,
): RevenuePoint[] {
  const startMs = new Date(`${range.start}T12:00:00`).getTime();
  const endMs = new Date(`${range.end}T12:00:00`).getTime();
  const spanDays = Math.min(62, Math.max(1, Math.round((endMs - startMs) / 86400000) + 1));

  if (spanDays === 1) {
    // Hourly buckets from 08:00 to 20:00 for single-day view
    const todayAppts = appointments.filter(
      (a) =>
        (a.effectiveDate || a.date) === range.start &&
        a.status !== 'canceled' &&
        a.status !== 'no_show',
    );
    const prevAppts = appointments.filter(
      (a) =>
        (a.effectiveDate || a.date) === range.prevStart &&
        a.status !== 'canceled' &&
        a.status !== 'no_show',
    );
    const points: RevenuePoint[] = [];
    for (let hour = 8; hour <= 20; hour++) {
      const hStart = hour * 60;
      const hEnd = (hour + 1) * 60;
      let concluido = 0;
      let previsto = 0;
      let atendimentos = 0;
      for (const a of todayAppts) {
        if (a.startMinutes >= hStart && a.startMinutes < hEnd) {
          previsto += a.priceCentsSnapshot;
          atendimentos++;
          if (a.status === 'completed') concluido += a.priceCentsSnapshot;
        }
      }
      let anterior = 0;
      for (const a of prevAppts) {
        if (a.startMinutes >= hStart && a.startMinutes < hEnd) {
          anterior += a.priceCentsSnapshot;
        }
      }
      points.push({
        date: range.start,
        label: `${String(hour).padStart(2, '0')}h`,
        concluido: Number((concluido / 100).toFixed(2)),
        previsto: Number((previsto / 100).toFixed(2)),
        anterior: Number((anterior / 100).toFixed(2)),
        atendimentos,
      });
    }
    return points;
  }

  const points: RevenuePoint[] = [];
  for (let i = 0; i < spanDays; i++) {
    const dk = addDays(range.start, i);
    const prevDk = addDays(range.prevStart, i);
    let concluido = 0;
    let previsto = 0;
    let anterior = 0;
    let atendimentos = 0;
    for (const a of appointments) {
      if (a.status === 'canceled' || a.status === 'no_show') continue;
      const eff = a.effectiveDate || a.date;
      if (eff === dk) {
        previsto += a.priceCentsSnapshot;
        atendimentos++;
        if (a.status === 'completed') concluido += a.priceCentsSnapshot;
      } else if (eff === prevDk) {
        anterior += a.priceCentsSnapshot;
      }
    }
    points.push({
      date: dk,
      label: formatDateShortBR(dk),
      concluido: Number((concluido / 100).toFixed(2)),
      previsto: Number((previsto / 100).toFixed(2)),
      anterior: Number((anterior / 100).toFixed(2)),
      atendimentos,
    });
  }
  return points;
}

export function getSubscriptionDaysRemaining(
  expiresAtIso: string,
  now = new Date(),
): number {
  const diff = new Date(expiresAtIso).getTime() - now.getTime();
  return Math.ceil(diff / 86400000);
}

export function isSubscriptionBlocked(
  barbershop: Pick<Barbershop, 'isDemo' | 'subscriptionStatus' | 'subscriptionExpiresAt'>,
  now = new Date(),
): boolean {
  if (barbershop.isDemo) return false;
  if (barbershop.subscriptionStatus === 'active' || barbershop.subscriptionStatus === 'trialing') {
    return new Date(barbershop.subscriptionExpiresAt).getTime() < now.getTime();
  }
  return (
    barbershop.subscriptionStatus === 'expired' ||
    barbershop.subscriptionStatus === 'canceled' ||
    barbershop.subscriptionStatus === 'past_due'
  );
}

export function generateSmartInsights(params: {
  barbershop: Barbershop;
  appointments: Appointment[];
  products: ProductItem[];
  professionals: Professional[];
  services: ServiceItem[];
  now?: Date;
}): SmartInsight[] {
  const { barbershop, appointments, products, professionals, now = new Date() } = params;
  const insights: SmartInsight[] = [];
  const todayKey = toDateKey(now);

  // 1. Subscription expiring soon (<= 3 days) or expired
  const daysLeft = getSubscriptionDaysRemaining(barbershop.subscriptionExpiresAt, now);
  if (!barbershop.isDemo && daysLeft <= 0) {
    insights.push({
      id: 'sub-expired',
      tone: 'danger',
      title: 'Sua assinatura está vencida',
      detail: 'Regularize o pagamento para liberar novos agendamentos e manter sua página ativa.',
      actionModule: 'assinatura',
      actionLabel: 'Regularizar agora',
    });
  } else if (daysLeft > 0 && daysLeft <= 3) {
    insights.push({
      id: 'sub-expiring',
      tone: 'warning',
      title: `Sua assinatura vencerá em ${daysLeft} ${daysLeft === 1 ? 'dia' : 'dias'}`,
      detail: 'Antecipe a renovação via Mercado Pago para evitar interrupções na operação.',
      actionModule: 'assinatura',
      actionLabel: 'Ver assinatura',
    });
  }

  // 2. Pending confirmations
  const pending = appointments.filter((a) => a.status === 'pending' && a.date >= todayKey);
  if (pending.length > 0) {
    insights.push({
      id: 'pending-appts',
      tone: 'info',
      title:
        pending.length === 1
          ? 'Existe 1 agendamento aguardando confirmação'
          : `Existem ${pending.length} agendamentos aguardando confirmação`,
      detail: 'Confirme rapidamente para reduzir faltas e organizar o ritmo da equipe.',
      actionModule: 'agenda',
      actionLabel: 'Revisar pendentes',
    });
  }

  // 3. Available afternoon slots today
  const afternoonSlots = computeAvailableSlots({
    date: todayKey,
    durationMinutes: 40,
    businessHours: barbershop.businessHoursJson,
    professionals: professionals.filter((p) => p.isActive),
    existingAppointments: appointments,
    now,
    stepMinutes: 30,
  }).filter((s) => s.startMinutes >= 12 * 60 && s.startMinutes < 18 * 60);

  if (afternoonSlots.length > 0) {
    insights.push({
      id: 'afternoon-slots',
      tone: 'info',
      title:
        afternoonSlots.length === 1
          ? 'Existe 1 horário disponível nesta tarde'
          : `Existem ${afternoonSlots.length} horários disponíveis nesta tarde`,
      detail: `Primeiro encaixe livre às ${afternoonSlots[0].label}. Compartilhe o link da barbearia para preencher.`,
      actionModule: 'espaco',
      actionLabel: 'Compartilhar link',
    });
  }

  // 4. Low stock products
  const lowStock = products.filter((p) => p.isActive && p.stockQuantity <= p.minStock);
  if (lowStock.length > 0) {
    const outCount = lowStock.filter((p) => p.stockQuantity === 0).length;
    insights.push({
      id: 'low-stock',
      tone: outCount > 0 ? 'warning' : 'info',
      title:
        lowStock.length === 1
          ? '1 produto precisa de reposição'
          : `${lowStock.length} produtos precisam de reposição`,
      detail:
        outCount > 0
          ? `${outCount} já ${outCount === 1 ? 'está esgotado' : 'estão esgotados'} na vitrine pública.`
          : `Inclui ${lowStock[0].name} (${lowStock[0].stockQuantity} un.).`,
      actionModule: 'produtos',
      actionLabel: 'Abrir estoque',
    });
  }

  // 5. Most booked service in the last 7 days
  const weekStart = addDays(todayKey, -6);
  const weekAppts = appointments.filter(
    (a) =>
      a.date >= weekStart &&
      a.date <= todayKey &&
      a.status !== 'canceled' &&
      a.status !== 'no_show',
  );
  if (weekAppts.length > 0) {
    const counts = new Map<string, number>();
    for (const a of weekAppts) {
      counts.set(a.serviceNameSnapshot, (counts.get(a.serviceNameSnapshot) ?? 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) {
      insights.push({
        id: 'top-service',
        tone: 'success',
        title: `O serviço mais contratado desta semana foi ${top[0]}`,
        detail: `${top[1]} ${top[1] === 1 ? 'reserva registrada' : 'reservas registradas'} nos últimos 7 dias.`,
        actionModule: 'financeiro',
        actionLabel: 'Ver desempenho',
      });
    }
  }

  if (insights.length === 0) {
    insights.push({
      id: 'all-clear',
      tone: 'success',
      title: 'Operação organizada e sem pendências críticas',
      detail: 'Novos alertas aparecerão automaticamente conforme reservas e estoque forem atualizados.',
    });
  }

  return insights.slice(0, 5);
}

export function calculateSaaSMetrics(rows: SuperadminBarbershopRow[], now = new Date()) {
  let active = 0;
  let pending = 0;
  let expired = 0;
  let expiringSoon = 0;
  let canceled = 0;
  let mrrCents = 0;
  let totalAppointments = 0;

  for (const r of rows) {
    totalAppointments += r.appointmentCount;
    const days = getSubscriptionDaysRemaining(r.subscriptionExpiresAt, now);
    if (r.subscriptionStatus === 'active') {
      active++;
      mrrCents += r.plan === 'annual' ? Math.round(89000 / 12) : 8900;
      if (days > 0 && days <= 7) expiringSoon++;
    } else if (r.subscriptionStatus === 'trialing') {
      if (days > 0) {
        active++;
        if (days <= 3) expiringSoon++;
      } else {
        expired++;
      }
    } else if (r.subscriptionStatus === 'pending' || r.subscriptionStatus === 'past_due') {
      pending++;
    } else if (r.subscriptionStatus === 'expired') {
      expired++;
    } else if (r.subscriptionStatus === 'canceled') {
      canceled++;
    }
  }

  return {
    totalBarbershops: rows.length,
    active,
    pending,
    expired,
    expiringSoon,
    canceled,
    mrrCents,
    arrCents: mrrCents * 12,
    totalAppointments,
  };
}
