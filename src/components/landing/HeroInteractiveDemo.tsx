import { useMemo, useState } from 'react';
import { Check, Monitor, RotateCcw, Smartphone } from 'lucide-react';
import { Avatar } from '../ui/Avatar.tsx';
import { DEMO_IMAGES } from '../../utils/media.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';

interface DemoSlot {
  id: string;
  time: string;
  end: string;
  barberId: 'lucas' | 'rafael' | 'mateus';
  client?: string;
  service?: string;
  priceCents?: number;
  status: 'completed' | 'confirmed' | 'free';
}

const BARBERS = [
  { id: 'all' as const, name: 'Todos', role: 'Equipe completa', photo: null },
  { id: 'lucas' as const, name: 'Lucas', role: 'Degradê', photo: DEMO_IMAGES.barberLucas },
  { id: 'rafael' as const, name: 'Rafael', role: 'Tesoura', photo: DEMO_IMAGES.barberRafael },
  { id: 'mateus' as const, name: 'Mateus', role: 'Barba', photo: DEMO_IMAGES.barberMateus },
];

const INITIAL_SLOTS: DemoSlot[] = [
  { id: 's1', time: '09:00', end: '09:40', barberId: 'lucas', client: 'Gabriel M.', service: 'Corte Degradê', priceCents: 6500, status: 'completed' },
  { id: 's2', time: '09:30', end: '10:00', barberId: 'rafael', client: 'Henrique S.', service: 'Barboterapia', priceCents: 5500, status: 'completed' },
  { id: 's3', time: '10:00', end: '11:00', barberId: 'lucas', client: 'Bruno F.', service: 'Corte & Barba', priceCents: 11000, status: 'confirmed' },
  { id: 's4', time: '10:30', end: '11:10', barberId: 'mateus', status: 'free' },
  { id: 's5', time: '11:15', end: '11:55', barberId: 'rafael', status: 'free' },
  { id: 's6', time: '14:00', end: '14:40', barberId: 'lucas', status: 'free' },
  { id: 's7', time: '14:30', end: '15:30', barberId: 'mateus', client: 'Rodrigo N.', service: 'Corte & Barba', priceCents: 11000, status: 'confirmed' },
  { id: 's8', time: '15:15', end: '15:55', barberId: 'rafael', status: 'free' },
];

export function HeroInteractiveDemo() {
  const [slots, setSlots] = useState<DemoSlot[]>(INITIAL_SLOTS);
  const [barberFilter, setBarberFilter] = useState<'all' | 'lucas' | 'rafael' | 'mateus'>('all');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [lastBookedId, setLastBookedId] = useState<string | null>(null);
  const [simCount, setSimCount] = useState(0);

  const visibleSlots = useMemo(
    () => (barberFilter === 'all' ? slots : slots.filter((s) => s.barberId === barberFilter)),
    [slots, barberFilter],
  );

  const metrics = useMemo(() => {
    const booked = slots.filter((s) => s.status !== 'free');
    const revenue = booked.reduce((acc, s) => acc + (s.priceCents || 0), 0);
    const occupancy = Math.round((booked.length / slots.length) * 100);
    const free = slots.length - booked.length;
    return { count: booked.length, revenue, occupancy, free };
  }, [slots]);

  const simulateBooking = (slotId: string) => {
    const names = ['Você (simulação)', 'Pedro H.', 'Caio M.', 'Daniel R.'];
    const client = names[simCount % names.length];
    setSlots((prev) =>
      prev.map((s) =>
        s.id === slotId && s.status === 'free'
          ? {
              ...s,
              client,
              service: 'Corte Degradê',
              priceCents: 6500,
              status: 'confirmed',
            }
          : s,
      ),
    );
    setLastBookedId(slotId);
    setSimCount((c) => c + 1);
  };

  const resetDemo = () => {
    setSlots(INITIAL_SLOTS);
    setBarberFilter('all');
    setLastBookedId(null);
    setSimCount(0);
  };

  const getBarber = (id: 'lucas' | 'rafael' | 'mateus') =>
    BARBERS.find((b) => b.id === id) || BARBERS[1];

  return (
    <div className="flex flex-col items-center w-full">
      {/* Toolbar above preview */}
      <div className="w-full flex items-center justify-between gap-3 mb-3 px-1">
        <span className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
          Studio Navalha · Dados demonstrativos
        </span>
        <div className="flex items-center gap-1.5">
          {simCount > 0 && (
            <button
              type="button"
              onClick={resetDemo}
              aria-label="Reiniciar simulação"
              className="h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#646675] hover:text-[#171821] dark:text-[#9C9FB0] dark:hover:text-white rounded-lg transition-colors whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reiniciar
            </button>
          )}
          <div
            className="inline-flex items-center p-0.5 rounded-xl bg-[#ECEEF2] dark:bg-[#1B1E2A]"
            role="group"
            aria-label="Modo de visualização"
          >
            <button
              type="button"
              onClick={() => setViewport('desktop')}
              aria-pressed={viewport === 'desktop'}
              aria-label="Visualização desktop"
              className={`h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                viewport === 'desktop'
                  ? 'bg-white dark:bg-[#14161F] text-[#171821] dark:text-white shadow-xs'
                  : 'text-[#646675] dark:text-[#9C9FB0]'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
              Desktop
            </button>
            <button
              type="button"
              onClick={() => setViewport('mobile')}
              aria-pressed={viewport === 'mobile'}
              aria-label="Visualização mobile"
              className={`h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                viewport === 'mobile'
                  ? 'bg-white dark:bg-[#14161F] text-[#171821] dark:text-white shadow-xs'
                  : 'text-[#646675] dark:text-[#9C9FB0]'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
              Mobile
            </button>
          </div>
        </div>
      </div>

      {/* Interactive App Frame */}
      <div
        className={`w-full transition-all duration-300 ease-out bg-white dark:bg-[#14161F] border border-black/8 dark:border-white/10 shadow-[0_24px_60px_-24px_rgba(23,24,33,0.18)] dark:shadow-[0_24px_60px_-24px_rgba(0,0,0,0.65)] overflow-hidden ${
          viewport === 'mobile' ? 'max-w-[348px] rounded-[2rem]' : 'rounded-3xl'
        }`}
      >
        {/* Top metrics strip (unboxed typographic grid) */}
        <div
          className={`grid border-b border-black/8 dark:border-white/8 bg-[#FAFBFD] dark:bg-[#11131B] ${
            viewport === 'mobile' ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'
          }`}
        >
          <div className="px-4 py-3.5 border-r border-black/6 dark:border-white/6 min-w-0">
            <p className="text-[11px] font-medium text-[#646675] dark:text-[#9C9FB0]">Previsto hoje</p>
            <p className="mt-0.5 font-display text-base font-bold text-[#171821] dark:text-white tabular-nums truncate">
              {formatCurrencyBRL(metrics.revenue)}
            </p>
          </div>
          <div
            className={`px-4 py-3.5 min-w-0 ${
              viewport === 'mobile' ? '' : 'sm:border-r border-black/6 dark:border-white/6'
            }`}
          >
            <p className="text-[11px] font-medium text-[#646675] dark:text-[#9C9FB0]">Ocupação</p>
            <p className="mt-0.5 font-display text-base font-bold text-[#5B45F6] dark:text-[#A99BFF] tabular-nums">
              {metrics.occupancy}%
            </p>
          </div>
          <div
            className={`px-4 py-3.5 border-r border-t border-black/6 dark:border-white/6 min-w-0 ${
              viewport === 'mobile' ? '' : 'sm:border-t-0'
            }`}
          >
            <p className="text-[11px] font-medium text-[#646675] dark:text-[#9C9FB0]">Reservas</p>
            <p className="mt-0.5 font-display text-base font-bold text-[#171821] dark:text-white tabular-nums">
              {metrics.count}
            </p>
          </div>
          <div
            className={`px-4 py-3.5 border-t border-black/6 dark:border-white/6 min-w-0 ${
              viewport === 'mobile' ? '' : 'sm:border-t-0'
            }`}
          >
            <p className="text-[11px] font-medium text-[#646675] dark:text-[#9C9FB0]">Horários livres</p>
            <p className="mt-0.5 font-display text-base font-bold text-[#16A875] tabular-nums">
              {metrics.free}
            </p>
          </div>
        </div>

        {/* Barber segmented filter */}
        <div className="px-4 py-3 flex items-center gap-1.5 overflow-x-auto no-scrollbar border-b border-black/8 dark:border-white/8">
          {BARBERS.map((b) => {
            const active = barberFilter === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setBarberFilter(b.id)}
                aria-pressed={active}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#171821] text-white dark:bg-[#5B45F6] dark:text-white'
                    : 'text-[#646675] hover:bg-[#F5F6F8] dark:text-[#9C9FB0] dark:hover:bg-[#1B1E2A]'
                }`}
              >
                {b.photo && <Avatar src={b.photo} name={b.name} size="xs" className="h-5 w-5" />}
                {b.name}
              </button>
            );
          })}
        </div>

        {/* Interactive timeline list */}
        <div className="relative">
        <div className="divide-y divide-black/6 dark:divide-white/6 max-h-[322px] overflow-y-auto pb-4">
          {visibleSlots.map((slot) => {
            const barber = getBarber(slot.barberId);
            const justBooked = lastBookedId === slot.id;
            if (slot.status === 'free') {
              return (
                <div
                  key={slot.id}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#F5F6F8]/80 dark:hover:bg-[#1B1E2A]/60 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs font-medium text-[#171821] dark:text-[#F3F4F8] w-11 shrink-0 tabular-nums">
                      {slot.time}
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#171821] dark:text-[#F3F4F8] truncate">
                        Horário disponível
                      </p>
                      <p className="text-xs text-[#646675] dark:text-[#9C9FB0] truncate">
                        {barber.name} · 40 min
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => simulateBooking(slot.id)}
                    aria-label={`Simular reserva às ${slot.time} com ${barber.name}`}
                    className="px-3 py-1.5 rounded-xl bg-[#5B45F6]/10 text-[#5B45F6] dark:bg-[#5B45F6]/20 dark:text-[#A99BFF] hover:bg-[#5B45F6] hover:text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    Reservar
                  </button>
                </div>
              );
            }

            return (
              <div
                key={slot.id}
                className={`px-4 py-3 flex items-center justify-between gap-3 transition-colors ${
                  justBooked ? 'bg-[#5B45F6]/6 dark:bg-[#5B45F6]/14' : ''
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-xs text-[#646675] dark:text-[#9C9FB0] w-11 shrink-0 tabular-nums">
                    {slot.time}
                  </span>
                  <Avatar src={barber.photo} name={barber.name} size="xs" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#171821] dark:text-[#F3F4F8] truncate">
                      {slot.client}
                    </p>
                    <p className="text-xs text-[#646675] dark:text-[#9C9FB0] truncate">
                      {slot.service} · {barber.name}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-xs font-semibold text-[#171821] dark:text-[#F3F4F8] tabular-nums">
                    {formatCurrencyBRL(slot.priceCents || 0)}
                  </p>
                  <p
                    className={`text-[11px] font-medium inline-flex items-center gap-1 ${
                      slot.status === 'completed'
                        ? 'text-[#11845B] dark:text-[#34D399]'
                        : 'text-[#5B45F6] dark:text-[#A99BFF]'
                    }`}
                  >
                    {justBooked && <Check className="h-3 w-3" aria-hidden="true" />}
                    {slot.status === 'completed' ? 'Concluído' : 'Confirmado'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-white dark:from-[#14161F] to-transparent"
        />
        </div>

        {/* Footer tip inside frame */}
        <div className="px-4 py-2.5 bg-[#FAFBFD] dark:bg-[#11131B] border-t border-black/8 dark:border-white/8 text-[11px] text-[#646675] dark:text-[#9C9FB0] flex items-center justify-between gap-2">
          <span>
            {lastBookedId
              ? 'Reserva simulada. Os indicadores foram atualizados na hora.'
              : 'Clique em Reservar em qualquer horário livre para testar.'}
          </span>
          <span className="font-mono shrink-0 tabular-nums">{simCount} sim.</span>
        </div>
      </div>
    </div>
  );
}
