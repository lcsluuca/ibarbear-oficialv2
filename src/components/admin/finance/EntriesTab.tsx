import { useMemo, useState } from 'react';
import { Plus, AlertCircle, Calendar, Check, Ban } from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import { addDays, DEFAULT_TIMEZONE, formatCurrencyBRL, getTodayKeyInZone } from '../../../utils/scheduling.ts';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, RECURRENCE_LABELS } from '../../../utils/erpFinance.ts';
import type { ExpenseCategory, FinancialEntry, PaymentMethod } from '../../../types/index.ts';

interface EntriesTabProps {
  mode: 'receitas' | 'despesas' | 'contas-pagar' | 'contas-receber';
  entries: FinancialEntry[];
  categories: ExpenseCategory[];
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const STATUS_LABELS: Record<FinancialEntry['status'], string> = {
  pending: 'Em aberto',
  partial: 'Parcial',
  paid: 'Quitado',
  overdue: 'Vencido',
  canceled: 'Cancelado',
};

export function EntriesTab({ mode, entries, categories, onRefresh, onToast }: EntriesTabProps) {
  const kind: 'payable' | 'receivable' = mode === 'despesas' || mode === 'contas-pagar' ? 'payable' : 'receivable';
  const showOnlyOpen = mode === 'contas-pagar' || mode === 'contas-receber';
  const todayKey = getTodayKeyInZone(DEFAULT_TIMEZONE);

  const [createOpen, setCreateOpen] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<FinancialEntry | null>(null);
  const [busy, setBusy] = useState(false);

  // Create form
  const [description, setDescription] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [dueDate, setDueDate] = useState(todayKey);
  const [competenceDate, setCompetenceDate] = useState(todayKey);
  const [recurrence, setRecurrence] = useState<FinancialEntry['recurrence']>('once');
  const [occurrences, setOccurrences] = useState('1');
  const [paidImmediately, setPaidImmediately] = useState(mode === 'receitas' || mode === 'despesas');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('pix');

  // Category form
  const [newCatName, setNewCatName] = useState('');
  const [newCatType, setNewCatType] = useState<ExpenseCategory['type']>('operational');

  // Pay form
  const [payAmount, setPayAmount] = useState('');
  const [interestInput, setInterestInput] = useState('');
  const [fineInput, setFineInput] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [settleMethod, setSettleMethod] = useState<PaymentMethod>('pix');
  const [registerInCash, setRegisterInCash] = useState(false);

  const parseBRL = (v: string) => {
    const n = Number(v.replace(/\./g, '').replace(',', '.').replace(/[^\d.]/g, ''));
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
  };

  const scoped = useMemo(
    () =>
      entries.filter((e) => {
        if (e.kind !== kind) return false;
        if (showOnlyOpen && (e.status === 'paid' || e.status === 'canceled')) return false;
        return true;
      }),
    [entries, kind, showOnlyOpen],
  );

  const alerts = useMemo(() => {
    const allKind = entries.filter((e) => e.kind === kind && e.status !== 'paid' && e.status !== 'canceled');
    const overdue = allKind.filter((e) => e.dueDate < todayKey);
    const dueToday = allKind.filter((e) => e.dueDate === todayKey);
    const next7 = addDays(todayKey, 7);
    const upcoming = allKind.filter((e) => e.dueDate > todayKey && e.dueDate <= next7);
    return { overdue, dueToday, upcoming };
  }, [entries, kind, todayKey]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = parseBRL(amountInput);
    if (amountCents <= 0) {
      onToast('error', 'Informe um valor maior que zero.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest('/api/finance/entries', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          kind,
          categoryId: categoryId ? Number(categoryId) : null,
          description: description.trim(),
          counterparty: counterparty.trim(),
          amountCents,
          competenceDate,
          dueDate,
          paymentMethod: payMethod,
          recurrence,
          occurrences: recurrence === 'once' ? 1 : Math.max(1, Number(occurrences) || 1),
          paidImmediately,
        }),
      });
      setCreateOpen(false);
      setDescription('');
      setCounterparty('');
      setAmountInput('');
      await onRefresh();
      onToast('success', 'Lançamento registrado com sucesso.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao criar lançamento.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/finance/categories', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ name: newCatName.trim(), type: newCatType }),
      });
      setNewCatName('');
      setCatOpen(false);
      await onRefresh();
      onToast('success', 'Categoria criada.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao criar categoria.');
    } finally {
      setBusy(false);
    }
  };

  const handlePay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    const amt = parseBRL(payAmount);
    if (amt <= 0) {
      onToast('error', 'Informe um valor de baixa válido.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/finance/entries/${payTarget.id}/pay`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          amountCents: amt,
          interestCents: parseBRL(interestInput),
          fineCents: parseBRL(fineInput),
          discountCents: parseBRL(discountInput),
          paymentMethod: settleMethod,
          registerInCash,
        }),
      });
      setPayTarget(null);
      setPayAmount('');
      setInterestInput('');
      setFineInput('');
      setDiscountInput('');
      await onRefresh();
      onToast('success', 'Baixa registrada com sucesso.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao registrar baixa.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async (entry: FinancialEntry) => {
    setBusy(true);
    try {
      await apiRequest(`/api/finance/entries/${entry.id}/cancel`, { method: 'POST', requireAuth: true });
      await onRefresh();
      onToast('success', 'Lançamento cancelado.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao cancelar.');
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === 'receitas'
      ? 'Receitas'
      : mode === 'despesas'
        ? 'Despesas'
        : mode === 'contas-pagar'
          ? 'Contas a pagar'
          : 'Contas a receber';

  return (
    <div className="space-y-6">
      {/* Alert Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="korte-surface rounded-2xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[#646675]">Vencidas</p>
            <p className="font-display text-xl font-bold text-[#C9363B] tabular-nums">{alerts.overdue.length}</p>
          </div>
          <AlertCircle className="h-5 w-5 text-[#C9363B]" />
        </div>
        <div className="korte-surface rounded-2xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[#646675]">Vencem hoje</p>
            <p className="font-display text-xl font-bold text-[#F59E0B] tabular-nums">{alerts.dueToday.length}</p>
          </div>
          <Calendar className="h-5 w-5 text-[#F59E0B]" />
        </div>
        <div className="korte-surface rounded-2xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[#646675]">Próximos 7 dias</p>
            <p className="font-display text-xl font-bold text-[#6842FF] tabular-nums">{alerts.upcoming.length}</p>
          </div>
          <Calendar className="h-5 w-5 text-[#6842FF]" />
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold">
          {title} ({scoped.length})
        </h2>
        <div className="flex items-center gap-2">
          {kind === 'payable' && (
            <button
              type="button"
              onClick={() => setCatOpen(true)}
              className="px-3.5 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold hover:bg-black/5"
            >
              + Categoria
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6]"
          >
            <Plus className="h-4 w-4" /> Novo lançamento
          </button>
        </div>
      </div>

      {/* Table */}
      <section className="korte-surface rounded-3xl overflow-hidden">
        {scoped.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-[#646675]">
            Nenhum lançamento registrado para {title.toLowerCase()}.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-black/8 dark:border-white/8 text-[11px] font-semibold uppercase tracking-wider text-[#646675]">
                  <th className="px-6 py-3">Vencimento</th>
                  <th className="px-4 py-3">Descrição</th>
                  <th className="px-4 py-3">Categoria</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Valor</th>
                  <th className="px-4 py-3 text-right">Pago</th>
                  <th className="px-6 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/8 dark:divide-white/8">
                {scoped.map((e) => {
                  const remaining = Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents - e.paidAmountCents);
                  return (
                    <tr key={e.id}>
                      <td className="px-6 py-3 tabular-nums text-xs">{e.dueDate}</td>
                      <td className="px-4 py-3">
                        <p className="font-medium">{e.description}</p>
                        {e.counterparty && <p className="text-[11px] text-[#646675]">{e.counterparty}</p>}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#646675]">{e.categoryName || '—'}</td>
                      <td className="px-4 py-3 text-xs font-semibold">
                        <span
                          className={
                            e.status === 'paid'
                              ? 'text-[#11845B]'
                              : e.status === 'overdue'
                                ? 'text-[#C9363B]'
                                : e.status === 'canceled'
                                  ? 'text-[#646675]'
                                  : 'text-[#6842FF]'
                          }
                        >
                          {STATUS_LABELS[e.status]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium">{formatCurrencyBRL(e.amountCents)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-[#11845B]">{formatCurrencyBRL(e.paidAmountCents)}</td>
                      <td className="px-6 py-3 text-right whitespace-nowrap space-x-2">
                        {e.status !== 'paid' && e.status !== 'canceled' && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setPayTarget(e);
                                setPayAmount((remaining / 100).toFixed(2).replace('.', ','));
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#11845B] text-white text-xs font-semibold"
                            >
                              <Check className="h-3 w-3" /> Baixar
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleCancel(e)}
                              className="inline-flex items-center gap-1 p-1.5 rounded-lg text-[#C9363B] hover:bg-[#C9363B]/10"
                              title="Cancelar"
                            >
                              <Ban className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Create Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleCreate(e)} className="korte-surface w-full max-w-lg rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Novo lançamento — {title}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold mb-1">Descrição</label>
                <input required value={description} onChange={(e) => setDescription(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">{kind === 'payable' ? 'Fornecedor' : 'Cliente / Origem'}</label>
                <input value={counterparty} onChange={(e) => setCounterparty(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Categoria</label>
                <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm">
                  <option value="">Sem categoria</option>
                  {categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Valor (R$)</label>
                <input required inputMode="decimal" value={amountInput} onChange={(e) => setAmountInput(e.target.value)} placeholder="250,00" className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Vencimento</label>
                <input type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Competência</label>
                <input type="date" required value={competenceDate} onChange={(e) => setCompetenceDate(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Recorrência</label>
                <select value={recurrence} onChange={(e) => setRecurrence(e.target.value as FinancialEntry['recurrence'])} className="korte-input w-full rounded-xl px-3 py-2 text-sm">
                  {(Object.keys(RECURRENCE_LABELS) as FinancialEntry['recurrence'][]).map((r) => (
                    <option key={r} value={r}>{RECURRENCE_LABELS[r]}</option>
                  ))}
                </select>
              </div>
              {recurrence !== 'once' && (
                <div>
                  <label className="block text-xs font-semibold mb-1">Parcelas / Repetições</label>
                  <input type="number" min={2} max={24} value={occurrences} onChange={(e) => setOccurrences(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold mb-1">Forma de pagamento</label>
                <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)} className="korte-input w-full rounded-xl px-3 py-2 text-sm">
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                  ))}
                </select>
              </div>
              <label className="sm:col-span-2 flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={paidImmediately} onChange={(e) => setPaidImmediately(e.target.checked)} className="accent-[#6842FF]" />
                Marcar a primeira ocorrência como quitada agora
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="px-4 py-2 text-xs font-semibold text-[#646675]">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold">Salvar</button>
            </div>
          </form>
        </div>
      )}

      {/* Pay Modal */}
      {payTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={(e) => void handlePay(e)} className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Registrar baixa</h3>
            <p className="text-xs text-[#646675]">{payTarget.description}</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-semibold mb-1">Valor pago agora (R$)</label>
                <input required inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Juros (R$)</label>
                <input inputMode="decimal" value={interestInput} onChange={(e) => setInterestInput(e.target.value)} placeholder="0,00" className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Multa (R$)</label>
                <input inputMode="decimal" value={fineInput} onChange={(e) => setFineInput(e.target.value)} placeholder="0,00" className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Desconto (R$)</label>
                <input inputMode="decimal" value={discountInput} onChange={(e) => setDiscountInput(e.target.value)} placeholder="0,00" className="korte-input w-full rounded-xl px-3 py-2 text-sm tabular-nums" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Forma</label>
                <select value={settleMethod} onChange={(e) => setSettleMethod(e.target.value as PaymentMethod)} className="korte-input w-full rounded-xl px-3 py-2 text-sm">
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                  ))}
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={registerInCash} onChange={(e) => setRegisterInCash(e.target.checked)} className="accent-[#6842FF]" />
              Refletir movimentação no caixa aberto atual
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPayTarget(null)} className="px-4 py-2 text-xs font-semibold text-[#646675]">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#11845B] text-white text-xs font-semibold">Confirmar baixa</button>
            </div>
          </form>
        </div>
      )}

      {/* New Category Modal */}
      {catOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleCreateCategory(e)} className="korte-surface w-full max-w-sm rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold">Nova categoria de despesa</h3>
            <input required value={newCatName} onChange={(e) => setNewCatName(e.target.value)} placeholder="Nome da categoria" className="korte-input w-full rounded-xl px-3 py-2 text-sm" />
            <select value={newCatType} onChange={(e) => setNewCatType(e.target.value as ExpenseCategory['type'])} className="korte-input w-full rounded-xl px-3 py-2 text-sm">
              <option value="operational">Despesa operacional</option>
              <option value="cost_of_goods">Compra de produtos / insumos</option>
              <option value="tax">Imposto</option>
              <option value="fee">Taxa bancária / cartão</option>
              <option value="commission">Comissão</option>
              <option value="other">Outras</option>
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCatOpen(false)} className="px-3 py-2 text-xs font-semibold text-[#646675]">Voltar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold">Criar</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
