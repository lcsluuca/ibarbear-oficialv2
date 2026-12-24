import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowRight, CheckCircle2, Package, Sparkles } from 'lucide-react';
import { EDITORIAL_EASE } from '../ui/MotionPrimitives.tsx';

interface DayMoment {
  time: string;
  title: string;
  description: string;
  highlightLabel: string;
  metrics: { label: string; value: string; tone?: 'lime' | 'violet' | 'warn' }[];
}

const MOMENTS: DayMoment[] = [
  {
    time: '08h00',
    title: 'Antes de abrir',
    description: 'Você abre o painel e encontra o resumo automático do dia pronto para orientar toda a equipe.',
    highlightLabel: 'Resumo matinal automático',
    metrics: [
      { label: 'Agendamentos previstos', value: '12' },
      { label: 'Horários vagos', value: '4', tone: 'lime' },
      { label: 'Aguardando confirmação', value: '2', tone: 'warn' },
      { label: 'Faturamento previsto', value: 'R$ 940', tone: 'violet' },
    ],
  },
  {
    time: '10h30',
    title: 'Durante os atendimentos',
    description: 'Enquanto você corta, um cliente reserva pelo celular sem mandar mensagem. A agenda atualiza sozinha.',
    highlightLabel: 'Nova reserva recebida online',
    metrics: [
      { label: 'Cliente', value: 'Henrique S.' },
      { label: 'Serviço', value: 'Corte Degradê' },
      { label: 'Horário travado', value: '15h30', tone: 'violet' },
      { label: 'Conflito verificado', value: 'Livre', tone: 'lime' },
    ],
  },
  {
    time: '14h00',
    title: 'Organização inteligente',
    description: 'Um cliente cancela e o IBarbear destaca imediatamente a janela aberta e os serviços compatíveis.',
    highlightLabel: 'Janela recuperável detectada',
    metrics: [
      { label: 'Profissional', value: 'Rafael' },
      { label: 'Duração livre', value: '60 min', tone: 'lime' },
      { label: 'Serviços compatíveis', value: '4 opções' },
      { label: 'Potencial recuperável', value: '+ R$ 110', tone: 'violet' },
    ],
  },
  {
    time: '17h30',
    title: 'Controle de estoque',
    description: 'O sistema sinaliza produtos abaixo do estoque mínimo antes que você perca vendas na bancada.',
    highlightLabel: 'Alerta de reposição',
    metrics: [
      { label: 'Produto', value: 'Pomada Matte' },
      { label: 'Quantidade atual', value: '2 un.', tone: 'warn' },
      { label: 'Previsão de término', value: '3 dias' },
      { label: 'Vitrine pública', value: 'Ativa', tone: 'lime' },
    ],
  },
  {
    time: '20h00',
    title: 'Encerramento do dia',
    description: 'Feche o expediente com números consolidados, atendimentos concluídos e comissões exatas sem planilhas.',
    highlightLabel: 'Fechamento consolidado',
    metrics: [
      { label: 'Atendimentos concluídos', value: '14' },
      { label: 'Receita bruta', value: 'R$ 1.180', tone: 'lime' },
      { label: 'Comissões calculadas', value: 'R$ 565', tone: 'violet' },
      { label: 'Parcela da casa', value: 'R$ 615' },
    ],
  },
];

export function DayTimelineSection() {
  const [activeIdx, setActiveIdx] = useState(0);
  const current = MOMENTS[activeIdx];

  return (
    <section className="py-24 sm:py-32 px-5 sm:px-8 border-t border-[#141416]/8 dark:border-white/8">
      <div className="max-w-6xl mx-auto space-y-12">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold text-[#6842FF]">Um dia com o IBarbear</p>
          <h2 className="mt-3 font-display text-3xl sm:text-5xl font-extrabold tracking-[-0.03em] text-balance">
            Do primeiro café ao último corte.
          </h2>
        </div>

        {/* Interactive horizontal timeline selector */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2 border-b border-[#141416]/10 dark:border-white/10">
          {MOMENTS.map((m, idx) => {
            const active = idx === activeIdx;
            return (
              <button
                key={m.time}
                type="button"
                onClick={() => setActiveIdx(idx)}
                aria-pressed={active}
                className={`relative px-4 py-3 text-left shrink-0 transition-colors rounded-t-xl ${
                  active
                    ? 'text-[#141416] dark:text-white'
                    : 'text-[#777780] hover:text-[#141416] dark:hover:text-white'
                }`}
              >
                <span className="font-mono text-sm font-bold tabular-nums block">{m.time}</span>
                <span className="text-xs font-medium whitespace-nowrap">{m.title}</span>
                {active && (
                  <motion.div
                    layoutId="dayTimelineUnderline"
                    transition={{ duration: 0.3, ease: EDITORIAL_EASE }}
                    className="absolute inset-x-0 -bottom-[1px] h-[2px] bg-[#6842FF]"
                  />
                )}
              </button>
            );
          })}
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={current.time}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.35, ease: EDITORIAL_EASE }}
            className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center"
          >
            <div className="lg:col-span-5 space-y-5">
              <span className="font-mono text-5xl sm:text-6xl font-bold tracking-tight text-[#6842FF] tabular-nums block">
                {current.time}
              </span>
              <h3 className="font-display text-2xl sm:text-3xl font-bold">{current.title}</h3>
              <p className="text-base text-[#5F5F68] dark:text-[#A0A0AA] leading-relaxed">
                {current.description}
              </p>
              <button
                type="button"
                onClick={() => setActiveIdx((i) => (i + 1) % MOMENTS.length)}
                className="inline-flex items-center gap-2 text-sm font-semibold text-[#141416] dark:text-white hover:text-[#6842FF] transition-colors"
              >
                Próximo momento
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="lg:col-span-7">
              <div className="rounded-[28px] bg-white dark:bg-[#141416] border border-[#141416]/10 dark:border-white/10 p-6 sm:p-8 space-y-6">
                <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#141416]/8 dark:border-white/8">
                  <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#141416] dark:text-white">
                    {activeIdx === 3 ? (
                      <Package className="h-4 w-4 text-[#E09210]" aria-hidden="true" />
                    ) : activeIdx === 4 ? (
                      <CheckCircle2 className="h-4 w-4 text-[#16A875]" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-4 w-4 text-[#6842FF]" aria-hidden="true" />
                    )}
                    {current.highlightLabel}
                  </span>
                  <span className="text-[11px] font-mono text-[#777780]">Exemplo ilustrativo</span>
                </div>

                <div className="grid grid-cols-2 gap-6">
                  {current.metrics.map((metric) => (
                    <div key={metric.label} className="space-y-1">
                      <p className="text-xs text-[#5F5F68] dark:text-[#A0A0AA]">{metric.label}</p>
                      <p
                        className={`font-display text-2xl sm:text-3xl font-extrabold tabular-nums ${
                          metric.tone === 'lime'
                            ? 'text-[#16A875] dark:text-[#B8F36B]'
                            : metric.tone === 'violet'
                              ? 'text-[#6842FF]'
                              : metric.tone === 'warn'
                                ? 'text-[#C87D08] dark:text-[#FBBF24]'
                                : 'text-[#141416] dark:text-white'
                        }`}
                      >
                        {metric.value}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  );
}
