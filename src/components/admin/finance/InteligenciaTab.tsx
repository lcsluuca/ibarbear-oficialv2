import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, BrainCircuit, CheckCircle2, Info, RefreshCw, ShieldQuestion } from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import type { ConfidenceLevel, FinanceSection, VerifiableInsight } from '../../../types/index.ts';

interface InteligenciaTabProps {
  onNavigateSection: (section: FinanceSection) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

interface IntelligenceResponse {
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  historyDaysObserved: number;
  insights: VerifiableInsight[];
}

const CONFIDENCE_LABELS: Record<ConfidenceLevel, { label: string; cls: string }> = {
  high: { label: 'Confiança alta', cls: 'bg-[#11845B]/12 text-[#11845B] dark:text-[#34D399]' },
  medium: { label: 'Confiança média', cls: 'bg-[#F5A524]/15 text-[#B4720A] dark:text-[#FBBF24]' },
  insufficient: { label: 'Histórico insuficiente', cls: 'bg-black/8 dark:bg-white/10 text-[#646675] dark:text-[#9C9FB0]' },
};

export function InteligenciaTab({ onNavigateSection, onToast }: InteligenciaTabProps) {
  const [data, setData] = useState<IntelligenceResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<IntelligenceResponse>('/api/finance/intelligence', {
        requireAuth: true,
      });
      setData(res);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar inteligência verificável.');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <section className="korte-surface rounded-3xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="h-10 w-10 rounded-2xl bg-[#6842FF]/12 text-[#6842FF] dark:text-[#B5A0FF] flex items-center justify-center shrink-0">
            <BrainCircuit className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-display text-lg font-bold">Inteligência Verificável (iBarbear Studio 4.0.0-beta.9)</h2>
            <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
              Análise 100% determinística: todo insight exibe fórmula, período, quantidade de registros-fonte, IDs de evidência e nível de confiança. Nunca inventa projeções sem histórico mínimo.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#141416] dark:bg-[#6842FF] text-white text-xs font-semibold cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Recalcular
        </button>
      </section>

      {loading && !data ? (
        <div className="korte-surface rounded-3xl p-10 text-center text-sm text-[#646675]">
          Apurando indicadores auditáveis...
        </div>
      ) : data ? (
        <div className="space-y-4">
          <div className="text-xs text-[#646675] flex flex-wrap gap-4 px-1">
            <span>Período base: <strong>{data.periodStart}</strong> a <strong>{data.periodEnd}</strong></span>
            <span>Dias com vendas observados: <strong>{data.historyDaysObserved}</strong></span>
            <span>Atualizado em: <strong>{new Date(data.generatedAt).toLocaleString('pt-BR')}</strong></span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {data.insights.map((ins) => {
              const conf = CONFIDENCE_LABELS[ins.confidence];
              const ConfIcon = ins.confidence === 'high' ? CheckCircle2 : ins.confidence === 'insufficient' ? ShieldQuestion : Info;
              return (
                <article key={ins.id} className="korte-surface rounded-3xl p-6 flex flex-col gap-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-mono text-[#646675]">{ins.id}</p>
                      <h3 className="font-display text-base font-bold mt-0.5">{ins.title}</h3>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 ${conf.cls}`}>
                      <ConfIcon className="h-3.5 w-3.5" />
                      {conf.label}
                    </span>
                  </div>

                  <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-4 flex items-baseline justify-between gap-2">
                    <span className="text-xs text-[#646675]">{ins.metricLabel}</span>
                    <span className="font-display text-2xl font-extrabold tabular-nums">{ins.metricValue}</span>
                  </div>

                  <p className="text-xs text-[#141416] dark:text-[#E4E4E7] leading-relaxed">{ins.detail}</p>

                  <div className="rounded-2xl border border-black/8 dark:border-white/8 p-3 space-y-1.5 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                    <p><strong>Memória de cálculo:</strong> <span className="font-mono">{ins.formula}</span></p>
                    <p><strong>Período:</strong> {ins.period} · <strong>Registros-fonte:</strong> {ins.sourceRecordCount}</p>
                    <p><strong>Critério de confiança:</strong> {ins.confidenceReason}</p>
                    {ins.sourceIds.length > 0 && (
                      <p className="break-all"><strong>Evidências (IDs):</strong> {ins.sourceIds.join(', ')}</p>
                    )}
                  </div>

                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-black/8 dark:border-white/8">
                    <span className="text-xs text-[#646675]">{ins.recommendation}</span>
                    {ins.actionSection && (
                      <button
                        type="button"
                        onClick={() => onNavigateSection(ins.actionSection!)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#6842FF] hover:underline cursor-pointer shrink-0"
                      >
                        Abrir módulo <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
