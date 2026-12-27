import type { WeeklySchedule } from '../../types/index.ts';

/**
 * Default weekly operating hours for newly created barbershops and professionals.
 * Pure runtime constant — zero database/SQL dependencies.
 */
export const DEFAULT_WEEKLY_SCHEDULE: WeeklySchedule = {
  '0': { enabled: false, open: '09:00', close: '14:00' },
  '1': { enabled: false, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '2': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '3': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '4': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '5': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '6': { enabled: true, open: '09:00', close: '18:00', breakStart: '13:00', breakEnd: '14:00' },
};
