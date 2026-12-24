import type {
  Appointment,
  DayKey,
  DaySchedule,
  Professional,
  WeeklySchedule,
} from '../types/index.ts';

export const DAY_LABELS: Record<DayKey, { short: string; full: string }> = {
  '0': { short: 'Dom', full: 'Domingo' },
  '1': { short: 'Seg', full: 'Segunda-feira' },
  '2': { short: 'Ter', full: 'Terça-feira' },
  '3': { short: 'Qua', full: 'Quarta-feira' },
  '4': { short: 'Qui', full: 'Quinta-feira' },
  '5': { short: 'Sex', full: 'Sexta-feira' },
  '6': { short: 'Sáb', full: 'Sábado' },
};

export const DAY_KEYS: DayKey[] = ['1', '2', '3', '4', '5', '6', '0'];

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

export interface ZonedDateParts {
  dateKey: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  minutes: number;
  dayKey: DayKey;
}

/**
 * Extracts wall-clock date/time components for a specific IANA timezone
 * (defaults to America/Sao_Paulo) regardless of server or browser local TZ.
 */
export function getZonedDateParts(
  date: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): ZonedDateParts {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const year = Number(map['year']);
  const month = Number(map['month']);
  const day = Number(map['day']);
  const rawHour = Number(map['hour']);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map['minute']);
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const weekday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
  return {
    dateKey,
    year,
    month,
    day,
    hour,
    minute,
    minutes: hour * 60 + minute,
    dayKey: String(weekday) as DayKey,
  };
}

export function getTodayKeyInZone(
  timeZone: string = DEFAULT_TIMEZONE,
  now: Date = new Date(),
): string {
  return getZonedDateParts(now, timeZone).dateKey;
}

export function timeToMinutes(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return 0;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return Math.max(0, Math.min(23, h)) * 60 + Math.max(0, Math.min(59, m));
}

export function minutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function toDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1, 12, 0, 0));
}

export function addDays(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 1970, (m || 1) - 1, (d || 1) + delta, 12, 0, 0));
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

export function getDayKey(dateKey: string): DayKey {
  return String(parseDateKey(dateKey).getUTCDay()) as DayKey;
}

export function formatCurrencyBRL(cents: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format((cents || 0) / 100);
}

export function formatDateShortBR(dateKey: string): string {
  const d = parseDateKey(dateKey);
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
  })
    .format(d)
    .replace('.', '');
}

export function formatDateLongBR(dateKey: string): string {
  const d = parseDateKey(dateKey);
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    weekday: 'long',
    day: '2-digit',
    month: 'long',
  }).format(d);
}

export function formatDateFullBR(dateKey: string): string {
  const d = parseDateKey(dateKey);
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

/**
 * Formats a calendar date key relative to the establishment's current date:
 * - "Hoje" when matching todayKey
 * - "Amanhã" when matching tomorrow in the establishment's calendar
 * - Full weekday + complete date for later dates (e.g. "Segunda-feira, 28 de dezembro de 2026")
 */
export function formatRelativeDateLabel(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return 'Hoje';
  if (dateKey === addDays(todayKey, 1)) return 'Amanhã';
  return `${DAY_LABELS[getDayKey(dateKey)].full}, ${formatDateFullBR(dateKey)}`;
}

export function formatPhoneBR(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10)
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

export function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function rangesOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface SlotOption {
  startMinutes: number;
  endMinutes: number;
  label: string;
  availableProfessionalIds: number[];
}

export interface AvailabilityInput {
  date: string;
  durationMinutes: number;
  businessHours: WeeklySchedule;
  professionals: Pick<Professional, 'id' | 'isActive' | 'workHoursJson'>[];
  existingAppointments: Pick<
    Appointment,
    'id' | 'professionalId' | 'date' | 'startMinutes' | 'endMinutes' | 'status'
  >[];
  preferredProfessionalId?: number | null;
  now?: Date;
  timeZone?: string;
  stepMinutes?: number;
  ignoreAppointmentId?: number;
  allowPast?: boolean;
}

export function isWindowAllowedForDay(
  start: number,
  end: number,
  day: DaySchedule | undefined,
): boolean {
  if (!day || !day.enabled) return false;
  const open = timeToMinutes(day.open);
  const close = timeToMinutes(day.close);
  if (start < open || end > close) return false;
  if (day.breakStart && day.breakEnd) {
    const bStart = timeToMinutes(day.breakStart);
    const bEnd = timeToMinutes(day.breakEnd);
    if (bEnd > bStart && rangesOverlap(start, end, bStart, bEnd)) {
      return false;
    }
  }
  return true;
}

export function isProfessionalAvailable(
  professional: Pick<Professional, 'id' | 'isActive' | 'workHoursJson'>,
  date: string,
  startMinutes: number,
  endMinutes: number,
  businessHours: WeeklySchedule,
  existingAppointments: Pick<
    Appointment,
    'id' | 'professionalId' | 'date' | 'startMinutes' | 'endMinutes' | 'status'
  >[],
  ignoreAppointmentId?: number,
): boolean {
  if (!professional.isActive) return false;
  const dayKey = getDayKey(date);
  if (!isWindowAllowedForDay(startMinutes, endMinutes, businessHours[dayKey])) {
    return false;
  }
  if (!isWindowAllowedForDay(startMinutes, endMinutes, professional.workHoursJson?.[dayKey])) {
    return false;
  }
  const hasConflict = existingAppointments.some(
    (appt) =>
      appt.id !== ignoreAppointmentId &&
      appt.professionalId === professional.id &&
      appt.date === date &&
      appt.status !== 'canceled' &&
      appt.status !== 'no_show' &&
      rangesOverlap(startMinutes, endMinutes, appt.startMinutes, appt.endMinutes),
  );
  return !hasConflict;
}

export function computeAvailableSlots(input: AvailabilityInput): SlotOption[] {
  const {
    date,
    durationMinutes,
    businessHours,
    professionals,
    existingAppointments,
    preferredProfessionalId = null,
    now = new Date(),
    timeZone = DEFAULT_TIMEZONE,
    stepMinutes = 15,
    ignoreAppointmentId,
    allowPast = false,
  } = input;

  if (durationMinutes <= 0) return [];
  const dayKey = getDayKey(date);
  const shopDay = businessHours[dayKey];
  if (!shopDay || !shopDay.enabled) return [];

  const zonedNow = getZonedDateParts(now, timeZone);
  const todayKey = zonedNow.dateKey;
  if (!allowPast && date < todayKey) return [];

  const currentMinutes = zonedNow.minutes;
  const minStart =
    !allowPast && date === todayKey
      ? Math.ceil((currentMinutes + 10) / stepMinutes) * stepMinutes
      : 0;

  const candidates = professionals.filter(
    (p) => p.isActive && (preferredProfessionalId === null || p.id === preferredProfessionalId),
  );
  if (candidates.length === 0) return [];

  const shopOpen = timeToMinutes(shopDay.open);
  const shopClose = timeToMinutes(shopDay.close);
  const slots: SlotOption[] = [];

  for (let start = shopOpen; start + durationMinutes <= shopClose; start += stepMinutes) {
    if (start < minStart) continue;
    const end = start + durationMinutes;
    if (!isWindowAllowedForDay(start, end, shopDay)) continue;

    const availableIds = candidates
      .filter((p) =>
        isProfessionalAvailable(
          p,
          date,
          start,
          end,
          businessHours,
          existingAppointments,
          ignoreAppointmentId,
        ),
      )
      .map((p) => p.id);

    if (availableIds.length > 0) {
      slots.push({
        startMinutes: start,
        endMinutes: end,
        label: minutesToTime(start),
        availableProfessionalIds: availableIds,
      });
    }
  }

  return slots;
}

export interface NextAvailableSlot {
  date: string;
  startMinutes: number;
  endMinutes: number;
  label: string;
  professionalId: number;
  professionalName: string;
  isToday: boolean;
  isTomorrow: boolean;
  displayText: string;
}

/**
 * Scans forward from startDate (defaulting to today) up to maxDaysAhead days
 * to locate the first real available slot respecting shop hours, professional
 * schedules, breaks, closed days, past-time cutoff, and active bookings.
 */
export function findNextAvailableSlot(input: {
  durationMinutes: number;
  businessHours: WeeklySchedule;
  professionals: Pick<Professional, 'id' | 'name' | 'isActive' | 'workHoursJson'>[];
  existingAppointments: Pick<
    Appointment,
    'id' | 'professionalId' | 'date' | 'startMinutes' | 'endMinutes' | 'status'
  >[];
  preferredProfessionalId?: number | null;
  now?: Date;
  timeZone?: string;
  startDate?: string;
  maxDaysAhead?: number;
  stepMinutes?: number;
}): NextAvailableSlot | null {
  const {
    durationMinutes,
    businessHours,
    professionals,
    existingAppointments,
    preferredProfessionalId = null,
    now = new Date(),
    timeZone = DEFAULT_TIMEZONE,
    maxDaysAhead = 30,
    stepMinutes = 15,
  } = input;

  if (durationMinutes <= 0) return null;
  const todayKey = getTodayKeyInZone(timeZone, now);
  const startKey = input.startDate && input.startDate >= todayKey ? input.startDate : todayKey;
  const tomorrowKey = addDays(todayKey, 1);

  for (let offset = 0; offset <= maxDaysAhead; offset++) {
    const candidateDate = addDays(startKey, offset);
    const slots = computeAvailableSlots({
      date: candidateDate,
      durationMinutes,
      businessHours,
      professionals,
      existingAppointments,
      preferredProfessionalId,
      now,
      timeZone,
      stepMinutes,
    });
    if (slots.length === 0) continue;

    const first = slots[0];
    const chosenId =
      preferredProfessionalId && first.availableProfessionalIds.includes(preferredProfessionalId)
        ? preferredProfessionalId
        : pickBestProfessional(first.availableProfessionalIds, candidateDate, existingAppointments);
    if (chosenId === null) continue;

    const prof = professionals.find((p) => p.id === chosenId);
    const isToday = candidateDate === todayKey;
    const isTomorrow = candidateDate === tomorrowKey;
    const formattedTime = first.label.replace(':', 'h');
    const dayPrefix = formatRelativeDateLabel(candidateDate, todayKey);
    const profName = prof?.name ?? 'profissional disponível';
    const firstName = profName.split(/\s+/)[0] || profName;

    return {
      date: candidateDate,
      startMinutes: first.startMinutes,
      endMinutes: first.endMinutes,
      label: first.label,
      professionalId: chosenId,
      professionalName: profName,
      isToday,
      isTomorrow,
      displayText: `${dayPrefix}, às ${formattedTime}, com ${firstName}`,
    };
  }

  return null;
}

/**
 * Selects the least-busy available professional for automatic assignment ("sem preferência").
 */
export function pickBestProfessional(
  availableIds: number[],
  date: string,
  existingAppointments: Pick<Appointment, 'professionalId' | 'date' | 'status'>[],
): number | null {
  if (availableIds.length === 0) return null;
  const counts = new Map<number, number>();
  for (const id of availableIds) counts.set(id, 0);
  for (const appt of existingAppointments) {
    if (
      appt.date === date &&
      appt.status !== 'canceled' &&
      appt.status !== 'no_show' &&
      counts.has(appt.professionalId)
    ) {
      counts.set(appt.professionalId, (counts.get(appt.professionalId) ?? 0) + 1);
    }
  }
  return [...availableIds].sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))[0] ?? null;
}

export function isShopOpenNow(
  businessHours: WeeklySchedule,
  now = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): {
  open: boolean;
  label: string;
} {
  const zoned = getZonedDateParts(now, timeZone);
  const today = businessHours[zoned.dayKey];
  const mins = zoned.minutes;
  if (today && today.enabled) {
    const openMin = timeToMinutes(today.open);
    const closeMin = timeToMinutes(today.close);
    if (mins >= openMin && mins < closeMin) {
      return { open: true, label: `Aberto agora · fecha às ${today.close}` };
    }
    if (mins < openMin) {
      return { open: false, label: `Fechado · abre hoje às ${today.open}` };
    }
  }
  for (let offset = 1; offset <= 7; offset++) {
    const nextDateKey = addDays(zoned.dateKey, offset);
    const nk = getDayKey(nextDateKey);
    const sched = businessHours[nk];
    if (sched && sched.enabled) {
      const dayText = offset === 1 ? 'amanhã' : DAY_LABELS[nk].short.toLowerCase();
      return { open: false, label: `Fechado · abre ${dayText} às ${sched.open}` };
    }
  }
  return { open: false, label: 'Fechado temporariamente' };
}

export interface PasswordStrength {
  score: number; // 0..4
  label: string;
  valid: boolean;
  checks: {
    length: boolean;
    upper: boolean;
    lower: boolean;
    number: boolean;
  };
}

export function evaluatePasswordStrength(password: string): PasswordStrength {
  const checks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /\d/.test(password),
  };
  const score = Object.values(checks).filter(Boolean).length;
  const labels = ['Muito fraca', 'Fraca', 'Razoável', 'Boa', 'Forte'];
  return {
    score,
    label: labels[score] ?? 'Fraca',
    valid: checks.length && checks.upper && checks.lower && checks.number,
    checks,
  };
}

export function getGreeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

export function getStatusLabel(status: Appointment['status']): string {
  switch (status) {
    case 'pending':
      return 'Pendente';
    case 'confirmed':
      return 'Confirmado';
    case 'in_progress':
      return 'Em atendimento';
    case 'awaiting_payment':
      return 'Aguardando pagamento';
    case 'completed':
      return 'Concluído';
    case 'canceled':
      return 'Cancelado';
    case 'no_show':
      return 'Não compareceu';
  }
}

export function getProfessionalDisplayName(
  prof: Pick<Professional, 'name' | 'displayName'> | null | undefined,
): string {
  if (!prof) return 'Profissional';
  const custom = prof.displayName?.trim();
  return custom && custom.length > 0 ? custom : prof.name;
}

export function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

export function getWeekDates(anchorDate: string): string[] {
  const day = Number(getDayKey(anchorDate));
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = addDays(anchorDate, diffToMonday);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export function getMonthGrid(year: number, monthIndex: number): (string | null)[] {
  const first = new Date(Date.UTC(year, monthIndex, 1, 12, 0, 0));
  const firstDay = first.getUTCDay();
  const startOffset = firstDay === 0 ? 6 : firstDay - 1; // Monday first
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0, 12, 0, 0)).getUTCDate();
  const cells: (string | null)[] = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  const ym = `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}`;
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push(`${ym}-${String(day).padStart(2, '0')}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}
