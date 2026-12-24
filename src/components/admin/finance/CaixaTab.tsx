import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  EyeOff,
  FileText,
  Lock,
  Unlock,
  Plus,
  Wrench,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import { formatCurrencyBRL } from '../../../utils/scheduling.ts';
import {
  BRL_DENOMINATIONS,
  calculateDenominationTotalCents,
  evaluateCashClosingAlerts,
  PAYMENT_METHOD_LABELS,
  type CashRegisterTotals,
} from '../../../utils/erpFinance.ts';
import type { CashMovement, CashRegister } from '../../../types/index.ts';

interface CaixaTabProps {
  barbershopName: string;
  openOrdersCount?: number;
  openOrdersTotalCents?: number;
  onRefreshParent: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const MOV_LABELS: Record<CashMovement['type'], string> = {
  opening: 'Abertura',
  sale_in: 'Venda / Recebimento',
  manual_in: 'Entrada manual',
  manual_out: 'Saída manual',
  bleed: 'Sangria',
  supply: 'Suprimento',
  refund: 'Estorno',
  adjustment: 'Ajuste pós-fechamento',
};

export function CaixaTab({
  barbershopName,
  openOrdersCount = 0,
  openOrdersTotalCents = 0,
  onRefreshParent,
  onToast,
}: CaixaTabProps) {
  const [loading, setLoading] = useState(true);
  const [currentReg, setCurrentReg] = useState<CashRegister | null>(null);
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [totals, setTotals] = useState<CashRegisterTotals | null>(null);
  const [history, setHistory] = useState<CashRegister[]>([]);

  // Opening form
  const [openingInput, setOpeningInput] = useState('0,00');
  const [openingNotes, setOpeningNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Movement modal
  const [movModal, setMovModal] = useState<'bleed' | 'supply' | 'manual_in' | 'manual_out' | null>(null);
  const [movAmount, setMovAmount] = useState('');
  const [movReason, setMovReason] = useState('');
  const [movOrigin, setMovOrigin] = useState('');

  // Smart closing modal
  const [closingOpen, setClosingOpen] = useState(false);
  const [blindMode, setBlindMode] = useState(false);
  const [useDenominations, setUseDenominations] = useState(false);
  const [denominations, setDenominations] = useState<Record<string, number>>({});
  const [countedInput, setCountedInput] = useState('');
  const [divergenceReason, setDivergenceReason] = useState('');

  // Post-close adjustment modal
  const [adjustTarget, setAdjustTarget] = useState<CashRegister | null>(null);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const parseBRLToCents = (val: string) => {
    const cleaned = val.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cur, hist] = await Promise.all([
        apiRequest<{ register: CashRegister | null; movements: CashMovement[]; totals: CashRegisterTotals | null }>(
          '/api/cash-registers/current',
          { requireAuth: true },
        ),
        apiRequest<{ registers: CashRegister[] }>('/api/cash-registers', { requireAuth: true }),
      ]);
      setCurrentReg(cur.register);
      setMovements(cur.movements || []);
      setTotals(cur.totals);
      setHistory(hist.registers || []);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar caixa.');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleOpenRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    const cents = parseBRLToCents(openingInput);
    if (!Number.isFinite(cents) || cents < 0) {
      onToast('error', 'Informe um saldo inicial válido.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest('/api/cash-registers/open', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ openingBalanceCents: cents, openingNotes }),
      });
      onToast('success', 'Caixa aberto com sucesso.');
      setOpeningInput('0,00');
      setOpeningNotes('');
      await Promise.all([loadData(), onRefreshParent()]);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao abrir caixa.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentReg || !movModal) return;
    const cents = parseBRLToCents(movAmount);
    if (!Number.isFinite(cents) || cents <= 0) {
      onToast('error', 'Informe um valor maior que zero.');
      return;
    }
    if (movReason.trim().length < 3) {
      onToast('error', 'Informe uma justificativa obrigatória.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest(`/api/cash-registers/${currentReg.id}/movements`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          type: movModal,
          method: 'cash',
          amountCents: cents,
          reason: movReason.trim(),
          originOrDest: movOrigin.trim(),
        }),
      });
      onToast('success', `${MOV_LABELS[movModal]} registrada.`);
      setMovModal(null);
      setMovAmount('');
      setMovReason('');
      setMovOrigin('');
      await Promise.all([loadData(), onRefreshParent()]);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao registrar movimentação.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentReg || !totals) return;
    const counted = useDenominations
      ? calculateDenominationTotalCents(denominations)
      : parseBRLToCents(countedInput);
    if (!Number.isFinite(counted) || counted < 0) {
      onToast('error', 'Informe o valor contado em dinheiro.');
      return;
    }
    const divergence = counted - totals.expectedPhysicalCashCents;
    if (divergence !== 0 && divergenceReason.trim().length < 3) {
      onToast('error', 'Há divergência no caixa. A justificativa é obrigatória.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest(`/api/cash-registers/${currentReg.id}/close`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          countedCashCents: counted,
          divergenceReason: divergenceReason.trim(),
          blindMode,
          denominationsJson: useDenominations ? denominations : null,
        }),
      });
      onToast('success', 'Caixa fechado com conferência inteligente e auditada.');
      setClosingOpen(false);
      setCountedInput('');
      setDivergenceReason('');
      setDenominations({});
      await Promise.all([loadData(), onRefreshParent()]);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao fechar caixa.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdjustClosed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    const cents = parseBRLToCents(adjustAmount);
    if (!Number.isFinite(cents) || cents === 0) {
      onToast('error', 'Informe um valor de ajuste diferente de zero (ex: -10,00 ou 10,00).');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest(`/api/cash-registers/${adjustTarget.id}/adjust`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ amountCents: cents, reason: adjustReason.trim() }),
      });
      onToast('success', 'Ajuste auditado registrado no histórico.');
      setAdjustTarget(null);
      setAdjustAmount('');
      setAdjustReason('');
      await loadData();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao registrar ajuste.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportClosingPDF = async (reg: CashRegister) => {
    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const data = await apiRequest<{ movements: CashMovement[] }>(
        `/api/cash-registers/${reg.id}/movements`,
        { requireAuth: true },
      );
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text(`${barbershopName} — Fechamento de Caixa`, 14, 18);
      doc.setFontSize(10);
      doc.text(`Código: ${reg.code} · Status: ${reg.status === 'closed' ? 'Fechado' : 'Aberto'}`, 14, 25);
      doc.text(`Abertura: ${formatCurrencyBRL(reg.openingBalanceCents)} por ${reg.openedByName}`, 14, 31);
      doc.text(`Dinheiro esperado: ${formatCurrencyBRL(reg.expectedCashCents)}`, 14, 37);
      if (reg.countedCashCents !== null) {
        doc.text(
          `Contado: ${formatCurrencyBRL(reg.countedCashCents)} · Divergência: ${formatCurrencyBRL(reg.divergenceCents ?? 0)}`,
          14,
          43,
        );
      }
      autoTable(doc, {
        startY: 50,
        head: [['Horário', 'Tipo', 'Método', 'Valor', 'Motivo']],
        body: data.movements.map((m) => [
          new Date(m.createdAt).toLocaleString('pt-BR'),
          MOV_LABELS[m.type] || m.type,
          PAYMENT_METHOD_LABELS[m.method] || m.method,
          formatCurrencyBRL(m.amountCents),
          m.reason,
        ]),
        styles: { fontSize: 8.5 },
        headStyles: { fillColor: [20, 20, 22] },
      });
      doc.save(`caixa-${reg.code}.pdf`);
      onToast('success', 'Relatório de fechamento em PDF gerado.');
    } catch {
      onToast('error', 'Não foi possível gerar o PDF do caixa.');
    }
  };

  if (loading) {
    return (
      <div className="korte-surface rounded-3xl p-10 text-center text-sm text-[#646675]">
        Carregando controle de caixa...
      </div>
    );
  }

  const denomTotalCents = calculateDenominationTotalCents(denominations);
  const countedPreviewCents = useDenominations ? denomTotalCents : parseBRLToCents(countedInput);
  const previewDivergence =
    Number.isFinite(countedPreviewCents) && totals
      ? countedPreviewCents - totals.expectedPhysicalCashCents
      : 0;
  const closingAlerts = totals && currentReg
    ? evaluateCashClosingAlerts({
        expectedCashCents: totals.expectedPhysicalCashCents,
        countedCashCents: !blindMode && Number.isFinite(countedPreviewCents) ? countedPreviewCents : null,
        openingBalanceCents: currentReg.openingBalanceCents,
        openOrdersCount,
        openOrdersTotalCents,
        movements,
        pendingSettlementCents: totals.unsettledPendingCents,
      })
    : [];

  return (
    <div className="space-y-8">
      {!currentReg ? (
        <section className="korte-surface rounded-3xl p-6 sm:p-8 max-w-xl">
          <div className="flex items-center gap-3 mb-4">
            <span className="h-11 w-11 rounded-2xl bg-[#EAE5FF] dark:bg-[#6842FF]/20 text-[#6842FF] flex items-center justify-center">
              <Lock className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-lg font-bold text-[#141416] dark:text-[#F3F4F8]">
                Caixa fechado
              </h2>
              <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                Informe o fundo de troco para abrir o turno e acompanhar dinheiro, Pix e cartões em tempo real.
              </p>
            </div>
          </div>
          <form onSubmit={(e) => void handleOpenRegister(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#141416] dark:text-[#F3F4F8] mb-1.5">
                Saldo inicial em dinheiro (R$)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={openingInput}
                onChange={(e) => setOpeningInput(e.target.value)}
                placeholder="150,00"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#141416] dark:text-[#F3F4F8] mb-1.5">
                Observações da abertura
              </label>
              <input
                type="text"
                value={openingNotes}
                onChange={(e) => setOpeningNotes(e.target.value)}
                placeholder="Ex: Turno manhã com troco conferido"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#6842FF] text-white text-sm font-semibold hover:bg-[#5734E6] disabled:opacity-60"
            >
              <Unlock className="h-4 w-4" />
              {submitting ? 'Abrindo...' : 'Abrir caixa agora'}
            </button>
          </form>
        </section>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 korte-surface rounded-3xl p-6">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#11845B]" />
                <h2 className="font-display text-lg font-bold text-[#141416] dark:text-[#F3F4F8]">
                  Caixa aberto · {currentReg.code}
                </h2>
              </div>
              <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mt-1">
                Aberto por {currentReg.openedByName} em{' '}
                {new Date(currentReg.openedAt).toLocaleString('pt-BR')} · Fundo inicial:{' '}
                {formatCurrencyBRL(currentReg.openingBalanceCents)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setMovModal('supply')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5"
              >
                <ArrowUpCircle className="h-4 w-4 text-[#11845B]" /> Suprimento
              </button>
              <button
                type="button"
                onClick={() => setMovModal('bleed')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5"
              >
                <ArrowDownCircle className="h-4 w-4 text-[#C9363B]" /> Sangria
              </button>
              <button
                type="button"
                onClick={() => setMovModal('manual_in')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-black/12 dark:border-white/15 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Plus className="h-4 w-4" /> Entrada manual
              </button>
              <button
                type="button"
                onClick={() => {
                  setCountedInput(((totals?.expectedPhysicalCashCents ?? 0) / 100).toFixed(2).replace('.', ','));
                  setClosingOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold hover:opacity-90"
              >
                <Lock className="h-4 w-4" /> Fechar caixa
              </button>
            </div>
          </div>

          {totals && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="korte-surface rounded-2xl p-5">
                <p className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Dinheiro físico esperado
                </p>
                <p className="mt-2 font-display text-2xl font-bold tabular-nums text-[#141416] dark:text-[#F3F4F8]">
                  {formatCurrencyBRL(totals.expectedPhysicalCashCents)}
                </p>
                <p className="mt-1 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                  Abertura + vendas dinheiro + suprimentos - sangrias
                </p>
              </div>
              <div className="korte-surface rounded-2xl p-5">
                <p className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Eletrônicos liquidados
                </p>
                <p className="mt-2 font-display text-2xl font-bold tabular-nums text-[#11845B] dark:text-[#34D399]">
                  {formatCurrencyBRL(totals.electronicSettledCents)}
                </p>
                <p className="mt-1 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                  Pix, transferências e imediatos
                </p>
              </div>
              <div className="korte-surface rounded-2xl p-5">
                <p className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Valores a compensar
                </p>
                <p className="mt-2 font-display text-2xl font-bold tabular-nums text-[#6842FF] dark:text-[#A99BFF]">
                  {formatCurrencyBRL(totals.unsettledPendingCents)}
                </p>
                <p className="mt-1 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                  Cartão D+N e pendentes (líquido)
                </p>
              </div>
              <div className="korte-surface rounded-2xl p-5">
                <p className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0]">
                  Sangrias / Suprimentos
                </p>
                <p className="mt-2 font-display text-xl font-bold tabular-nums text-[#141416] dark:text-[#F3F4F8]">
                  -{formatCurrencyBRL(totals.bleedCents)} / +{formatCurrencyBRL(totals.supplyCents)}
                </p>
                <p className="mt-1 text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                  Taxas: {formatCurrencyBRL(totals.totalFeesCents)}
                </p>
              </div>
            </div>
          )}

          {/* Live movements table */}
          <section className="korte-surface rounded-3xl overflow-hidden">
            <div className="px-6 py-4 border-b border-black/8 dark:border-white/8 flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[#141416] dark:text-[#F3F4F8]">
                Movimentações do turno ({movements.length})
              </h3>
              <button
                type="button"
                onClick={() => void handleExportClosingPDF(currentReg)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6842FF] hover:underline"
              >
                <FileText className="h-3.5 w-3.5" /> Parcial em PDF
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[680px] text-sm">
                <thead>
                  <tr className="border-b border-black/8 dark:border-white/8 text-[11px] font-semibold uppercase tracking-wider text-[#646675] dark:text-[#9C9FB0]">
                    <th className="px-6 py-3">Horário</th>
                    <th className="px-4 py-3">Tipo</th>
                    <th className="px-4 py-3">Método</th>
                    <th className="px-4 py-3">Justificativa / Origem</th>
                    <th className="px-4 py-3">Operador</th>
                    <th className="px-6 py-3 text-right">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/8 dark:divide-white/8">
                  {movements.map((m) => {
                    const isOut = m.type === 'bleed' || m.type === 'manual_out' || m.type === 'refund';
                    return (
                      <tr key={m.id}>
                        <td className="px-6 py-3 text-xs tabular-nums text-[#646675] dark:text-[#9C9FB0]">
                          {new Date(m.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="px-4 py-3 font-medium text-[#141416] dark:text-[#F3F4F8]">
                          {MOV_LABELS[m.type] || m.type}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
                          {PAYMENT_METHOD_LABELS[m.method] || m.method}
                          {!m.settled && ' · A compensar'}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
                          {m.reason}
                          {m.originOrDest ? ` (${m.originOrDest})` : ''}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
                          {m.createdByName}
                        </td>
                        <td
                          className={`px-6 py-3 text-right font-semibold tabular-nums ${
                            isOut ? 'text-[#C9363B]' : 'text-[#11845B] dark:text-[#34D399]'
                          }`}
                        >
                          {isOut && m.amountCents > 0 ? '-' : ''}
                          {formatCurrencyBRL(m.amountCents)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* History of closed registers */}
      <section className="korte-surface rounded-3xl overflow-hidden">
        <div className="px-6 py-4 border-b border-black/8 dark:border-white/8">
          <h3 className="font-display text-sm font-bold text-[#141416] dark:text-[#F3F4F8]">
            Histórico de caixas (imutável)
          </h3>
        </div>
        {history.length === 0 ? (
          <p className="px-6 py-8 text-sm text-[#646675] text-center">
            Nenhum caixa registrado ainda.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[740px] text-sm">
              <thead>
                <tr className="border-b border-black/8 dark:border-white/8 text-[11px] font-semibold uppercase tracking-wider text-[#646675] dark:text-[#9C9FB0]">
                  <th className="px-6 py-3">Código</th>
                  <th className="px-4 py-3">Abertura</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Esperado</th>
                  <th className="px-4 py-3 text-right">Contado</th>
                  <th className="px-4 py-3 text-right">Divergência</th>
                  <th className="px-6 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/8 dark:divide-white/8">
                {history.map((r) => (
                  <tr key={r.id}>
                    <td className="px-6 py-3 font-semibold tabular-nums">{r.code}</td>
                    <td className="px-4 py-3 text-xs text-[#646675] dark:text-[#9C9FB0]">
                      {new Date(r.openedAt).toLocaleString('pt-BR')} · {r.openedByName}
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold">
                      {r.status === 'open' ? (
                        <span className="text-[#11845B]">Aberto</span>
                      ) : (
                        <span className="text-[#646675]">Fechado</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {formatCurrencyBRL(r.expectedCashCents)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {r.countedCashCents !== null ? formatCurrencyBRL(r.countedCashCents) : '—'}
                    </td>
                    <td
                      className={`px-4 py-3 text-right tabular-nums font-semibold ${
                        (r.divergenceCents ?? 0) !== 0 ? 'text-[#C9363B]' : 'text-[#11845B]'
                      }`}
                    >
                      {r.divergenceCents !== null ? formatCurrencyBRL(r.divergenceCents) : '—'}
                    </td>
                    <td className="px-6 py-3 text-right space-x-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void handleExportClosingPDF(r)}
                        className="text-xs font-semibold text-[#6842FF] hover:underline"
                      >
                        PDF
                      </button>
                      {r.status === 'closed' && (
                        <button
                          type="button"
                          onClick={() => setAdjustTarget(r)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#646675] hover:text-[#141416] dark:hover:text-white"
                        >
                          <Wrench className="h-3 w-3" /> Ajustar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Movement Modal */}
      {movModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleAddMovement(e)}
            className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-[#141416] dark:text-[#F3F4F8]">
              {MOV_LABELS[movModal]}
            </h3>
            <div>
              <label className="block text-xs font-semibold mb-1">Valor (R$)</label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={movAmount}
                onChange={(e) => setMovAmount(e.target.value)}
                placeholder="50,00"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Justificativa obrigatória</label>
              <input
                type="text"
                required
                value={movReason}
                onChange={(e) => setMovReason(e.target.value)}
                placeholder="Descreva o motivo"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Origem / Destino (opcional)</label>
              <input
                type="text"
                value={movOrigin}
                onChange={(e) => setMovOrigin(e.target.value)}
                placeholder="Ex: Cofre interno"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setMovModal(null)} className="px-4 py-2 rounded-xl text-xs font-semibold text-[#646675]">
                Cancelar
              </button>
              <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold disabled:opacity-60">
                Registrar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Smart Closing Modal (iBarbear Studio 3.2.2) */}
      {closingOpen && totals && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCloseRegister(e)}
            className="korte-surface w-full max-w-xl rounded-3xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#141416] dark:text-[#F3F4F8]">
                  Fechamento inteligente · {currentReg?.code}
                </h3>
                <p className="text-xs text-[#646675]">
                  Contagem por cédulas/moedas BRL, modo cego opcional e detecção automática de alertas.
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={blindMode}
                  onChange={(e) => setBlindMode(e.target.checked)}
                  className="accent-[#6842FF]"
                />
                <EyeOff className="h-3.5 w-3.5 text-[#6842FF]" /> Contagem cega
              </label>
            </div>

            {!blindMode ? (
              <div className="rounded-2xl bg-black/5 dark:bg-white/5 p-4 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span>Dinheiro físico esperado (gaveta)</span>
                  <strong className="tabular-nums">{formatCurrencyBRL(totals.expectedPhysicalCashCents)}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Eletrônicos liquidados (Pix / transf.)</span>
                  <strong className="tabular-nums">{formatCurrencyBRL(totals.electronicSettledCents)}</strong>
                </div>
                <div className="flex justify-between">
                  <span>A compensar (cartão D+N / pendente)</span>
                  <strong className="tabular-nums">{formatCurrencyBRL(totals.unsettledPendingCents)}</strong>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl bg-[#6842FF]/10 border border-[#6842FF]/25 p-3 text-xs text-[#4C2EC9] dark:text-[#C4B5FD]">
                Modo contagem cega ativo: o saldo esperado do sistema está oculto até a confirmação do fechamento.
              </div>
            )}

            {closingAlerts.length > 0 && (
              <div className="space-y-2">
                {closingAlerts.map((a) => (
                  <div
                    key={a.code}
                    className={`rounded-xl px-3 py-2 text-xs flex items-start gap-2 ${
                      a.severity === 'critical'
                        ? 'bg-[#E5484D]/12 text-[#C9363B] dark:text-[#F87171]'
                        : a.severity === 'warning'
                          ? 'bg-[#F5A524]/12 text-[#B4720A] dark:text-[#FBBF24]'
                          : 'bg-[#6842FF]/10 text-[#5B45F6] dark:text-[#B5A0FF]'
                    }`}
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <div>
                      <strong className="block">{a.title}</strong>
                      <span className="opacity-90">{a.detail}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs font-semibold">Conferência do dinheiro físico</span>
              <button
                type="button"
                onClick={() => setUseDenominations((v) => !v)}
                className="text-xs font-semibold text-[#6842FF] hover:underline cursor-pointer"
              >
                {useDenominations ? 'Informar valor total direto' : 'Contar cédulas e moedas (BRL)'}
              </button>
            </div>

            {useDenominations ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {BRL_DENOMINATIONS.map((d) => (
                    <label
                      key={d.key}
                      className="flex items-center justify-between gap-2 rounded-xl border border-black/10 dark:border-white/10 px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-semibold tabular-nums">{d.label}</span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={denominations[d.key] ?? 0}
                        onChange={(e) =>
                          setDenominations((prev) => ({
                            ...prev,
                            [d.key]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                          }))
                        }
                        className="korte-input w-14 rounded-lg px-2 py-1 text-right tabular-nums text-xs"
                      />
                    </label>
                  ))}
                </div>
                <div className="flex justify-between items-center text-xs font-semibold px-1">
                  <span>Total contado pelas denominações</span>
                  <span className="font-display text-base tabular-nums">{formatCurrencyBRL(denomTotalCents)}</span>
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold mb-1">Valor contado na gaveta (R$)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  value={countedInput}
                  onChange={(e) => setCountedInput(e.target.value)}
                  className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold mb-1">
                Justificativa {!blindMode && previewDivergence !== 0 ? '(obrigatória)' : '(obrigatória se houver divergência)'}
              </label>
              <textarea
                rows={2}
                value={divergenceReason}
                onChange={(e) => setDivergenceReason(e.target.value)}
                placeholder="Explique eventual diferença de troco ou contagem"
                className="korte-input w-full rounded-xl px-3.5 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setClosingOpen(false)} className="px-4 py-2 rounded-xl text-xs font-semibold text-[#646675] cursor-pointer">
                Voltar
              </button>
              <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold disabled:opacity-60 cursor-pointer">
                Confirmar fechamento
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Post-close adjustment Modal */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleAdjustClosed(e)}
            className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-[#141416] dark:text-[#F3F4F8]">
              Ajuste auditado — {adjustTarget.code}
            </h3>
            <p className="text-xs text-[#646675]">
              O fechamento original permanece preservado e este ajuste será gravado no log de auditoria.
            </p>
            <div>
              <label className="block text-xs font-semibold mb-1">Valor do ajuste (R$, use - para saída)</label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                placeholder="-10,00"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Justificativa obrigatória</label>
              <input
                type="text"
                required
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Ex: Diferença identificada na conferência do cofre"
                className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAdjustTarget(null)} className="px-4 py-2 rounded-xl text-xs font-semibold text-[#646675]">
                Cancelar
              </button>
              <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold disabled:opacity-60">
                Gravar ajuste
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
