import { useMemo, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  CreditCard,
  X,
  RotateCcw,
  Ban,
  Printer,
  ShoppingBag,
  AlertTriangle,
  Percent,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../../lib/api.ts';
import { formatCurrencyBRL, getProfessionalDisplayName } from '../../../utils/scheduling.ts';
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  validateCashTender,
  validateDiscountRule,
} from '../../../utils/erpFinance.ts';
import type {
  ClientRecord,
  FinanceConfig,
  OrderRecord,
  PaymentMethod,
  ProductItem,
  Professional,
  ServiceItem,
  TeamRole,
} from '../../../types/index.ts';

interface ComandasTabProps {
  orders: OrderRecord[];
  professionals: Professional[];
  services: ServiceItem[];
  products: ProductItem[];
  clients: ClientRecord[];
  financeConfig: FinanceConfig;
  userRole?: TeamRole;
  barbershopName: string;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const ORDER_STATUS_LABELS: Record<OrderRecord['status'], string> = {
  open: 'Aberta',
  in_progress: 'Em atendimento',
  awaiting_payment: 'Aguardando pagamento',
  partial: 'Parcial',
  paid: 'Paga',
  canceled: 'Cancelada',
  refunded: 'Estornada',
};

function defaultDueDateKey(): string {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return d.toISOString().slice(0, 10);
}

export function ComandasTab({
  orders,
  professionals,
  services,
  products,
  clients,
  financeConfig,
  userRole = 'owner',
  barbershopName,
  onRefresh,
  onToast,
}: ComandasTabProps) {
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [newClientId, setNewClientId] = useState('');
  const [newClientName, setNewClientName] = useState('');
  const [newProfId, setNewProfId] = useState('');

  // Add item form
  const [itemType, setItemType] = useState<'service' | 'product'>('service');
  const [itemRefId, setItemRefId] = useState('');
  const [itemProfId, setItemProfId] = useState('');
  const [itemQty, setItemQty] = useState('1');

  // Discount editor (DEF-006)
  const [discountInput, setDiscountInput] = useState('');
  const [exceptionalApproved, setExceptionalApproved] = useState(false);
  const [exceptionalReason, setExceptionalReason] = useState('');

  // Split / cash payment form (DEF-007)
  const [payLines, setPayLines] = useState<
    { method: PaymentMethod; amount: string; tendered: string; installments: string }[]
  >([{ method: 'pix', amount: '', tendered: '', installments: '1' }]);
  const [allowPartial, setAllowPartial] = useState(false);
  const [partialDueDate, setPartialDueDate] = useState(() => defaultDueDateKey());

  // Refund / Cancel modals (DEF-012)
  const [cancelModal, setCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [refundModal, setRefundModal] = useState(false);
  const [refundType, setRefundType] = useState<'full_return' | 'payment_only' | 'partial_return'>('full_return');
  const [refundReason, setRefundReason] = useState('');
  const [resaleCondition, setResaleCondition] = useState(true);
  const [returnToStoreCredit, setReturnToStoreCredit] = useState(false);
  const [partialReturnQty, setPartialReturnQty] = useState<Record<number, number>>({});
  const [selectedRefundPayIds, setSelectedRefundPayIds] = useState<number[]>([]);

  const [busy, setBusy] = useState(false);
  const payLockRef = useRef(false);

  const parseBRL = (v: string) => {
    const trimmed = v.trim();
    if (!trimmed) return 0;
    const n = Number(trimmed.replace(/\./g, '').replace(',', '.').replace(/[^\d.]/g, ''));
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
  };

  const filtered = orders.filter((o) => filterStatus === 'all' || o.status === filterStatus);

  const syncSelected = (updated: OrderRecord) => {
    setSelectedOrder(updated);
    setDiscountInput(
      updated.discountCents > 0 ? (updated.discountCents / 100).toFixed(2).replace('.', ',') : '',
    );
    setExceptionalApproved(false);
    setExceptionalReason(updated.discountReason || '');
    setAllowPartial(false);
    if (updated.balanceCents > 0) {
      setPayLines([
        {
          method: 'pix',
          amount: (updated.balanceCents / 100).toFixed(2).replace('.', ','),
          tendered: '',
          installments: '1',
        },
      ]);
    }
    const initRet: Record<number, number> = {};
    for (const it of updated.items) initRet[it.id] = 0;
    setPartialReturnQty(initRet);
    setSelectedRefundPayIds(updated.payments.filter((p) => p.status === 'active').map((p) => p.id));
  };

  const discountEval = useMemo(() => {
    if (!selectedOrder) return null;
    const requested = parseBRL(discountInput);
    return validateDiscountRule({
      subtotalCents: selectedOrder.subtotalCents,
      orderDiscountCents: requested,
      config: financeConfig,
      callerRole: userRole,
      exceptionalApproved,
      exceptionalReason,
    });
  }, [selectedOrder, discountInput, financeConfig, userRole, exceptionalApproved, exceptionalReason]);

  const cashLineErrors = useMemo(() => {
    if (!selectedOrder) return [];
    const msgs: string[] = [];
    for (const l of payLines) {
      if (l.method !== 'cash') continue;
      const amt = parseBRL(l.amount);
      const tend = parseBRL(l.tendered); // NEVER fallback to l.amount!
      if (amt <= 0 && tend <= 0) continue;
      const res = validateCashTender({
        totalDueCents: amt > 0 ? amt : selectedOrder.balanceCents,
        tenderedCents: tend,
        allowPartial,
        clientId: selectedOrder.clientId,
        dueDate: partialDueDate,
      });
      if (!res.ok && res.errorMessage) msgs.push(res.errorMessage);
    }
    return msgs;
  }, [payLines, selectedOrder, allowPartial, partialDueDate]);

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await apiRequest<OrderRecord>('/api/orders', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          type: 'tab',
          clientId: newClientId ? Number(newClientId) : null,
          clientName: newClientName.trim() || undefined,
          professionalId: newProfId ? Number(newProfId) : null,
        }),
      });
      setNewOrderOpen(false);
      setNewClientId('');
      setNewClientName('');
      await onRefresh();
      syncSelected(created);
      onToast('success', `Comanda ${created.code} aberta.`);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao abrir comanda.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddItem = async () => {
    if (!selectedOrder || !itemRefId) return;
    setBusy(true);
    try {
      const updated = await apiRequest<OrderRecord>(`/api/orders/${selectedOrder.id}/items`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          itemType,
          serviceId: itemType === 'service' ? Number(itemRefId) : null,
          productId: itemType === 'product' ? Number(itemRefId) : null,
          professionalId: itemProfId ? Number(itemProfId) : selectedOrder.professionalId,
          quantity: Math.max(1, Number(itemQty) || 1),
        }),
      });
      syncSelected(updated);
      setItemRefId('');
      setItemQty('1');
      await onRefresh();
      onToast('success', 'Item adicionado à comanda.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao adicionar item.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveItem = async (itemId: number) => {
    if (!selectedOrder) return;
    setBusy(true);
    try {
      const updated = await apiRequest<OrderRecord>(
        `/api/orders/${selectedOrder.id}/items/${itemId}`,
        { method: 'DELETE', requireAuth: true },
      );
      syncSelected(updated);
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao remover item.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyDiscount = async () => {
    if (!selectedOrder || !discountEval) return;
    if (!discountEval.ok) {
      onToast('error', discountEval.errorMessage || 'Desconto acima do limite permitido.');
      return;
    }
    setBusy(true);
    try {
      const updated = await apiRequest<OrderRecord>(`/api/orders/${selectedOrder.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: JSON.stringify({
          discountCents: parseBRL(discountInput),
          discountReason: exceptionalReason.trim(),
          exceptionalDiscountApproved: discountEval.requiresException && exceptionalApproved,
          exceptionalDiscountReason: exceptionalReason.trim(),
        }),
      });
      syncSelected(updated);
      await onRefresh();
      onToast('success', 'Desconto atualizado na comanda.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao aplicar desconto.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordPayments = async () => {
    if (!selectedOrder || payLockRef.current) return;
    const valid = payLines
      .map((l) => {
        const amt = parseBRL(l.amount);
        const tend = l.method === 'cash' ? parseBRL(l.tendered) : undefined;
        return {
          method: l.method,
          amountCents: l.method === 'cash' && allowPartial && tend !== undefined && tend > 0 ? Math.min(amt || selectedOrder.balanceCents, tend) : amt,
          tenderedCents: tend,
          installments: Math.max(1, Number(l.installments) || 1),
        };
      })
      .filter((l) => l.amountCents > 0);

    if (valid.length === 0) {
      onToast('error', 'Informe ao menos um valor de pagamento.');
      return;
    }
    if (cashLineErrors.length > 0) {
      onToast('error', cashLineErrors[0]);
      return;
    }

    payLockRef.current = true;
    setBusy(true);
    try {
      const updated = await apiRequest<OrderRecord>(`/api/orders/${selectedOrder.id}/payments`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          payments: valid,
          allowPartial,
          partialDueDate: allowPartial ? partialDueDate : null,
          requireFullSettlement: !allowPartial,
        }),
      });
      syncSelected(updated);
      await onRefresh();
      onToast(
        'success',
        updated.status === 'paid' ? 'Comanda quitada com sucesso!' : 'Pagamento parcial registrado.',
      );
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao registrar pagamento.');
    } finally {
      payLockRef.current = false;
      setBusy(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!selectedOrder || cancelReason.trim().length < 3) {
      onToast('error', 'Informe o motivo do cancelamento.');
      return;
    }
    setBusy(true);
    try {
      const updated = await apiRequest<OrderRecord>(`/api/orders/${selectedOrder.id}/cancel`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      setCancelModal(false);
      setCancelReason('');
      syncSelected(updated);
      await onRefresh();
      onToast('success', 'Comanda cancelada.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao cancelar comanda.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefundOrder = async () => {
    if (!selectedOrder || refundReason.trim().length < 5) {
      onToast('error', 'Informe uma justificativa com ao menos 5 caracteres.');
      return;
    }
    const itemReturns =
      refundType === 'partial_return'
        ? Object.entries(partialReturnQty)
            .map(([id, qty]) => ({ orderItemId: Number(id), quantity: qty }))
            .filter((x) => x.quantity > 0)
        : undefined;

    if (refundType === 'partial_return' && (!itemReturns || itemReturns.length === 0)) {
      onToast('error', 'Selecione ao menos 1 item para devolução parcial.');
      return;
    }
    if (refundType === 'payment_only' && selectedRefundPayIds.length === 0) {
      onToast('error', 'Selecione ao menos um pagamento para estornar.');
      return;
    }

    setBusy(true);
    try {
      const updated = await apiRequest<OrderRecord>(`/api/orders/${selectedOrder.id}/refund`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          refundType,
          reason: refundReason.trim(),
          resaleCondition,
          returnToStoreCredit,
          itemReturns,
          paymentIds: refundType === 'payment_only' ? selectedRefundPayIds : undefined,
        }),
      });
      setRefundModal(false);
      setRefundReason('');
      syncSelected(updated);
      await onRefresh();
      onToast('success', 'Operação de estorno registrada com auditoria e consistência financeira.');
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao estornar comanda.');
    } finally {
      setBusy(false);
    }
  };

  const handlePrintReceipt = async (order: OrderRecord) => {
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ unit: 'mm', format: [80, 160] });
    doc.setFontSize(11);
    doc.text(barbershopName, 40, 10, { align: 'center' });
    doc.setFontSize(8);
    doc.text(`Comprovante não fiscal · ${order.code}`, 40, 15, { align: 'center' });
    doc.text(`Cliente: ${order.clientName}`, 6, 22);
    doc.text(`Data: ${order.effectiveDate}`, 6, 26);
    autoTable(doc, {
      startY: 30,
      margin: { left: 4, right: 4 },
      head: [['Item', 'Qtd', 'Total']],
      body: order.items.map((it) => [
        it.descriptionSnapshot,
        String(it.quantity),
        formatCurrencyBRL(it.totalCents),
      ]),
      styles: { fontSize: 7, cellPadding: 1.5 },
      headStyles: { fillColor: [20, 20, 22] },
    });
    const y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 70;
    doc.setFontSize(9);
    doc.text(`Total: ${formatCurrencyBRL(order.totalCents)}`, 6, y + 8);
    doc.text(`Pago: ${formatCurrencyBRL(order.paidCents)}`, 6, y + 13);
    if ((order.refundedCents || 0) > 0) {
      doc.text(`Estornado: ${formatCurrencyBRL(order.refundedCents || 0)}`, 6, y + 18);
    }
    doc.save(`comprovante-${order.code}.pdf`);
  };

  const enabledMethods = PAYMENT_METHODS.filter((m) => financeConfig.enabledPaymentMethods[m]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(['all', 'open', 'in_progress', 'awaiting_payment', 'partial', 'paid', 'canceled', 'refunded'] as const).map(
            (st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilterStatus(st)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                  filterStatus === st
                    ? 'bg-[#141416] dark:bg-white text-white dark:text-[#141416]'
                    : 'bg-black/5 dark:bg-white/5 text-[#646675] dark:text-[#9C9FB0] hover:text-[#141416]'
                }`}
              >
                {st === 'all' ? `Todas (${orders.length})` : ORDER_STATUS_LABELS[st]}
              </button>
            ),
          )}
        </div>
        <button
          type="button"
          onClick={() => setNewOrderOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6] cursor-pointer"
        >
          <Plus className="h-4 w-4" /> Abrir comanda
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="korte-surface rounded-3xl p-12 text-center space-y-2">
          <ShoppingBag className="h-8 w-8 mx-auto text-[#646675] opacity-60" />
          <p className="text-sm font-medium text-[#141416] dark:text-[#F3F4F8]">
            Nenhuma comanda encontrada neste filtro.
          </p>
          <p className="text-xs text-[#646675]">
            Inicie um atendimento na agenda ou abra uma comanda manualmente.
          </p>
        </div>
      ) : (
        <div className="korte-surface rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[740px] text-sm">
              <thead>
                <tr className="border-b border-black/8 dark:border-white/8 text-[11px] font-semibold uppercase tracking-wider text-[#646675] dark:text-[#9C9FB0]">
                  <th className="px-6 py-3">Código</th>
                  <th className="px-4 py-3">Cliente</th>
                  <th className="px-4 py-3">Profissional</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Pago</th>
                  <th className="px-6 py-3 text-right">Saldo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/8 dark:divide-white/8">
                {filtered.map((o) => (
                  <tr
                    key={o.id}
                    onClick={() => syncSelected(o)}
                    className="cursor-pointer hover:bg-black/3 dark:hover:bg-white/5 transition-colors"
                  >
                    <td className="px-6 py-3.5 font-semibold tabular-nums">
                      {o.code}
                      <span className="ml-2 text-[10px] uppercase text-[#646675]">
                        {o.type === 'pos' ? 'PDV' : 'Comanda'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">{o.clientName}</td>
                    <td className="px-4 py-3.5 text-xs text-[#646675] dark:text-[#9C9FB0]">
                      {o.professionalName || '—'}
                    </td>
                    <td className="px-4 py-3.5 text-xs font-semibold">
                      <span
                        className={
                          o.status === 'paid'
                            ? 'text-[#11845B]'
                            : o.status === 'canceled' || o.status === 'refunded'
                              ? 'text-[#C9363B]'
                              : 'text-[#6842FF]'
                        }
                      >
                        {ORDER_STATUS_LABELS[o.status]}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right tabular-nums font-medium">
                      {formatCurrencyBRL(o.totalCents)}
                    </td>
                    <td className="px-4 py-3.5 text-right tabular-nums text-[#11845B]">
                      {formatCurrencyBRL(o.paidCents)}
                    </td>
                    <td className="px-6 py-3.5 text-right tabular-nums font-semibold">
                      {formatCurrencyBRL(o.balanceCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Order Modal */}
      {newOrderOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleCreateOrder(e)} className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Nova comanda</h3>
            <div>
              <label className="block text-xs font-semibold mb-1">Cliente cadastrado (opcional)</label>
              <select
                value={newClientId}
                onChange={(e) => setNewClientId(e.target.value)}
                className="korte-input w-full rounded-xl px-3 py-2.5 text-sm"
              >
                <option value="">Cliente avulso</option>
                {clients.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name} ({c.whatsapp})
                  </option>
                ))}
              </select>
            </div>
            {!newClientId && (
              <div>
                <label className="block text-xs font-semibold mb-1">Nome do cliente avulso</label>
                <input
                  type="text"
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="Cliente avulso"
                  className="korte-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold mb-1">Profissional responsável</label>
              <select
                value={newProfId}
                onChange={(e) => setNewProfId(e.target.value)}
                className="korte-input w-full rounded-xl px-3 py-2.5 text-sm"
              >
                <option value="">Definir por item</option>
                {professionals
                  .filter((p) => p.isActive)
                  .map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {getProfessionalDisplayName(p)}
                    </option>
                  ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setNewOrderOpen(false)} className="px-4 py-2 text-xs font-semibold text-[#646675]">
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold">
                Abrir comanda
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Selected Order Drawer */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex justify-end">
          <div className="korte-surface w-full max-w-xl h-full overflow-y-auto p-6 space-y-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-xl font-bold tabular-nums">
                  {selectedOrder.code} — {ORDER_STATUS_LABELS[selectedOrder.status]}
                </h3>
                <p className="text-xs text-[#646675] mt-0.5">
                  {selectedOrder.clientName} · Data efetiva: {selectedOrder.effectiveDate}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handlePrintReceipt(selectedOrder)}
                  className="p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10"
                  title="Imprimir comprovante"
                >
                  <Printer className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  className="p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10"
                  aria-label="Fechar comanda"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Items */}
            <div className="space-y-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#646675]">Itens</h4>
              {selectedOrder.items.length === 0 ? (
                <p className="text-xs text-[#646675]">Nenhum item adicionado ainda.</p>
              ) : (
                <div className="divide-y divide-black/8 dark:divide-white/8 border-y border-black/8 dark:border-white/8">
                  {selectedOrder.items.map((it) => (
                    <div key={it.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                      <div className="min-w-0">
                        <p className="font-medium truncate">
                          {it.quantity}x {it.descriptionSnapshot}
                          {it.returnedQuantity > 0 && (
                            <span className="ml-2 text-[10px] font-bold text-[#C9363B]">
                              ({it.returnedQuantity} dev.)
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-[#646675]">
                          {it.itemType === 'product' ? 'Produto' : 'Serviço'}
                          {it.professionalName ? ` · ${it.professionalName}` : ''} · Comissão:{' '}
                          {formatCurrencyBRL(it.commissionCents)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="tabular-nums font-semibold">{formatCurrencyBRL(it.totalCents)}</span>
                        {selectedOrder.status !== 'paid' &&
                          selectedOrder.status !== 'canceled' &&
                          selectedOrder.status !== 'refunded' && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveItem(it.id)}
                              className="p-1 text-[#C9363B] hover:bg-[#C9363B]/10 rounded-lg"
                              title="Remover item"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {selectedOrder.status !== 'paid' &&
                selectedOrder.status !== 'canceled' &&
                selectedOrder.status !== 'refunded' && (
                  <div className="grid grid-cols-12 gap-2 pt-2">
                    <select
                      value={itemType}
                      onChange={(e) => {
                        setItemType(e.target.value as 'service' | 'product');
                        setItemRefId('');
                      }}
                      className="korte-input col-span-3 rounded-xl px-2 py-2 text-xs"
                    >
                      <option value="service">Serviço</option>
                      <option value="product">Produto</option>
                    </select>
                    <select
                      value={itemRefId}
                      onChange={(e) => setItemRefId(e.target.value)}
                      className="korte-input col-span-5 rounded-xl px-2 py-2 text-xs"
                    >
                      <option value="">Selecionar...</option>
                      {itemType === 'service'
                        ? services
                            .filter((s) => s.isActive)
                            .map((s) => (
                              <option key={s.id} value={String(s.id)}>
                                {s.name} ({formatCurrencyBRL(s.priceCents)})
                              </option>
                            ))
                        : products
                            .filter((p) => p.isActive)
                            .map((p) => (
                              <option key={p.id} value={String(p.id)}>
                                {p.name} ({p.stockQuantity} un.)
                              </option>
                            ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      value={itemQty}
                      onChange={(e) => setItemQty(e.target.value)}
                      className="korte-input col-span-2 rounded-xl px-2 py-2 text-xs text-center tabular-nums"
                    />
                    <button
                      type="button"
                      disabled={busy || !itemRefId}
                      onClick={() => void handleAddItem()}
                      className="col-span-2 rounded-xl bg-[#6842FF] text-white text-xs font-semibold disabled:opacity-50"
                    >
                      + Add
                    </button>
                    <select
                      value={itemProfId}
                      onChange={(e) => setItemProfId(e.target.value)}
                      className="korte-input col-span-12 rounded-xl px-2.5 py-1.5 text-xs"
                    >
                      <option value="">Profissional padrão da comanda</option>
                      {professionals
                        .filter((p) => p.isActive)
                        .map((p) => (
                          <option key={p.id} value={String(p.id)}>
                            {getProfessionalDisplayName(p)}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
            </div>

            {/* Discount editor (DEF-006) */}
            {selectedOrder.status !== 'paid' &&
              selectedOrder.status !== 'canceled' &&
              selectedOrder.status !== 'refunded' &&
              selectedOrder.subtotalCents > 0 &&
              discountEval && (
                <div className="rounded-2xl border border-black/8 dark:border-white/10 p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold inline-flex items-center gap-1.5">
                      <Percent className="h-3.5 w-3.5 text-[#6842FF]" /> Desconto na comanda
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0,00"
                        value={discountInput}
                        onChange={(e) => setDiscountInput(e.target.value)}
                        className="korte-input w-24 rounded-lg px-2 py-1 text-right tabular-nums text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy || !discountEval.ok}
                        onClick={() => void handleApplyDiscount()}
                        className="px-3 py-1 rounded-lg bg-[#141416] dark:bg-[#6842FF] text-white text-xs font-semibold disabled:opacity-45 cursor-pointer"
                      >
                        Aplicar
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-[#646675]">{discountEval.helperText}</p>
                  {parseBRL(discountInput) > discountEval.maxAllowedCents && (
                    <div className="rounded-xl bg-[#C9363B]/8 border border-[#C9363B]/30 p-2.5 space-y-2">
                      <p className="text-[#C9363B] font-semibold flex items-start gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>{discountEval.errorMessage || 'Autorização excepcional ativa.'}</span>
                      </p>
                      {financeConfig.allowExceptionalDiscounts && !discountEval.exceedsExceptionalLimit && (
                        <>
                          <label className="flex items-center gap-2 font-semibold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={exceptionalApproved}
                              onChange={(e) => setExceptionalApproved(e.target.checked)}
                              className="accent-[#6842FF]"
                            />
                            Autorizar exceção gerencial
                          </label>
                          {exceptionalApproved && (
                            <input
                              type="text"
                              value={exceptionalReason}
                              onChange={(e) => setExceptionalReason(e.target.value)}
                              placeholder="Justificativa obrigatória (mín. 5 caracteres)"
                              className="korte-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                            />
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

            {/* Totals */}
            <div className="rounded-2xl bg-black/4 dark:bg-white/5 p-4 space-y-1.5 text-sm">
              <div className="flex justify-between text-xs text-[#646675]">
                <span>Subtotal</span>
                <span className="tabular-nums">{formatCurrencyBRL(selectedOrder.subtotalCents)}</span>
              </div>
              {selectedOrder.discountCents > 0 && (
                <div className="flex justify-between text-xs text-[#C9363B]">
                  <span>
                    Desconto
                    {selectedOrder.discountApprovedByName
                      ? ` (autorizado por ${selectedOrder.discountApprovedByName})`
                      : ''}
                  </span>
                  <span className="tabular-nums">-{formatCurrencyBRL(selectedOrder.discountCents)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-base pt-1 border-t border-black/8 dark:border-white/8">
                <span>Total</span>
                <span className="tabular-nums">{formatCurrencyBRL(selectedOrder.totalCents)}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span>Pago / Saldo restante</span>
                <span className="tabular-nums font-semibold">
                  {formatCurrencyBRL(selectedOrder.paidCents)} / {formatCurrencyBRL(selectedOrder.balanceCents)}
                </span>
              </div>
              {(selectedOrder.refundedCents || 0) > 0 && (
                <div className="flex justify-between text-xs font-semibold text-[#C9363B]">
                  <span>Total estornado / devolvido</span>
                  <span className="tabular-nums">{formatCurrencyBRL(selectedOrder.refundedCents || 0)}</span>
                </div>
              )}
            </div>

            {/* Existing Payments */}
            {selectedOrder.payments.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#646675]">
                  Pagamentos registrados
                </h4>
                <div className="space-y-1.5">
                  {selectedOrder.payments.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between text-xs rounded-xl border border-black/8 dark:border-white/10 px-3 py-2"
                    >
                      <span>
                        <strong>{PAYMENT_METHOD_LABELS[p.method]}</strong>
                        {p.installments > 1 ? ` ${p.installments}x` : ''}
                        {p.feeCents > 0 ? ` · Taxa ${formatCurrencyBRL(p.feeCents)}` : ''}
                        {p.changeCents > 0 ? ` · Troco ${formatCurrencyBRL(p.changeCents)}` : ''}
                        {p.status === 'refunded' ? ' · ESTORNADO' : ''}
                      </span>
                      <span className="tabular-nums font-semibold">{formatCurrencyBRL(p.amountCents)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Split payment form (DEF-007 enforced) */}
            {selectedOrder.balanceCents > 0 &&
              selectedOrder.status !== 'canceled' &&
              selectedOrder.status !== 'refunded' && (
                <div className="space-y-3 pt-2 border-t border-black/8 dark:border-white/8">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#646675]">
                      Receber pagamento
                    </h4>
                    <button
                      type="button"
                      onClick={() =>
                        setPayLines((prev) => [
                          ...prev,
                          { method: 'cash', amount: '', tendered: '', installments: '1' },
                        ])
                      }
                      className="text-xs font-semibold text-[#6842FF] hover:underline cursor-pointer"
                    >
                      + Dividir meio
                    </button>
                  </div>
                  {payLines.map((line, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                      <select
                        value={line.method}
                        onChange={(e) =>
                          setPayLines((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, method: e.target.value as PaymentMethod } : x)),
                          )
                        }
                        className="korte-input col-span-5 rounded-xl px-2 py-2 text-xs"
                      >
                        {enabledMethods.map((m) => (
                          <option key={m} value={m}>
                            {PAYMENT_METHOD_LABELS[m]}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="Valor R$"
                        value={line.amount}
                        onChange={(e) =>
                          setPayLines((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, amount: e.target.value } : x)),
                          )
                        }
                        className="korte-input col-span-4 rounded-xl px-2.5 py-2 text-xs tabular-nums"
                      />
                      {line.method === 'cash' ? (
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="Recebido R$"
                          value={line.tendered}
                          onChange={(e) =>
                            setPayLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, tendered: e.target.value } : x)),
                            )
                          }
                          className="korte-input col-span-3 rounded-xl px-2 py-2 text-xs tabular-nums"
                        />
                      ) : line.method === 'credit' ? (
                        <input
                          type="number"
                          min={1}
                          max={12}
                          value={line.installments}
                          onChange={(e) =>
                            setPayLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, installments: e.target.value } : x)),
                            )
                          }
                          className="korte-input col-span-3 rounded-xl px-2 py-2 text-xs tabular-nums text-center"
                          title="Parcelas"
                        />
                      ) : (
                        <div className="col-span-3" />
                      )}
                    </div>
                  ))}

                  <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.04] p-2.5 space-y-2 text-xs">
                    <label className="flex items-center gap-2 font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowPartial}
                        onChange={(e) => setAllowPartial(e.target.checked)}
                        className="accent-[#6842FF]"
                      />
                      Autorizar recebimento parcial (gera saldo pendente em Contas a receber)
                    </label>
                    {allowPartial && (
                      <input
                        type="date"
                        aria-label="Vencimento do saldo parcial"
                        value={partialDueDate}
                        onChange={(e) => setPartialDueDate(e.target.value)}
                        className="korte-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                      />
                    )}
                  </div>

                  {cashLineErrors.length > 0 && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[#C9363B]/40 bg-[#C9363B]/10 px-3 py-2 text-xs font-semibold text-[#C9363B] dark:text-[#F87171]"
                    >
                      {cashLineErrors[0]}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={busy || cashLineErrors.length > 0}
                    onClick={() => void handleRecordPayments()}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-[#11845B] text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <CreditCard className="h-4 w-4" /> Confirmar recebimento
                  </button>
                </div>
              )}

            {/* Cancel / Refund Actions */}
            <div className="flex flex-wrap gap-2 pt-3 border-t border-black/8 dark:border-white/8">
              {selectedOrder.paidCents === 0 &&
                selectedOrder.status !== 'canceled' &&
                selectedOrder.status !== 'refunded' && (
                  <button
                    type="button"
                    onClick={() => setCancelModal(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#C9363B]/30 text-[#C9363B] text-xs font-semibold hover:bg-[#C9363B]/5 cursor-pointer"
                  >
                    <Ban className="h-3.5 w-3.5" /> Cancelar comanda
                  </button>
                )}
              {selectedOrder.paidCents > 0 && selectedOrder.status !== 'refunded' && (
                <button
                  type="button"
                  onClick={() => {
                    setRefundType('full_return');
                    setRefundModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#C9363B]/30 text-[#C9363B] text-xs font-semibold hover:bg-[#C9363B]/5 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Estornar / Devolver
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cancel Modal */}
      {cancelModal && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
          <div className="korte-surface w-full max-w-sm rounded-3xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold">Cancelar comanda</h3>
            <textarea
              rows={2}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Informe o motivo obrigatório"
              className="korte-input w-full rounded-xl px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelModal(false)} className="px-3 py-2 text-xs font-semibold text-[#646675]">
                Voltar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCancelOrder()}
                className="px-4 py-2 rounded-xl bg-[#C9363B] text-white text-xs font-semibold"
              >
                Confirmar cancelamento
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Refund Modal (DEF-012) */}
      {refundModal && selectedOrder && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
          <div className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="font-display text-base font-bold">Estorno e devolução</h3>

            <div className="space-y-1.5 text-xs">
              <label className="block font-semibold">Tipo de operação</label>
              <select
                value={refundType}
                onChange={(e) =>
                  setRefundType(e.target.value as 'full_return' | 'payment_only' | 'partial_return')
                }
                className="korte-input w-full rounded-xl px-3 py-2 text-xs"
              >
                <option value="full_return">
                  Devolução integral (zera pago/saldo e encerra como Estornada)
                </option>
                <option value="payment_only">
                  Estorno apenas de pagamento (reabre saldo em aberto)
                </option>
                <option value="partial_return">
                  Devolução / estorno parcial de itens
                </option>
              </select>
            </div>

            {refundType === 'payment_only' && (
              <div className="space-y-1.5 text-xs">
                <p className="font-semibold">Pagamentos a estornar</p>
                {selectedOrder.payments
                  .filter((p) => p.status === 'active')
                  .map((p) => (
                    <label key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-black/10 dark:border-white/10 px-3 py-2 cursor-pointer">
                      <span className="inline-flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedRefundPayIds.includes(p.id)}
                          onChange={(e) =>
                            setSelectedRefundPayIds((prev) =>
                              e.target.checked ? [...prev, p.id] : prev.filter((x) => x !== p.id),
                            )
                          }
                          className="accent-[#6842FF]"
                        />
                        {PAYMENT_METHOD_LABELS[p.method]}
                      </span>
                      <span className="tabular-nums font-semibold">{formatCurrencyBRL(p.amountCents)}</span>
                    </label>
                  ))}
              </div>
            )}

            {refundType === 'partial_return' && (
              <div className="space-y-1.5 text-xs">
                <p className="font-semibold">Quantidade a devolver por item</p>
                {selectedOrder.items.map((it) => {
                  const avail = Math.max(0, it.quantity - (it.returnedQuantity || 0));
                  return (
                    <div
                      key={it.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-black/10 dark:border-white/10 px-3 py-2"
                    >
                      <span className="truncate">
                        {it.descriptionSnapshot} (disp. {avail})
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={avail}
                        value={partialReturnQty[it.id] ?? 0}
                        onChange={(e) =>
                          setPartialReturnQty((prev) => ({
                            ...prev,
                            [it.id]: Math.max(0, Math.min(avail, Number(e.target.value) || 0)),
                          }))
                        }
                        className="korte-input w-16 rounded-lg px-2 py-1 text-center tabular-nums"
                      />
                    </div>
                  );
                })}
              </div>
            )}

            <textarea
              rows={2}
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="Justificativa obrigatória do estorno (mín. 5 caracteres)"
              className="korte-input w-full rounded-xl px-3 py-2 text-sm"
            />

            {refundType !== 'payment_only' && (
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={resaleCondition}
                  onChange={(e) => setResaleCondition(e.target.checked)}
                  className="accent-[#6842FF]"
                />
                Produto devolvido em condição de revenda (retornar ao estoque uma única vez)
              </label>
            )}

            {selectedOrder.clientId && (
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={returnToStoreCredit}
                  onChange={(e) => setReturnToStoreCredit(e.target.checked)}
                  className="accent-[#6842FF]"
                />
                Estornar valor como crédito em loja para o cliente
              </label>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRefundModal(false)} className="px-3 py-2 text-xs font-semibold text-[#646675]">
                Voltar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRefundOrder()}
                className="px-4 py-2 rounded-xl bg-[#C9363B] text-white text-xs font-semibold cursor-pointer"
              >
                Confirmar estorno
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
