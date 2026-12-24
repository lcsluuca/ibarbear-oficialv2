import { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  BarChart3,
  CalendarDays,
  Check,
  Globe,
  LayoutGrid,
  Package,
  Plus,
  RotateCcw,
  Users,
} from 'lucide-react';
import { Avatar, SafeImage } from '../ui/Avatar.tsx';
import { CountUpValue, EDITORIAL_EASE } from '../ui/MotionPrimitives.tsx';
import { DEMO_IMAGES } from '../../utils/media.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';

type DemoTab = 'overview' | 'agenda' | 'team' | 'finance' | 'products' | 'public';

interface DemoBooking {
  id: string;
  time: string;
  client: string;
  service: string;
  barber: string;
  priceCents: number;
  status: 'Concluído' | 'Confirmado' | 'Novo';
}

const INITIAL_BOOKINGS: DemoBooking[] = [
  { id: 'b1', time: '09:00', client: 'Gabriel M.', service: 'Corte Degradê', barber: 'Lucas', priceCents: 6500, status: 'Concluído' },
  { id: 'b2', time: '09:30', client: 'Henrique S.', service: 'Barboterapia', barber: 'Rafael', priceCents: 5500, status: 'Concluído' },
  { id: 'b3', time: '10:30', client: 'Bruno F.', service: 'Corte & Barba', barber: 'Lucas', priceCents: 11000, status: 'Confirmado' },
  { id: 'b4', time: '11:15', client: 'Thiago R.', service: 'Corte Tesoura', barber: 'Mateus', priceCents: 7500, status: 'Confirmado' },
];

const OPEN_SLOTS = [
  { time: '13:30', barber: 'Rafael', service: 'Corte Degradê', priceCents: 6500 },
  { time: '14:30', barber: 'Mateus', service: 'Corte & Barba', priceCents: 11000 },
  { time: '16:00', barber: 'Lucas', service: 'Barboterapia', priceCents: 5500 },
];

const TABS: { id: DemoTab; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'overview', label: 'Visão geral', icon: LayoutGrid },
  { id: 'agenda', label: 'Agenda', icon: CalendarDays },
  { id: 'team', label: 'Equipe', icon: Users },
  { id: 'finance', label: 'Financeiro', icon: BarChart3 },
  { id: 'products', label: 'Produtos', icon: Package },
  { id: 'public', label: 'Página do cliente', icon: Globe },
];

export function LandingProductStage({ onExploreRealDemo }: { onExploreRealDemo: () => void }) {
  const [tab, setTab] = useState<DemoTab>('overview');
  const [bookings, setBookings] = useState<DemoBooking[]>(INITIAL_BOOKINGS);
  const [usedSlots, setUsedSlots] = useState<string[]>([]);

  const stats = useMemo(() => {
    const revenue = bookings.reduce((s, b) => s + b.priceCents, 0);
    const completed = bookings.filter((b) => b.status === 'Concluído').length;
    const occupancy = Math.min(98, Math.round((bookings.length / 8) * 100));
    return { revenue, completed, occupancy, total: bookings.length };
  }, [bookings]);

  const handleSimulateSlot = (slot: (typeof OPEN_SLOTS)[number]) => {
    if (usedSlots.includes(slot.time)) return;
    setBookings((prev) => [
      ...prev,
      {
        id: `sim-${slot.time}`,
        time: slot.time,
        client: 'Visitante Demo',
        service: slot.service,
        barber: slot.barber,
        priceCents: slot.priceCents,
        status: 'Novo',
      },
    ]);
    setUsedSlots((prev) => [...prev, slot.time]);
  };

  const handleReset = () => {
    setBookings(INITIAL_BOOKINGS);
    setUsedSlots([]);
  };

  return (
    <div className="rounded-[28px] bg-white dark:bg-[#141416] border border-[#141416]/10 dark:border-white/10 shadow-[0_32px_90px_-32px_rgba(20,20,22,0.22)] overflow-hidden">
      {/* Sleek minimalist browser bar */}
      <div className="px-4 sm:px-6 h-12 bg-[#F0F0F2]/80 dark:bg-[#1B1B1F] border-b border-[#141416]/8 dark:border-white/8 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-[#141416]/15 dark:bg-white/18" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#141416]/15 dark:bg-white/18" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#141416]/15 dark:bg-white/18" />
        </div>
        <div className="hidden sm:flex items-center px-3.5 py-1 rounded-full bg-white/80 dark:bg-[#141416]/70 text-[11px] font-mono text-[#5F5F68] dark:text-[#A0A0AA]">
          app.ibarbear.app/painel · Demonstração interativa
        </div>
        <button
          type="button"
          onClick={handleReset}
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white transition-colors whitespace-nowrap"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Reiniciar
        </button>
      </div>

      {/* Interactive module navigation */}
      <div
        role="tablist"
        aria-label="Módulos da demonstração"
        className="px-4 sm:px-6 py-3 border-b border-[#141416]/8 dark:border-white/8 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
      >
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[#141416] text-white dark:bg-[#6842FF]'
                  : 'text-[#5F5F68] dark:text-[#A0A0AA] hover:bg-[#F0F0F2] dark:hover:bg-white/8'
              }`}
            >
              <t.icon className="h-3.5 w-3.5" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Live interactive viewport */}
      <div className="p-5 sm:p-8 min-h-[380px]">
        <AnimatePresence mode="wait">
          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.25, ease: EDITORIAL_EASE }}
          >
            {tab === 'overview' && (
              <div className="space-y-7">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-6 pb-6 border-b border-[#141416]/8 dark:border-white/8">
                  <div>
                    <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">Faturamento previsto</p>
                    <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold text-[#141416] dark:text-white">
                      <CountUpValue value={stats.revenue / 100} format={(v) => formatCurrencyBRL(Math.round(v * 100))} />
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">Ocupação do dia</p>
                    <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold text-[#6842FF]">
                      <CountUpValue value={stats.occupancy} format={(v) => `${Math.round(v)}%`} />
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">Atendimentos</p>
                    <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold">
                      <CountUpValue value={stats.total} />
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">Horários abertos</p>
                    <p className="mt-1 font-display text-2xl sm:text-3xl font-extrabold text-[#141416] dark:text-[#B8F36B]">
                      {OPEN_SLOTS.length - usedSlots.length}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                  <div className="lg:col-span-7 divide-y divide-[#141416]/8 dark:divide-white/8">
                    {bookings.map((b) => (
                      <div key={b.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                        <div className="flex items-center gap-3.5 min-w-0">
                          <span className="font-mono text-xs font-semibold text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums w-12 shrink-0">
                            {b.time}
                          </span>
                          <div className="min-w-0">
                            <p className="font-semibold truncate text-[#141416] dark:text-white">{b.client}</p>
                            <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA] truncate">
                              {b.service} · {b.barber}
                            </p>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-mono text-xs font-semibold tabular-nums">
                            {formatCurrencyBRL(b.priceCents)}
                          </p>
                          <p
                            className={`text-[11px] font-medium ${
                              b.status === 'Novo'
                                ? 'text-[#6842FF]'
                                : b.status === 'Concluído'
                                  ? 'text-[#16A875]'
                                  : 'text-[#5F5F68] dark:text-[#A0A0AA]'
                            }`}
                          >
                            {b.status}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="lg:col-span-5 space-y-3 bg-[#FAFAF8] dark:bg-[#1B1B1F] rounded-2xl p-5">
                    <p className="text-xs font-semibold text-[#141416] dark:text-white">
                      Simular novo agendamento
                    </p>
                    <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                      Clique em qualquer horário vago para testar a atualização dos indicadores.
                    </p>
                    <div className="space-y-2 pt-1">
                      {OPEN_SLOTS.map((slot) => {
                        const taken = usedSlots.includes(slot.time);
                        return (
                          <button
                            key={slot.time}
                            type="button"
                            disabled={taken}
                            onClick={() => handleSimulateSlot(slot)}
                            className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left text-xs transition-colors ${
                              taken
                                ? 'bg-[#B8F36B]/25 text-[#141416] dark:text-[#B8F36B]'
                                : 'bg-white dark:bg-[#141416] hover:bg-[#EAE5FF]/60 dark:hover:bg-[#6842FF]/20 border border-[#141416]/8 dark:border-white/10'
                            }`}
                          >
                            <span className="font-semibold tabular-nums">
                              {slot.time} · {slot.barber}
                            </span>
                            <span className="inline-flex items-center gap-1 font-semibold">
                              {taken ? (
                                <>
                                  <Check className="h-3.5 w-3.5" /> Reservado
                                </>
                              ) : (
                                <>
                                  <Plus className="h-3.5 w-3.5 text-[#6842FF]" />{' '}
                                  {formatCurrencyBRL(slot.priceCents)}
                                </>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'agenda' && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {['Lucas', 'Rafael', 'Mateus'].map((barber) => {
                  const list = bookings.filter((b) => b.barber === barber);
                  return (
                    <div key={barber} className="rounded-2xl bg-[#FAFAF8] dark:bg-[#1B1B1F] p-4 space-y-3">
                      <div className="flex items-center gap-2.5 pb-2 border-b border-[#141416]/8 dark:border-white/8">
                        <Avatar
                          src={
                            barber === 'Lucas'
                              ? DEMO_IMAGES.barberLucas
                              : barber === 'Rafael'
                                ? DEMO_IMAGES.barberRafael
                                : DEMO_IMAGES.barberMateus
                          }
                          name={barber}
                          size="xs"
                        />
                        <span className="text-sm font-bold">{barber}</span>
                        <span className="ml-auto text-[11px] font-mono text-[#5F5F68] dark:text-[#A0A0AA] tabular-nums">
                          {list.length} res.
                        </span>
                      </div>
                      <div className="space-y-2">
                        {list.map((item) => (
                          <div
                            key={item.id}
                            className={`p-3 rounded-xl text-xs ${
                              item.status === 'Novo'
                                ? 'bg-[#6842FF] text-white'
                                : 'bg-white dark:bg-[#141416] border border-[#141416]/8 dark:border-white/8'
                            }`}
                          >
                            <p className="font-mono text-[11px] opacity-80 tabular-nums">{item.time}</p>
                            <p className="font-semibold mt-0.5">{item.client}</p>
                            <p className="opacity-75">{item.service}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {tab === 'team' && (
              <div className="divide-y divide-[#141416]/8 dark:divide-white/8">
                {[
                  { name: 'Lucas Andrade', role: 'Degradê & Visagismo', img: DEMO_IMAGES.barberLucas, comm: '50%', revenue: 'R$ 7.420' },
                  { name: 'Rafael Costa', role: 'Barboterapia & Clássico', img: DEMO_IMAGES.barberRafael, comm: '45%', revenue: 'R$ 6.180' },
                  { name: 'Mateus Oliveira', role: 'Tesoura & Acabamentos', img: DEMO_IMAGES.barberMateus, comm: '50%', revenue: 'R$ 6.950' },
                ].map((m) => (
                  <div key={m.name} className="py-4 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <Avatar src={m.img} name={m.name} size="md" />
                      <div>
                        <p className="text-sm font-bold">{m.name}</p>
                        <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">{m.role}</p>
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="font-mono text-sm font-bold">{m.revenue}</p>
                      <p className="text-xs text-[#6842FF]">Comissão {m.comm}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {tab === 'finance' && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">
                      Receita concluída (exemplo demonstrativo)
                    </p>
                    <p className="font-display text-3xl sm:text-4xl font-extrabold tabular-nums">
                      R$ 24.860,00
                    </p>
                  </div>
                  <span className="text-xs font-semibold px-3 py-1 rounded-full bg-[#B8F36B] text-[#141416] tabular-nums">
                    +18% vs. mês anterior
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-3 items-end h-44 pt-4">
                  {[
                    { m: 'Jul', v: 58 },
                    { m: 'Ago', v: 66 },
                    { m: 'Set', v: 62 },
                    { m: 'Out', v: 78 },
                    { m: 'Nov', v: 84 },
                    { m: 'Dez', v: 100 },
                  ].map((bar, idx) => (
                    <div key={bar.m} className="flex flex-col items-center justify-end h-full gap-2">
                      <motion.div
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{ duration: 0.55, delay: idx * 0.05, ease: EDITORIAL_EASE }}
                        style={{ height: `${bar.v}%`, transformOrigin: 'bottom' }}
                        className={`w-full rounded-t-xl ${
                          idx === 5 ? 'bg-[#6842FF]' : 'bg-[#F0F0F2] dark:bg-[#23232A]'
                        }`}
                      />
                      <span className="text-xs font-mono text-[#5F5F68] dark:text-[#A0A0AA]">{bar.m}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === 'products' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
                <SafeImage
                  src={DEMO_IMAGES.hairTreatment}
                  alt="Coleção editorial de tratamentos"
                  className="w-full aspect-[4/3] object-cover rounded-2xl"
                />
                <div className="divide-y divide-[#141416]/8 dark:divide-white/8 text-sm">
                  <div className="py-3.5 flex justify-between gap-4">
                    <div>
                      <p className="font-bold">Pomada Matte 80g</p>
                      <p className="text-xs text-[#E09210]">2 un. · Reposição recomendada</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums">R$ 59,00</span>
                  </div>
                  <div className="py-3.5 flex justify-between gap-4">
                    <div>
                      <p className="font-bold">Óleo Botânico Barba</p>
                      <p className="text-xs text-[#16A875]">14 un. · Disponível na vitrine</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums">R$ 68,00</span>
                  </div>
                  <div className="py-3.5 flex justify-between gap-4">
                    <div>
                      <p className="font-bold">Shampoo Detox</p>
                      <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">8 un. · Estoque saudável</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums">R$ 54,00</span>
                  </div>
                </div>
              </div>
            )}

            {tab === 'public' && (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                <div className="md:col-span-7 overflow-hidden rounded-2xl">
                  <SafeImage
                    src={DEMO_IMAGES.studioCover}
                    alt="Página editorial Studio Navalha"
                    className="w-full aspect-[16/10] object-cover"
                  />
                </div>
                <div className="md:col-span-5 space-y-3">
                  <p className="text-xs font-mono text-[#6842FF]">ibarbear.app/b/studio-navalha</p>
                  <h3 className="font-display text-2xl font-extrabold">Studio Navalha</h3>
                  <p className="text-sm text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                    Catálogo fotográfico de serviços, portfólio dos profissionais, vitrine de produtos e reserva em segundos sem cadastro.
                  </p>
                  <button
                    type="button"
                    onClick={onExploreRealDemo}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold hover:opacity-90 transition-opacity"
                  >
                    Abrir página real de exemplo
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
