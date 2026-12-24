import type {
  Appointment,
  Barbershop,
  ClientRecord,
  ClientSegment,
  ClientSummary,
  CrmConfig,
  Professional,
  ServiceItem,
  WhatsAppTemplates,
} from '../types/index.ts';
import {
  addDays,
  computeAvailableSlots,
  formatDateShortBR,
  minutesToTime,
  parseDateKey,
  toDateKey,
} from './scheduling.ts';

export const DEFAULT_WHATSAPP_TEMPLATES: WhatsAppTemplates = {
  returnReminder:
    'Olá, {nome_cliente}! Tudo bem? 💈\n\nJá faz um tempinho desde seu último atendimento na {barbearia}. Temos alguns horários disponíveis nesta semana.\n\nAgende seu próximo corte pelo nosso link:\n{link_agendamento}',
  birthday:
    'Feliz aniversário, {nome_cliente}! 🎉\n\nA equipe da {barbearia} deseja um excelente dia e muitas conquistas!',
  availableSlot:
    'Olá, {nome_cliente}! Surgiu um horário com {profissional} para {data}, às {horario}.\n\nCaso tenha interesse, você pode consultar a disponibilidade pelo link abaixo:\n{link_agendamento}',
};

export const DEFAULT_CRM_CONFIG: CrmConfig = {
  recurringMinVisits: 3,
  recurringWindowDays: 90,
  vipMinVisits: 8,
  vipMinSpentCents: 60000,
  inactiveDays: 60,
  returnSoonWindowDays: 5,
  customTags: [],
  templates: DEFAULT_WHATSAPP_TEMPLATES,
};

export const SEGMENT_LABELS: Record<ClientSegment, string> = {
  new: 'Novo',
  recurring: 'Recorrente',
  vip: 'VIP',
  return_soon: 'Retorno previsto',
  at_risk: 'Em risco',
  inactive: 'Inativo',
  birthday: 'Aniversariante',
};

export function resolveCrmConfig(raw?: Partial<CrmConfig> | null): CrmConfig {
  return {
    recurringMinVisits: Number.isFinite(raw?.recurringMinVisits)
      ? Math.max(2, Math.min(20, Number(raw!.recurringMinVisits)))
      : DEFAULT_CRM_CONFIG.recurringMinVisits,
    recurringWindowDays: Number.isFinite(raw?.recurringWindowDays)
      ? Math.max(15, Math.min(365, Number(raw!.recurringWindowDays)))
      : DEFAULT_CRM_CONFIG.recurringWindowDays,
    vipMinVisits: Number.isFinite(raw?.vipMinVisits)
      ? Math.max(2, Math.min(100, Number(raw!.vipMinVisits)))
      : DEFAULT_CRM_CONFIG.vipMinVisits,
    vipMinSpentCents: Number.isFinite(raw?.vipMinSpentCents)
      ? Math.max(0, Number(raw!.vipMinSpentCents))
      : DEFAULT_CRM_CONFIG.vipMinSpentCents,
    inactiveDays: Number.isFinite(raw?.inactiveDays)
      ? Math.max(15, Math.min(365, Number(raw!.inactiveDays)))
      : DEFAULT_CRM_CONFIG.inactiveDays,
    returnSoonWindowDays: Number.isFinite(raw?.returnSoonWindowDays)
      ? Math.max(1, Math.min(30, Number(raw!.returnSoonWindowDays)))
      : DEFAULT_CRM_CONFIG.returnSoonWindowDays,
    customTags: Array.isArray(raw?.customTags)
      ? raw!.customTags.map((t) => String(t).trim()).filter(Boolean).slice(0, 24)
      : [],
    templates: {
      returnReminder:
        raw?.templates?.returnReminder?.trim() || DEFAULT_WHATSAPP_TEMPLATES.returnReminder,
      birthday: raw?.templates?.birthday?.trim() || DEFAULT_WHATSAPP_TEMPLATES.birthday,
      availableSlot:
        raw?.templates?.availableSlot?.trim() || DEFAULT_WHATSAPP_TEMPLATES.availableSlot,
    },
  };
}

/**
 * Normalizes Brazilian phone numbers into a canonical digits-only key
 * so "(11) 99999-0000", "11999990000" and "+55 11 99999-0000" match identically.
 */
export function normalizePhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return digits.slice(2);
  }
  return digits;
}

export function daysBetweenDateKeys(older: string, newer: string): number {
  const a = parseDateKey(older).getTime();
  const b = parseDateKey(newer).getTime();
  return Math.round((b - a) / 86400000);
}

export function isBirthdayInMonth(birthDate: string | null | undefined, monthIndex: number): boolean {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return false;
  const [, m] = birthDate.split('-').map(Number);
  return m - 1 === monthIndex;
}

export function isBirthdayInNextDays(birthDate: string | null | undefined, now: Date, days = 7): boolean {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return false;
  const [, m, d] = birthDate.split('-').map(Number);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
  const thisYear = new Date(now.getFullYear(), (m || 1) - 1, d || 1, 12, 0, 0);
  let diff = Math.round((thisYear.getTime() - today.getTime()) / 86400000);
  if (diff < -1) {
    const nextYear = new Date(now.getFullYear() + 1, (m || 1) - 1, d || 1, 12, 0, 0);
    diff = Math.round((nextYear.getTime() - today.getTime()) / 86400000);
  }
  return diff >= 0 && diff <= days;
}

export function renderMessageTemplate(
  template: string,
  vars: {
    nome_cliente?: string;
    barbearia?: string;
    link_agendamento?: string;
    profissional?: string;
    data?: string;
    horario?: string;
  },
): string {
  return template
    .replaceAll('{nome_cliente}', vars.nome_cliente || 'cliente')
    .replaceAll('{barbearia}', vars.barbearia || 'nossa barbearia')
    .replaceAll('{link_agendamento}', vars.link_agendamento || '')
    .replaceAll('{profissional}', vars.profissional || 'nossa equipe')
    .replaceAll('{data}', vars.data || '')
    .replaceAll('{horario}', vars.horario || '');
}

export function buildClientSummaries(params: {
  clients: ClientRecord[];
  appointments: Appointment[];
  professionals: Professional[];
  config?: CrmConfig | null;
  now?: Date;
}): ClientSummary[] {
  const { clients, appointments, professionals, now = new Date() } = params;
  const config = resolveCrmConfig(params.config);
  const todayKey = toDateKey(now);
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const profMap = new Map(professionals.map((p) => [p.id, p]));

  // Group appointments by clientId first, falling back to normalized phone for unlinked legacy rows
  const byClientId = new Map<number, Appointment[]>();
  const byPhone = new Map<string, Appointment[]>();
  for (const a of appointments) {
    if (a.clientId) {
      const list = byClientId.get(a.clientId) ?? [];
      list.push(a);
      byClientId.set(a.clientId, list);
    } else {
      const np = normalizePhone(a.clientWhatsapp);
      if (np) {
        const list = byPhone.get(np) ?? [];
        list.push(a);
        byPhone.set(np, list);
      }
    }
  }

  return clients.map((client) => {
    const linked = byClientId.get(client.id) ?? [];
    const fallback =
      client.normalizedPhone && linked.length === 0 ? (byPhone.get(client.normalizedPhone) ?? []) : [];
    const clientAppts = [...linked, ...fallback].sort((a, b) =>
      a.date === b.date ? a.startMinutes - b.startMinutes : a.date.localeCompare(b.date),
    );

    const completed = clientAppts.filter((a) => a.status === 'completed');
    const canceledCount = clientAppts.filter((a) => a.status === 'canceled').length;
    const noShowCount = clientAppts.filter((a) => a.status === 'no_show').length;
    const totalSpentCents = completed.reduce((acc, a) => acc + (a.priceCentsSnapshot || 0), 0);
    const averageTicketCents =
      completed.length > 0 ? Math.round(totalSpentCents / completed.length) : 0;

    // Last completed visit
    const completedDates = completed
      .map((a) => a.effectiveDate || a.date)
      .sort();
    const lastVisitDate = completedDates.length > 0 ? completedDates[completedDates.length - 1] : null;
    const daysSinceLastVisit = lastVisitDate ? Math.max(0, daysBetweenDateKeys(lastVisitDate, todayKey)) : null;

    // Next scheduled appointment (confirmed, pending, in_progress or awaiting_payment >= now)
    const upcoming = clientAppts.find(
      (a) =>
        (a.status === 'confirmed' ||
          a.status === 'pending' ||
          a.status === 'in_progress' ||
          a.status === 'awaiting_payment') &&
        (a.date > todayKey || (a.date === todayKey && a.endMinutes >= nowMins)),
    );

    // Average frequency in days between distinct completed visit dates (ignores canceled & no_show)
    const distinctCompletedDates = Array.from(new Set(completedDates)).sort();
    let averageFrequencyDays: number | null = null;
    if (distinctCompletedDates.length >= 2) {
      let sumDiffs = 0;
      let count = 0;
      for (let i = 1; i < distinctCompletedDates.length; i++) {
        const diff = daysBetweenDateKeys(distinctCompletedDates[i - 1], distinctCompletedDates[i]);
        if (diff > 0) {
          sumDiffs += diff;
          count++;
        }
      }
      if (count > 0) averageFrequencyDays = Math.round(sumDiffs / count);
    }

    const daysUntilExpectedReturn =
      averageFrequencyDays !== null && daysSinceLastVisit !== null
        ? averageFrequencyDays - daysSinceLastVisit
        : null;

    // Favorite professional (most completed visits; fallback to preferredProfessionalId or any visit)
    const validForFav = completed.length > 0 ? completed : clientAppts.filter((a) => a.status !== 'canceled' && a.status !== 'no_show');
    const profCounts = new Map<number, number>();
    const svcCounts = new Map<string, number>();
    for (const a of validForFav) {
      profCounts.set(a.professionalId, (profCounts.get(a.professionalId) ?? 0) + 1);
      svcCounts.set(a.serviceNameSnapshot, (svcCounts.get(a.serviceNameSnapshot) ?? 0) + 1);
    }
    const topProfEntry = [...profCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const favProfId = topProfEntry?.[0] ?? client.preferredProfessionalId ?? null;
    const favProfName = favProfId ? (profMap.get(favProfId)?.name ?? null) : null;
    const favSvcName = [...svcCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

    // Segmentation rules
    const segments: ClientSegment[] = [];
    const windowCutoff = addDays(todayKey, -config.recurringWindowDays);
    const recentCompleted = completed.filter((a) => a.date >= windowCutoff);

    if (completed.length <= 1) segments.push('new');
    if (recentCompleted.length >= config.recurringMinVisits) segments.push('recurring');
    if (completed.length >= config.vipMinVisits || totalSpentCents >= config.vipMinSpentCents) {
      segments.push('vip');
    }
    if (daysSinceLastVisit !== null && daysSinceLastVisit > config.inactiveDays) {
      segments.push('inactive');
    } else if (
      averageFrequencyDays !== null &&
      daysUntilExpectedReturn !== null &&
      !upcoming
    ) {
      if (daysUntilExpectedReturn < -2) {
        segments.push('at_risk');
      } else if (daysUntilExpectedReturn <= config.returnSoonWindowDays) {
        segments.push('return_soon');
      }
    }
    if (isBirthdayInMonth(client.birthDate, now.getMonth())) {
      segments.push('birthday');
    }

    return {
      ...client,
      lastVisitDate,
      nextAppointmentDate: upcoming?.date ?? null,
      nextAppointmentMinutes: upcoming?.startMinutes ?? null,
      favoriteProfessionalId: favProfId,
      favoriteProfessionalName: favProfName,
      favoriteServiceName: favSvcName,
      completedCount: completed.length,
      totalAppointmentsCount: clientAppts.length,
      canceledCount,
      noShowCount,
      totalSpentCents,
      averageTicketCents,
      averageFrequencyDays,
      daysSinceLastVisit,
      daysUntilExpectedReturn,
      segments,
    };
  });
}

export interface CrmDashboardMetrics {
  totalClients: number;
  newThisMonth: number;
  recurringCount: number;
  inactiveCount: number;
  birthdaysThisMonth: number;
  returnSoonCount: number;
  retentionRate: number;
  averageTicketPerClientCents: number;
  growthSeries: { label: string; total: number; novos: number }[];
  frequencyDistribution: { label: string; count: number }[];
  newVsRecurring: { label: string; value: number }[];
}

export function computeCrmDashboard(summaries: ClientSummary[], now = new Date()): CrmDashboardMetrics {
  const totalClients = summaries.length;
  const currentMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const newThisMonth = summaries.filter((c) => c.createdAt.slice(0, 7) === currentMonthPrefix).length;
  const recurringCount = summaries.filter((c) => c.segments.includes('recurring')).length;
  const inactiveCount = summaries.filter((c) => c.segments.includes('inactive')).length;
  const birthdaysThisMonth = summaries.filter((c) => c.segments.includes('birthday')).length;
  const returnSoonCount = summaries.filter(
    (c) => c.segments.includes('return_soon') || c.segments.includes('at_risk'),
  ).length;

  const withCompleted = summaries.filter((c) => c.completedCount >= 1);
  const returningClients = summaries.filter((c) => c.completedCount >= 2);
  const retentionRate =
    withCompleted.length > 0 ? Math.round((returningClients.length / withCompleted.length) * 100) : 0;

  const totalSpentAll = withCompleted.reduce((acc, c) => acc + c.totalSpentCents, 0);
  const averageTicketPerClientCents =
    withCompleted.length > 0 ? Math.round(totalSpentAll / withCompleted.length) : 0;

  // 6-month cumulative growth series
  const monthFormatter = new Intl.DateTimeFormat('pt-BR', { month: 'short' });
  const growthSeries: { label: string; total: number; novos: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1, 12, 0, 0);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const novos = summaries.filter((c) => c.createdAt.slice(0, 7) === key).length;
    const total = summaries.filter((c) => c.createdAt.slice(0, 7) <= key).length;
    growthSeries.push({
      label: monthFormatter.format(d).replace('.', ''),
      total,
      novos,
    });
  }

  const frequencyDistribution = [
    {
      label: 'Até 15d',
      count: summaries.filter((c) => c.averageFrequencyDays !== null && c.averageFrequencyDays <= 15)
        .length,
    },
    {
      label: '16–30d',
      count: summaries.filter(
        (c) =>
          c.averageFrequencyDays !== null &&
          c.averageFrequencyDays >= 16 &&
          c.averageFrequencyDays <= 30,
      ).length,
    },
    {
      label: '31–60d',
      count: summaries.filter(
        (c) =>
          c.averageFrequencyDays !== null &&
          c.averageFrequencyDays >= 31 &&
          c.averageFrequencyDays <= 60,
      ).length,
    },
    {
      label: '+60d',
      count: summaries.filter((c) => c.averageFrequencyDays !== null && c.averageFrequencyDays > 60)
        .length,
    },
    {
      label: 'Única visita',
      count: summaries.filter((c) => c.averageFrequencyDays === null && c.completedCount >= 1).length,
    },
  ];

  const newOnly = summaries.filter((c) => c.completedCount <= 1).length;
  const newVsRecurring = [
    { label: 'Recorrentes (2+ visitas)', value: returningClients.length },
    { label: 'Novos / 1 visita', value: newOnly },
  ];

  return {
    totalClients,
    newThisMonth,
    recurringCount,
    inactiveCount,
    birthdaysThisMonth,
    returnSoonCount,
    retentionRate,
    averageTicketPerClientCents,
    growthSeries,
    frequencyDistribution,
    newVsRecurring,
  };
}

export type OpportunityKind =
  | 'return_soon'
  | 'at_risk'
  | 'birthday'
  | 'recurring_no_next'
  | 'idle_slot_match';

export interface RetentionOpportunity {
  id: string;
  kind: OpportunityKind;
  title: string;
  detail: string;
  clientId: number;
  clientName: string;
  clientWhatsapp: string;
  promoConsent: boolean;
  preferredProfName: string | null;
  suggestedTemplate: keyof WhatsAppTemplates;
  suggestedDate?: string;
  suggestedTime?: string;
  badgeLabel: string;
  tone: 'positive' | 'opportunity' | 'warning';
}

export function computeTodayOpportunities(params: {
  summaries: ClientSummary[];
  barbershop: Barbershop;
  professionals: Professional[];
  services: ServiceItem[];
  appointments: Appointment[];
  now?: Date;
}): RetentionOpportunity[] {
  const { summaries, barbershop, professionals, services, appointments, now = new Date() } = params;
  const todayKey = toDateKey(now);
  const out: RetentionOpportunity[] = [];
  const usedClients = new Set<number>();

  // 1. Clients close to expected return
  for (const c of summaries) {
    if (c.segments.includes('return_soon') && !c.nextAppointmentDate) {
      usedClients.add(c.id);
      out.push({
        id: `ret-${c.id}`,
        kind: 'return_soon',
        title: `${c.name} pode estar próximo do próximo corte.`,
        detail: `Frequência média de ${c.averageFrequencyDays} dias. Último atendimento há ${c.daysSinceLastVisit} dias.${
          c.favoriteProfessionalName ? ` Profissional favorito — ${c.favoriteProfessionalName.split(' ')[0]}.` : ''
        }`,
        clientId: c.id,
        clientName: c.name,
        clientWhatsapp: c.whatsapp,
        promoConsent: c.promoConsent,
        preferredProfName: c.favoriteProfessionalName,
        suggestedTemplate: 'returnReminder',
        badgeLabel: 'Retorno previsto',
        tone: 'opportunity',
      });
    }
  }

  // 2. Clients overdue (at_risk)
  for (const c of summaries) {
    if (usedClients.has(c.id)) continue;
    if (c.segments.includes('at_risk') && !c.nextAppointmentDate) {
      usedClients.add(c.id);
      out.push({
        id: `risk-${c.id}`,
        kind: 'at_risk',
        title: `${c.name} ultrapassou o ciclo habitual.`,
        detail: `Costuma voltar a cada ${c.averageFrequencyDays} dias, mas está há ${c.daysSinceLastVisit} dias sem visita.`,
        clientId: c.id,
        clientName: c.name,
        clientWhatsapp: c.whatsapp,
        promoConsent: c.promoConsent,
        preferredProfName: c.favoriteProfessionalName,
        suggestedTemplate: 'returnReminder',
        badgeLabel: 'Em risco',
        tone: 'warning',
      });
    }
  }

  // 3. Birthdays in the next 7 days
  for (const c of summaries) {
    if (isBirthdayInNextDays(c.birthDate, now, 7)) {
      out.push({
        id: `bday-${c.id}`,
        kind: 'birthday',
        title: `Aniversário de ${c.name} chegando.`,
        detail: `Envie uma felicitação personalizada pela equipe da ${barbershop.name}.`,
        clientId: c.id,
        clientName: c.name,
        clientWhatsapp: c.whatsapp,
        promoConsent: c.promoConsent,
        preferredProfName: c.favoriteProfessionalName,
        suggestedTemplate: 'birthday',
        badgeLabel: 'Aniversariante',
        tone: 'positive',
      });
    }
  }

  // 4. Recurring clients without a next appointment
  for (const c of summaries) {
    if (usedClients.has(c.id)) continue;
    if (c.segments.includes('recurring') && !c.nextAppointmentDate) {
      usedClients.add(c.id);
      out.push({
        id: `rec-${c.id}`,
        kind: 'recurring_no_next',
        title: `${c.name} é recorrente e está sem próximo horário.`,
        detail: `${c.completedCount} atendimentos concluídos.${
          c.favoriteProfessionalName ? ` Costuma agendar com ${c.favoriteProfessionalName.split(' ')[0]}.` : ''
        }`,
        clientId: c.id,
        clientName: c.name,
        clientWhatsapp: c.whatsapp,
        promoConsent: c.promoConsent,
        preferredProfName: c.favoriteProfessionalName,
        suggestedTemplate: 'returnReminder',
        badgeLabel: 'Sem agendamento',
        tone: 'opportunity',
      });
    }
    if (out.length >= 10) break;
  }

  // 5. Idle slot today matched with an interested client (return_soon/at_risk/recurring)
  const activeProfs = professionals.filter((p) => p.isActive);
  const activeSvcs = services.filter((s) => s.isActive);
  if (activeProfs.length > 0 && activeSvcs.length > 0) {
    const minDur = Math.min(...activeSvcs.map((s) => s.durationMinutes));
    const openToday = computeAvailableSlots({
      date: todayKey,
      durationMinutes: Math.max(20, Math.min(40, minDur)),
      businessHours: barbershop.businessHoursJson,
      professionals: activeProfs,
      existingAppointments: appointments,
      now,
      stepMinutes: 30,
    });
    if (openToday.length > 0) {
      const slot = openToday[0];
      const prof = activeProfs.find((p) => slot.availableProfessionalIds.includes(p.id));
      const candidate = summaries.find(
        (c) =>
          c.promoConsent &&
          !c.nextAppointmentDate &&
          (c.favoriteProfessionalId === prof?.id || c.segments.includes('recurring')),
      );
      if (candidate && prof) {
        out.push({
          id: `slot-${candidate.id}-${slot.startMinutes}`,
          kind: 'idle_slot_match',
          title: `Encaixe hoje às ${minutesToTime(slot.startMinutes)} combina com ${candidate.name}.`,
          detail: `${prof.name.split(' ')[0]} está livre hoje (${formatDateShortBR(todayKey)}) às ${minutesToTime(slot.startMinutes)}.`,
          clientId: candidate.id,
          clientName: candidate.name,
          clientWhatsapp: candidate.whatsapp,
          promoConsent: candidate.promoConsent,
          preferredProfName: prof.name,
          suggestedTemplate: 'availableSlot',
          suggestedDate: formatDateShortBR(todayKey),
          suggestedTime: minutesToTime(slot.startMinutes),
          badgeLabel: 'Encaixe livre',
          tone: 'positive',
        });
      }
    }
  }

  return out.slice(0, 8);
}
