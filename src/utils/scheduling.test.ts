import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  computeAvailableSlots,
  DEFAULT_TIMEZONE,
  evaluatePasswordStrength,
  findNextAvailableSlot,
  formatRelativeDateLabel,
  getTodayKeyInZone,
  isShopOpenNow,
  minutesToTime,
  pickBestProfessional,
  slugify,
  timeToMinutes,
} from './scheduling';
import type { WeeklySchedule } from '../types/index';

const schedule: WeeklySchedule = {
  '0': { enabled: false, open: '09:00', close: '14:00' },
  '1': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '2': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '3': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '4': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '5': { enabled: true, open: '09:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00' },
  '6': { enabled: true, open: '09:00', close: '14:00' },
};

test('time conversions round-trip accurately', () => {
  assert.equal(timeToMinutes('09:30'), 570);
  assert.equal(minutesToTime(570), '09:30');
  assert.equal(minutesToTime(14 * 60 + 5), '14:05');
});

test('computeAvailableSlots blocks closed days, lunch breaks, and overlapping bookings', () => {
  // 2026-12-20 is Sunday (closed)
  const sundaySlots = computeAvailableSlots({
    date: '2026-12-20',
    durationMinutes: 60,
    businessHours: schedule,
    professionals: [{ id: 1, isActive: true, workHoursJson: schedule }],
    existingAppointments: [],
    now: new Date('2026-12-18T08:00:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 60,
  });
  assert.equal(sundaySlots.length, 0);

  // 2026-12-21 is Monday
  const mondaySlots = computeAvailableSlots({
    date: '2026-12-21',
    durationMinutes: 60,
    businessHours: schedule,
    professionals: [{ id: 1, isActive: true, workHoursJson: schedule }],
    existingAppointments: [
      { id: 10, professionalId: 1, date: '2026-12-21', startMinutes: 600, endMinutes: 660, status: 'confirmed' }, // 10:00-11:00
      { id: 11, professionalId: 1, date: '2026-12-21', startMinutes: 660, endMinutes: 720, status: 'canceled' }, // 11:00-12:00 freed!
    ],
    now: new Date('2026-12-18T08:00:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 60,
  });
  const labels = mondaySlots.map((s) => s.label);
  assert.equal(labels.includes('09:00'), true);
  assert.equal(labels.includes('10:00'), false);
  assert.equal(labels.includes('11:00'), true); // canceled booking is freed
  assert.equal(labels.includes('12:00'), false); // lunch break
  assert.equal(labels.includes('13:00'), true);
  assert.equal(labels.includes('18:00'), false);
});

test('computeAvailableSlots blocks past dates and past times on today', () => {
  const past = computeAvailableSlots({
    date: '2026-12-17',
    durationMinutes: 30,
    businessHours: schedule,
    professionals: [{ id: 1, isActive: true, workHoursJson: schedule }],
    existingAppointments: [],
    now: new Date('2026-12-18T11:20:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
  });
  assert.equal(past.length, 0);

  const today = computeAvailableSlots({
    date: '2026-12-18',
    durationMinutes: 60,
    businessHours: schedule,
    professionals: [{ id: 1, isActive: true, workHoursJson: schedule }],
    existingAppointments: [],
    now: new Date('2026-12-18T15:10:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 60,
  });
  assert.deepEqual(
    today.map((s) => s.label),
    ['16:00', '17:00'],
  );
});

test('pickBestProfessional chooses least busy available barber', () => {
  const chosen = pickBestProfessional([1, 2, 3], '2026-12-21', [
    { professionalId: 1, date: '2026-12-21', status: 'confirmed' },
    { professionalId: 1, date: '2026-12-21', status: 'pending' },
    { professionalId: 3, date: '2026-12-21', status: 'confirmed' },
    { professionalId: 2, date: '2026-12-21', status: 'canceled' },
  ]);
  assert.equal(chosen, 2);
});

test('findNextAvailableSlot returns Hoje when shop is open with availability today', () => {
  const next = findNextAvailableSlot({
    durationMinutes: 45,
    businessHours: schedule,
    professionals: [{ id: 1, name: 'Lucas Ferreira', isActive: true, workHoursJson: schedule }],
    existingAppointments: [],
    now: new Date('2026-12-21T10:00:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 15,
  });
  assert.ok(next);
  assert.equal(next.date, '2026-12-21');
  assert.equal(next.isToday, true);
  assert.equal(next.isTomorrow, false);
  assert.match(next.displayText, /^Hoje, às 10h15, com Lucas$/);
});

test('findNextAvailableSlot regression: late-night BRT (next day in UTC) reports Amanhã, not Hoje', () => {
  // 2026-12-21 22:16 in America/Sao_Paulo == 2026-12-22 01:16 UTC
  const lateNightUtc = new Date('2026-12-22T01:16:00Z');
  assert.equal(getTodayKeyInZone(DEFAULT_TIMEZONE, lateNightUtc), '2026-12-21');

  const next = findNextAvailableSlot({
    durationMinutes: 45,
    businessHours: schedule,
    professionals: [{ id: 1, name: 'Lucas Ferreira', isActive: true, workHoursJson: schedule }],
    existingAppointments: [],
    now: lateNightUtc,
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 15,
  });
  assert.ok(next);
  assert.equal(next.date, '2026-12-22');
  assert.equal(next.isToday, false);
  assert.equal(next.isTomorrow, true);
  assert.equal(next.displayText, 'Amanhã, às 09h00, com Lucas');

  const status = isShopOpenNow(schedule, lateNightUtc, DEFAULT_TIMEZONE);
  assert.equal(status.open, false);
  assert.equal(status.label, 'Fechado · abre amanhã às 09:00');
});

test('findNextAvailableSlot skips fully booked tomorrow and closed Sunday to next valid day', () => {
  // Saturday 2026-12-19 at 08:00 BRT -> Saturday is fully booked, Sunday 2026-12-20 is closed -> Monday 2026-12-21
  const fullSatAppointments = Array.from({ length: 5 }, (_, idx) => ({
    id: idx + 1,
    professionalId: 7,
    date: '2026-12-19',
    startMinutes: 540 + idx * 60,
    endMinutes: 600 + idx * 60,
    status: 'confirmed' as const,
  }));
  const next = findNextAvailableSlot({
    durationMinutes: 60,
    businessHours: schedule,
    professionals: [{ id: 7, name: 'Rafael Mendes', isActive: true, workHoursJson: schedule }],
    existingAppointments: fullSatAppointments,
    now: new Date('2026-12-19T08:00:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 60,
  });
  assert.ok(next);
  assert.equal(next.date, '2026-12-21');
  assert.equal(next.isToday, false);
  assert.equal(next.isTomorrow, false);
  assert.equal(next.displayText, 'Segunda-feira, 21 de dezembro de 2026, às 09h00, com Rafael');
});

test('findNextAvailableSlot advances past closed/full days and frees no_show slots', () => {
  // Friday 2026-12-18 at 19:30 BRT -> today is closed, Saturday 2026-12-19 09:00 is taken, 10:00 is no_show (freed)
  const next = findNextAvailableSlot({
    durationMinutes: 60,
    businessHours: schedule,
    professionals: [{ id: 7, name: 'Rafael Mendes', isActive: true, workHoursJson: schedule }],
    existingAppointments: [
      { id: 1, professionalId: 7, date: '2026-12-19', startMinutes: 540, endMinutes: 600, status: 'confirmed' },
      { id: 2, professionalId: 7, date: '2026-12-19', startMinutes: 600, endMinutes: 660, status: 'no_show' }, // freed!
    ],
    now: new Date('2026-12-18T19:30:00-03:00'),
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 60,
  });
  assert.ok(next);
  assert.equal(next.date, '2026-12-19');
  assert.equal(next.label, '10:00');
  assert.equal(next.isTomorrow, true);
  assert.equal(next.professionalId, 7);
  assert.match(next.displayText, /Amanhã, às 10h00, com Rafael/);
});

test('month and year rollovers preserve exact relative date labels without UTC shift', () => {
  // Month rollover: Nov 30 -> Dec 01
  assert.equal(addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(formatRelativeDateLabel('2026-12-01', '2026-11-30'), 'Amanhã');
  // February non-leap rollover: Feb 28 -> Mar 01
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
  // Year rollover: Dec 31 23:00 BRT (Jan 01 02:00 UTC) -> next day is Jan 01 = Amanhã
  const nyeLateBrt = new Date('2027-01-01T02:00:00Z');
  assert.equal(getTodayKeyInZone(DEFAULT_TIMEZONE, nyeLateBrt), '2026-12-31');
  const nextYear = findNextAvailableSlot({
    durationMinutes: 45,
    businessHours: schedule,
    professionals: [{ id: 1, name: 'Lucas Ferreira', isActive: true, workHoursJson: schedule }],
    existingAppointments: [],
    now: nyeLateBrt,
    timeZone: DEFAULT_TIMEZONE,
    stepMinutes: 15,
  });
  assert.ok(nextYear);
  assert.equal(nextYear.date, '2027-01-01');
  assert.equal(nextYear.isTomorrow, true);
  assert.equal(nextYear.displayText, 'Amanhã, às 09h00, com Lucas');
  assert.equal(
    formatRelativeDateLabel('2027-01-04', '2026-12-31'),
    'Segunda-feira, 04 de janeiro de 2027',
  );
});

test('slugify and password strength validation behave accurately', () => {
  assert.equal(slugify('Studio Navalha — São Paulo!'), 'studio-navalha-sao-paulo');
  assert.equal(evaluatePasswordStrength('abc').valid, false);
  assert.equal(evaluatePasswordStrength('password123').valid, false);
  assert.equal(evaluatePasswordStrength('IBarbear2026').valid, true);
});
