import { useCallback, useEffect, useState } from 'react';
import { FileText, Plus, Trash2, Wallet } from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import { currentMonthRange } from '../../../utils/erpFinance.ts';
import { DEFAULT_TIMEZONE, formatCurrencyBRL, getProfessionalDisplayName, getTodayKeyInZone } from '../../../utils/scheduling.ts';
import type { CommissionPayout, CommissionRule, ProductItem, Professional, ServiceItem } from '../../../types/index.ts';

interface ComissoesTabProps {
  professionals: Professional[];
  services: ServiceItem[];
  products: ProductItem[];
  barbershopName: string;
  onRefreshParent: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

interface SummaryRow {
  professionalId: number;
  professionalName: string;
  photoUrl: string | null;
  servicesCount: number;
  productsCount: number;
  grossCents: number;
  commissionCents: number;
  paidCommissionCents: number;
  unpaidCommissionCents: number;
  unpaidItemKeys: string[];
  lineItems: { key: string; date: string; description: string; type: 'service' | 'product'; totalCents: number; commissionCents: number; paid: boolean }[];
}

export function ComissoesTab({
  professionals,
  services,
  products,
  barbershopName,
  onRefreshParent,
  onToast,
}: ComissoesTabProps) {
  const month = currentMonthRange(getTodayKeyInZone(DEFAULT_TIMEZONE));
  const [startDate, setStartDate] = useState(month.start);
  const [endDate, setEndDate] = useState(month.end);
  const [summaries, setSummaries] = useState<SummaryRow[]>([]);
  const [payouts, setPayouts] = useState<CommissionPayout[]>([]);
  const [rules, setRules] = useState<CommissionRule[]>([]);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // New rule state
  const [rProfId, setRProfId] = useState('');
  const [rItemType, setRItemType] = useState<'service' | 'product'>('service');
  const [rServiceId, setRServiceId] = useState('');
  const [rProductId, setRProductId] = useState('');
  const [rType, setRType] = useState<'percent' | 'fixed'>('percent');
  const [rPercent, setRPercent] = useState('50');
  const [rFixed, setRFixed] = useState('');
  const [rPriority, setRPriority] = useState('50');

  const load = useCallback(async () => {
    try {
      const [sumRes, ruleRes] = await Promise.all([
        apiRequest<{ summaries: SummaryRow[]; payouts: CommissionPayout[] }>(
          `/api/finance/commissions/summary?startDate=${startDate}&endDate=${endDate}`,
          { requireAuth: true },
        ),
        apiRequest<{ rules: CommissionRule[] }>('/api/finance/commission-rules', { requireAuth: true }),
      ]);
      setSummaries(sumRes.summaries || []);
      setPayouts(sumRes.payouts || []);
      setRules(ruleRes.rules || []);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar comissões.');
    }
  }, [startDate, endDate, onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const fixedCents = Math.round(Number(rFixed.replace(',', '.') || '0') * 100);
      await apiRequest('/api/finance/commission-rules', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          professionalId: rProfId ? Number(rProfId) : null,
          itemType: rItemType,
          serviceId: rItemType === 'service' && rServiceId ? Number(rServiceId) : null,
          productId: rItemType === 'product' && rProductId ? Number(rProductId) : null,
          ruleType: rType,
          percentRate: Number(rPercent) || 0,
          fixedCents: rType === 'fixed' ? fixedCents : 0,
          priority: Number(rPriority) || 50,
        }),
      });
      setRuleOpen(false);
      await load();
      onToast('success', 'Regra de comissão salva.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao criar regra.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRule = async (id: number) => {
    try {
      await apiRequest(`/api/finance/commission-rules/${id}`, { method: 'DELETE', requireAuth: true });
      await load();
      onToast('success', 'Regra removida.');
    } catch {
      onToast('error', 'Erro ao remover regra.');
    }
  };

  const handlePayout = async (row: SummaryRow) => {
    if (row.unpaidItemKeys.length === 0) return;
    setBusy(true);
    try {
      await apiRequest('/api/finance/commissions/payouts', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          professionalId: row.professionalId,
          periodStart: startDate,
          periodEnd: endDate,
          advanceCents: 0,
          paymentMethod: 'pix',
          itemKeys: row.unpaidItemKeys,
          commissionCents: row.unpaidCommissionCents,
          grossCents: row.grossCents,
          servicesCount: row.servicesCount,
          productsCount: row.productsCount,
        }),
      });
      await Promise.all([load(), onRefreshParent()]);
      onToast('success', `Repasse de ${row.professionalName} fechado e lançado no financeiro.`);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao fechar repasse.');
    } finally {
      setBusy(false);
    }
  };

  const handlePdfStatement = async (row: SummaryRow) => {
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    const doc = new jsPDF();
    doc.setFontSize(15);
    doc.text(`${barbershopName} — Extrato de Comissões`, 14, 18);
    doc.setFontSize(10);
    doc.text(`Profissional: ${row.professionalName} · Período: ${startDate} a ${endDate}`, 14, 25);
    doc.text(`Total pendente: ${formatCurrencyBRL(row.unpaidCommissionCents)} · Pago: ${formatCurrencyBRL(row.paidCommissionCents)}`, 14, 31);
    autoTable(doc, {
      startY: 38,
      head: [['Data', 'Item', 'Tipo', 'Venda', 'Comissão', 'Status']],
      body: row.lineItems.map((it) => [
        it.date,
        it.description,
        it.type === 'product' ? 'Produto' : 'Serviço',
        formatCurrencyBRL(it.totalCents),
        formatCurrencyBRL(it.commissionCents),
        it.paid ? 'Pago' : 'Pendente',
      ]),
      styles: { fontSize: 8.5 },
      headStyles: { fillColor: [20, 20, 22] },
    });
    doc.save(`comissoes-${row.professionalName.toLowerCase().replace(/\s+/g, '-')}-${startDate}.pdf`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#646675] mb-1">Início</label>
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="korte-input rounded-xl px-3 py-2 text-xs" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#646675] mb-1">Fim</label>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="korte-input rounded-xl px-3 py-2 text-xs" />
          </div>
        </div>
        <button
          type="button"
          onClick={() => setRuleOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6]"
        >
          <Plus className="h-4 w-4" /> Nova regra de comissão
        </button>
      </div>

      {/* Summary table */}
      <section className="korte-surface rounded-3xl overflow-hidden">
        <div className="px-6 py-4 border-b border-black/8 dark:border-white/8">
          <h3 className="font-display text-sm font-bold">Resumo por profissional (serviços + produtos)</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[740px] text-sm">
            <thead>
              <tr className="border-b border-black/8 dark:border-white/8 text-[11px] font-semibold uppercase tracking-wider text-[#646675]">
                <th className="px-6 py-3">Profissional</th>
                <th className="px-4 py-3 text-right">Itens</th>
                <th className="px-4 py-3 text-right">Produção bruta</th>
                <th className="px-4 py-3 text-right">Já pago</th>
                <th className="px-4 py-3 text-right">Pendente</th>
                <th className="px-6 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/8 dark:divide-white/8">
              {summaries.map((s) => (
                <tr key={s.professionalId}>
                  <td className="px-6 py-3 font-semibold">{s.professionalName}</td>
                  <td className="px-4 py-3 text-right text-xs text-[#646675] tabular-nums">
                    {s.servicesCount} serv. / {s.productsCount} prod.
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCurrencyBRL(s.grossCents)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-[#11845B]">{formatCurrencyBRL(s.paidCommissionCents)}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-bold text-[#6842FF]">{formatCurrencyBRL(s.unpaidCommissionCents)}</td>
                  <td className="px-6 py-3 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => void handlePdfStatement(s)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/12 dark:border-white/15 text-xs font-semibold"
                    >
                      <FileText className="h-3 w-3" /> PDF
                    </button>
                    {s.unpaidCommissionCents > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePayout(s)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#11845B] text-white text-xs font-semibold disabled:opacity-50"
                      >
                        <Wallet className="h-3 w-3" /> Fechar repasse
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Active Rules */}
      <section className="korte-surface rounded-3xl p-6 space-y-3">
        <h3 className="font-display text-sm font-bold">Regras personalizadas (prioridade menor executa primeiro)</h3>
        {rules.length === 0 ? (
          <p className="text-xs text-[#646675]">
            Nenhuma regra personalizada cadastrada. O sistema usa o percentual padrão do profissional (serviços) e da loja (produtos).
          </p>
        ) : (
          <div className="divide-y divide-black/8 dark:divide-white/8">
            {rules.map((r) => (
              <div key={r.id} className="py-2.5 flex items-center justify-between text-xs">
                <span>
                  <strong className="text-[#6842FF]">P{r.priority}</strong> · {r.itemType === 'product' ? 'Produto' : 'Serviço'} ·{' '}
                  {r.professionalId ? getProfessionalDisplayName(professionals.find((p) => p.id === r.professionalId)) : 'Todos os profissionais'} ·{' '}
                  {r.ruleType === 'fixed' ? formatCurrencyBRL(r.fixedCents) : `${r.percentRate}%`}
                </span>
                <button type="button" onClick={() => void handleDeleteRule(r.id)} className="p-1.5 text-[#C9363B] hover:bg-[#C9363B]/10 rounded-lg">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Closed Payouts */}
      {payouts.length > 0 && (
        <section className="korte-surface rounded-3xl p-6 space-y-3">
          <h3 className="font-display text-sm font-bold">Repasses fechados</h3>
          <div className="divide-y divide-black/8 dark:divide-white/8">
            {payouts.map((p) => (
              <div key={p.id} className="py-2.5 flex items-center justify-between text-xs">
                <span>
                  <strong>{p.code}</strong> · {p.professionalName} ({p.periodStart} a {p.periodEnd})
                </span>
                <span className="font-semibold tabular-nums text-[#11845B]">{formatCurrencyBRL(p.netPayoutCents)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* New Rule Modal */}
      {ruleOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleCreateRule(e)} className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Nova regra de comissão</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Tipo de item</label>
                <select value={rItemType} onChange={(e) => setRItemType(e.target.value as 'service' | 'product')} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                  <option value="service">Serviço</option>
                  <option value="product">Produto</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Profissional</label>
                <select value={rProfId} onChange={(e) => setRProfId(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                  <option value="">Todos</option>
                  {professionals.map((p) => (
                    <option key={p.id} value={String(p.id)}>{getProfessionalDisplayName(p)}</option>
                  ))}
                </select>
              </div>
              {rItemType === 'service' ? (
                <div className="col-span-2">
                  <label className="block text-xs font-semibold mb-1">Serviço específico (opcional)</label>
                  <select value={rServiceId} onChange={(e) => setRServiceId(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                    <option value="">Todos os serviços</option>
                    {services.map((s) => (
                      <option key={s.id} value={String(s.id)}>{s.name}</option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="col-span-2">
                  <label className="block text-xs font-semibold mb-1">Produto específico (opcional)</label>
                  <select value={rProductId} onChange={(e) => setRProductId(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                    <option value="">Todos os produtos</option>
                    {products.map((p) => (
                      <option key={p.id} value={String(p.id)}>{p.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold mb-1">Modelo</label>
                <select value={rType} onChange={(e) => setRType(e.target.value as 'percent' | 'fixed')} className="korte-input w-full rounded-xl px-3 py-2 text-xs">
                  <option value="percent">Percentual (%)</option>
                  <option value="fixed">Valor fixo (R$)</option>
                </select>
              </div>
              {rType === 'percent' ? (
                <div>
                  <label className="block text-xs font-semibold mb-1">Percentual (%)</label>
                  <input type="number" min={0} max={100} value={rPercent} onChange={(e) => setRPercent(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums" />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold mb-1">Valor fixo (R$)</label>
                  <input inputMode="decimal" value={rFixed} onChange={(e) => setRFixed(e.target.value)} placeholder="25,00" className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums" />
                </div>
              )}
              <div className="col-span-2">
                <label className="block text-xs font-semibold mb-1">Prioridade (menor = maior prioridade)</label>
                <input type="number" min={1} max={999} value={rPriority} onChange={(e) => setRPriority(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-xs tabular-nums" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRuleOpen(false)} className="px-4 py-2 text-xs font-semibold text-[#646675]">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold">Salvar regra</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
