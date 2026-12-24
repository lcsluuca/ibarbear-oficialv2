import { DAY_KEYS, DAY_LABELS } from '../../utils/scheduling.ts';
import type { DayKey, WeeklySchedule } from '../../types/index.ts';

interface ScheduleEditorProps {
  value: WeeklySchedule;
  onChange: (next: WeeklySchedule) => void;
  compact?: boolean;
}

export function ScheduleEditor({ value, onChange, compact = false }: ScheduleEditorProps) {
  const updateDay = (key: DayKey, patch: Partial<WeeklySchedule[DayKey]>) => {
    onChange({
      ...value,
      [key]: { ...value[key], ...patch },
    });
  };

  return (
    <div className="divide-y divide-black/8 dark:divide-white/8">
      {DAY_KEYS.map((key) => {
        const day = value[key];
        return (
          <div
            key={key}
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              compact ? 'py-2.5' : 'py-3.5'
            }`}
          >
            <label className="inline-flex items-center gap-3 min-w-[140px] cursor-pointer">
              <input
                type="checkbox"
                checked={day.enabled}
                onChange={(e) => updateDay(key, { enabled: e.target.checked })}
                className="h-4 w-4 rounded accent-[#5B45F6]"
              />
              <span
                className={`text-sm font-medium ${
                  day.enabled
                    ? 'text-[#171821] dark:text-[#F3F4F8]'
                    : 'text-[#646675] dark:text-[#9C9FB0]'
                }`}
              >
                {compact ? DAY_LABELS[key].short : DAY_LABELS[key].full}
              </span>
            </label>

            {day.enabled ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#646675] dark:text-[#9C9FB0]">
                <input
                  type="time"
                  aria-label={`Abertura ${DAY_LABELS[key].full}`}
                  value={day.open}
                  onChange={(e) => updateDay(key, { open: e.target.value })}
                  className="korte-input rounded-lg px-2 py-1.5 text-xs tabular-nums"
                />
                <span>às</span>
                <input
                  type="time"
                  aria-label={`Fechamento ${DAY_LABELS[key].full}`}
                  value={day.close}
                  onChange={(e) => updateDay(key, { close: e.target.value })}
                  className="korte-input rounded-lg px-2 py-1.5 text-xs tabular-nums"
                />
                <span className="hidden md:inline mx-1 text-black/20 dark:text-white/20">|</span>
                <span className="text-[11px]">Intervalo:</span>
                <input
                  type="time"
                  aria-label={`Início intervalo ${DAY_LABELS[key].full}`}
                  value={day.breakStart || ''}
                  onChange={(e) => updateDay(key, { breakStart: e.target.value || undefined })}
                  className="korte-input rounded-lg px-2 py-1.5 text-xs tabular-nums"
                />
                <span>–</span>
                <input
                  type="time"
                  aria-label={`Fim intervalo ${DAY_LABELS[key].full}`}
                  value={day.breakEnd || ''}
                  onChange={(e) => updateDay(key, { breakEnd: e.target.value || undefined })}
                  className="korte-input rounded-lg px-2 py-1.5 text-xs tabular-nums"
                />
              </div>
            ) : (
              <span className="text-xs text-[#646675] dark:text-[#9C9FB0]">Fechado</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
