import { useCallback, useEffect, useState } from 'react';
import { Plus, Target, Trash2 } from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import { currentMonthRange, type GoalProgressResult } from '../../../utils/erpFinance.ts';
import { DEFAULT_TIMEZONE, formatCurrencyBRL, getProfessionalDisplayName, getTodayKeyInZone } from '../../../utils/scheduling.ts';
import type { FinancialGoal, Professional } from '../../../types/index.ts';

interface GoalWithProgress extends FinancialGoal {
  progress: GoalProgressResult;
}

const METRIC_LABELS: Record<FinancialGoal['metric'], string> = {
  revenue: 'Faturamento total',
  product_sales: 'Venda de produtos',
  new_clients: 'Novos clientes',
  avg_ticket: 'Ticket médio',
};

export function MetasTab({
  professionals,
  onToast,
}: {
  professionals: Professional[];
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);
  const defaultMonth = currentMonthRange(todayKey).periodKey;
  const [goals, setGoals] = useState<GoalWithProgress[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [scope, setScope] = useState<'shop' | 'professional'>('shop');
  const [profId, setProfId] = useState('');
  const [metric, setMetric] = useState<FinancialGoal['metric']>('revenue');
  const [periodType, setPeriodType] = useState<FinancialGoal['periodType']>('monthly');
  const [periodKey, setPeriodKey] = useState(defaultMonth);
  const [targetInput, setTargetInput] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ goals: GoalWithProgress[] }>('/api/finance/goals', { requireAuth: true });
      setGoals(res.goals || []);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar metas.');
    }
  }, [onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = Number(targetInput.replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(raw) || raw <= 0) {
      onToast('error', 'Informe uma meta válida.');
      return;
    }
    const targetValue = metric === 'new_clients' ? Math.round(raw) : Math.round(raw * 100);
    setBusy(true);
    try {
      await apiRequest('/api/finance/goals', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          scope,
          professionalId: scope === 'professional' && profId ? Number(profId) : null,
          metric,
          periodType,
          periodKey,
          targetValue,
        }),
      });
      setCreateOpen(false);
      setTargetInput('');
      await load();
      onToast('success', 'Meta criada com sucesso.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao criar meta.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/api/finance/goals/${id}`, { method: 'DELETE', requireAuth: true });
      await load();
      onToast('success', 'Meta removida.');
    } catch {
      onToast('error', 'Erro ao remover meta.');
    }
  };

  const formatMetric = (m: FinancialGoal['metric'], val: number) =>
    m === 'new_clients' ? `${val} clientes` : formatCurrencyBRL(val);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-lg font-bold">Metas financeiras e projeções</h2>
          <p className="text-xs text-[#646675]">Acompanhe ritmo, dias úteis restantes e projeção de fechamento.</p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold"
        >
          <Plus className="h-4 w-4" /> Nova meta
        </button>
      </div>

      {goals.length === 0 ? (
        <div className="korte-surface rounded-3xl p-12 text-center space-y-2">
          <Target className="h-8 w-8 mx-auto text-[#646675] opacity-60" />
          <p className="text-sm font-medium">Nenhuma meta cadastrada ainda.</p>
          <p className="text-xs text-[#646675]">Defina metas de faturamento, produtos, novos clientes ou ticket médio.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {goals.map((g) => {
            const p = g.progress;
            const prof = g.professionalId ? professionals.find((x) => x.id === g.professionalId) : null;
            return (
              <div key={g.id} className="korte-surface rounded-3xl p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[#6842FF]">
                      {g.scope === 'shop' ? 'Barbearia' : getProfessionalDisplayName(prof)} · {g.periodKey}
                    </p>
                    <h3 className="font-display text-base font-bold mt-0.5">{METRIC_LABELS[g.metric]}</h3>
                  </div>
                  <button type="button" onClick={() => void handleDelete(g.id)} className="p-1.5 text-[#C9363B] hover:bg-[#C9363B]/10 rounded-lg">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5 tabular-nums">
                    <span>Realizado: <strong>{formatMetric(g.metric, p.actualValue)}</strong></span>
                    <span>Meta: <strong>{formatMetric(g.metric, p.targetValue)}</strong></span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-black/8 dark:bg-white/10 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        p.percentComplete >= 100 ? 'bg-[#11845B]' : p.onTrack ? 'bg-[#6842FF]' : 'bg-[#F59E0B]'
                      }`}
                      style={{ width: `${Math.min(100, p.percentComplete)}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-semibold mt-1 tabular-nums">{p.percentComplete}% concluído</p>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs text-[#646675] pt-2 border-t border-black/8 dark:border-white/8">
                  <div>
                    Falta atingir:{' '}
                    <strong className="text-[#141416] dark:text-[#F3F4F8] tabular-nums">
                      {formatMetric(g.metric, p.remainingValue)}
                    </strong>
                  </div>
                  <div>
                    Dias úteis rest.:{' '}
                    <strong className="text-[#141416] dark:text-[#F3F4F8] tabular-nums">{p.businessDaysLeft}</strong>
                  </div>
                  <div>
                    Média/dia nec.:{' '}
                    <strong className="text-[#141416] dark:text-[#F3F4F8] tabular-nums">
                      {formatMetric(g.metric, p.requiredDailyAverage)}
                    </strong>
                  </div>
                  <div>
                    Projeção:{' '}
                    {p.insufficientHistory ? (
                      <span className="italic">Histórico insuficiente</span>
                    ) : (
                      <strong className="text-[#141416] dark:text-[#F3F4F8] tabular-nums">
                        {formatMetric(g.metric, p.projectedEndValue)}
                      </strong>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleCreate(e)} className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Nova meta</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Escopo</label>
                <select value={scope} onChange={(e) => setScope(e.target.value as 'shop' | 'professional')} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                  <option value="shop">Barbearia</option>
                  <option value="professional">Individual</option>
                </select>
              </div>
              {scope === 'professional' && (
                <div>
                  <label className="block text-xs font-semibold mb-1">Profissional</label>
                  <select value={profId} onChange={(e) => setProfId(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                    <option value="">Selecionar...</option>
                    {professionals.map((p) => (
                      <option key={p.id} value={String(p.id)}>{getProfessionalDisplayName(p)}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold mb-1">Métrica</label>
                <select value={metric} onChange={(e) => setMetric(e.target.value as FinancialGoal['metric'])} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                  {(Object.keys(METRIC_LABELS) as FinancialGoal['metric'][]).map((m) => (
                    <option key={m} value={m}>{METRIC_LABELS[m]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Periodicidade</label>
                <select value={periodType} onChange={(e) => setPeriodType(e.target.value as FinancialGoal['periodType'])} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                  <option value="monthly">Mensal</option>
                  <option value="weekly">Semanal</option>
                  <option value="annual">Anual</option>
                  <option value="daily">Diária</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Período (ex: 2026-12)</label>
                <input required value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">
                  {metric === 'new_clients' ? 'Quantidade alvo' : 'Valor alvo (R$)'}
                </label>
                <input required inputMode="decimal" value={targetInput} onChange={(e) => setTargetInput(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="px-4 py-2 text-xs font-semibold text-[#646675]">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold">Salvar meta</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
