import { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowRight, Check } from 'lucide-react';
import { calculateCostPerBooking } from '../../utils/intelligence.ts';
import { formatCurrencyBRL } from '../../utils/scheduling.ts';
import { EDITORIAL_EASE } from '../ui/MotionPrimitives.tsx';

const BENEFITS = [
  'Agenda em 4 visualizações com arrastar e soltar',
  'Página pública editorial + ingresso digital QR Code',
  'Profissionais, serviços e produtos ilimitados',
  'IBarbear Intelligence com alertas em tempo real',
  'Cálculo automático de comissões e taxa de cartão',
  'Relatórios completos em PDF e Excel',
];

export function PlansSimulatorSection({
  onSelectPlan,
}: {
  onSelectPlan: (plan: 'monthly' | 'annual') => void;
}) {
  const [billing, setBilling] = useState<'monthly' | 'annual'>('annual');
  const [professionals, setProfessionals] = useState(3);
  const [cutsPerDay, setCutsPerDay] = useState(10);
  const [workingDays, setWorkingDays] = useState(24);
  const [ticket, setTicket] = useState(70);

  const sim = useMemo(
    () =>
      calculateCostPerBooking({
        professionals,
        cutsPerDayPerProf: cutsPerDay,
        workingDaysPerMonth: workingDays,
        averageTicketBRL: ticket,
        billing,
      }),
    [professionals, cutsPerDay, workingDays, ticket, billing],
  );

  return (
    <section
      id="planos"
      className="py-24 sm:py-32 px-5 sm:px-8 bg-white dark:bg-[#141416] border-t border-[#141416]/8 dark:border-white/8"
    >
      <div className="max-w-6xl mx-auto space-y-20">
        {/* Single interactive subscription component */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          <div className="lg:col-span-5 space-y-5">
            <p className="text-xs font-semibold text-[#6842FF]">Assinatura única</p>
            <h2 className="font-display text-3xl sm:text-5xl font-extrabold tracking-[-0.03em] text-balance">
              Todos os recursos, sem taxa por barbeiro.
            </h2>
            <p className="text-base text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
              Alterne entre cobrança mensal e anual para ver a economia imediata. 14 dias grátis para testar antes da primeira cobrança.
            </p>

            {/* Billing toggle */}
            <div className="inline-flex items-center p-1 rounded-2xl bg-[#F0F0F2] dark:bg-[#1E1E24] mt-2">
              <button
                type="button"
                onClick={() => setBilling('monthly')}
                aria-pressed={billing === 'monthly'}
                className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                  billing === 'monthly'
                    ? 'bg-white dark:bg-[#141416] text-[#141416] dark:text-white shadow-xs'
                    : 'text-[#5F5F68] dark:text-[#A0A0AA]'
                }`}
              >
                Mensal
              </button>
              <button
                type="button"
                onClick={() => setBilling('annual')}
                aria-pressed={billing === 'annual'}
                className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap inline-flex items-center gap-2 ${
                  billing === 'annual'
                    ? 'bg-[#141416] text-white dark:bg-[#6842FF]'
                    : 'text-[#5F5F68] dark:text-[#A0A0AA]'
                }`}
              >
                Anual
                <span className="px-1.5 py-0.5 rounded-md bg-[#B8F36B] text-[#141416] text-[10px] font-bold">
                  -R$ 178
                </span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="rounded-[28px] bg-[#FAFAF8] dark:bg-[#1A1A20] border border-[#141416]/8 dark:border-white/10 p-7 sm:p-10 space-y-8">
              <AnimatePresence mode="wait">
                <motion.div
                  key={billing}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.25, ease: EDITORIAL_EASE }}
                  className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#141416]/10 dark:border-white/10"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#5F5F68] dark:text-[#A0A0AA]">
                      {billing === 'annual' ? 'Plano Profissional Anual' : 'Plano Profissional Mensal'}
                    </p>
                    <p className="mt-2 flex items-baseline gap-2">
                      <span className="font-display text-4xl sm:text-5xl font-extrabold tabular-nums">
                        {billing === 'annual' ? 'R$ 890,00' : 'R$ 89,00'}
                      </span>
                      <span className="text-sm text-[#5F5F68] dark:text-[#A0A0AA]">
                        {billing === 'annual' ? '/ ano' : '/ mês'}
                      </span>
                    </p>
                  </div>

                  <div className="sm:text-right text-xs tabular-nums space-y-1">
                    {billing === 'annual' ? (
                      <>
                        <p className="font-bold text-[#16A875] dark:text-[#B8F36B]">
                          Economia anual de R$ 178,00
                        </p>
                        <p className="text-[#5F5F68] dark:text-[#A0A0AA]">
                          Equivalente a R$ 74,17 por mês
                        </p>
                      </>
                    ) : (
                      <p className="text-[#5F5F68] dark:text-[#A0A0AA]">
                        Sem fidelidade · cancele quando quiser
                      </p>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>

              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-sm">
                {BENEFITS.map((b) => (
                  <li key={b} className="flex items-start gap-2.5 text-[#141416] dark:text-[#E5E5EA]">
                    <Check className="h-4 w-4 text-[#6842FF] mt-0.5 shrink-0" aria-hidden="true" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>

              <button
                type="button"
                onClick={() => onSelectPlan(billing)}
                className="w-full py-4 rounded-2xl bg-[#6842FF] hover:bg-[#5631F0] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                {billing === 'annual' ? 'Começar no plano anual' : 'Começar no plano mensal'}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Interactive Cost-per-Booking Simulator */}
        <div className="rounded-[28px] bg-[#F0F0F2] dark:bg-[#1A1A20] p-7 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-6">
            <div>
              <p className="text-xs font-semibold text-[#6842FF]">Simulador financeiro</p>
              <h3 className="mt-2 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-balance">
                Quanto custa o IBarbear por atendimento?
              </h3>
            </div>

            <div className="space-y-4">
              <div>
                <div className="flex justify-between text-xs font-semibold mb-1.5">
                  <label htmlFor="sim-profs">Profissionais na equipe</label>
                  <span className="font-mono tabular-nums">{professionals}</span>
                </div>
                <input
                  id="sim-profs"
                  type="range"
                  min={1}
                  max={15}
                  value={professionals}
                  onChange={(e) => setProfessionals(Number(e.target.value))}
                  className="w-full accent-[#6842FF]"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs font-semibold mb-1.5">
                  <label htmlFor="sim-cuts-day">Atendimentos por profissional/dia</label>
                  <span className="font-mono tabular-nums">{cutsPerDay}</span>
                </div>
                <input
                  id="sim-cuts-day"
                  type="range"
                  min={2}
                  max={22}
                  value={cutsPerDay}
                  onChange={(e) => setCutsPerDay(Number(e.target.value))}
                  className="w-full accent-[#6842FF]"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs font-semibold mb-1.5">
                  <label htmlFor="sim-days">Dias trabalhados por mês</label>
                  <span className="font-mono tabular-nums">{workingDays} dias</span>
                </div>
                <input
                  id="sim-days"
                  type="range"
                  min={10}
                  max={30}
                  value={workingDays}
                  onChange={(e) => setWorkingDays(Number(e.target.value))}
                  className="w-full accent-[#6842FF]"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs font-semibold mb-1.5">
                  <label htmlFor="sim-avg-ticket">Ticket médio</label>
                  <span className="font-mono tabular-nums">{formatCurrencyBRL(ticket * 100)}</span>
                </div>
                <input
                  id="sim-avg-ticket"
                  type="range"
                  min={25}
                  max={200}
                  step={5}
                  value={ticket}
                  onChange={(e) => setTicket(Number(e.target.value))}
                  className="w-full accent-[#6842FF]"
                />
              </div>
            </div>
          </div>

          <div className="lg:col-span-6 bg-white dark:bg-[#141416] rounded-3xl p-7 sm:p-8 space-y-6">
            <div>
              <p className="text-xs font-medium text-[#5F5F68] dark:text-[#A0A0AA]">
                Custo da plataforma por atendimento ({billing === 'annual' ? 'anual' : 'mensal'})
              </p>
              <p className="mt-1 font-display text-4xl sm:text-5xl font-extrabold text-[#6842FF] tabular-nums">
                {formatCurrencyBRL(Math.round(sim.costPerAppointmentBRL * 100))}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 pt-5 border-t border-[#141416]/8 dark:border-white/8 text-sm">
              <div>
                <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">Atendimentos/mês</p>
                <p className="mt-0.5 font-mono font-bold text-lg tabular-nums">
                  {sim.monthlyAppointments.toLocaleString('pt-BR')}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">Faturamento bruto</p>
                <p className="mt-0.5 font-mono font-bold text-lg tabular-nums">
                  {formatCurrencyBRL(Math.round(sim.monthlyGrossBRL * 100))}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">% do faturamento</p>
                <p className="mt-0.5 font-mono font-bold text-lg text-[#16A875] dark:text-[#B8F36B] tabular-nums">
                  {sim.revenueSharePercent.toFixed(2).replace('.', ',')}%
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
