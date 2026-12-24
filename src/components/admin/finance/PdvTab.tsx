import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Minus,
  Plus,
  Search,
  ShieldCheck,
  ShoppingCart,
  Trash2,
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

interface PdvTabProps {
  products: ProductItem[];
  services: ServiceItem[];
  professionals: Professional[];
  clients: ClientRecord[];
  financeConfig: FinanceConfig;
  userRole?: TeamRole;
  onRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

interface CartItem {
  key: string;
  itemType: 'service' | 'product';
  refId: number;
  name: string;
  unitPriceCents: number;
  quantity: number;
  maxStock: number | null;
}

function getDefaultTomorrowKey(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function PdvTab({
  products,
  services,
  professionals,
  clients,
  financeConfig,
  userRole = 'owner',
  onRefresh,
  onToast,
}: PdvTabProps) {
  const [search, setSearch] = useState('');
  const [catalogMode, setCatalogMode] = useState<'products' | 'services'>('products');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [clientId, setClientId] = useState('');
  const [profId, setProfId] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [exceptionalApproved, setExceptionalApproved] = useState(false);
  const [exceptionalReason, setExceptionalReason] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('pix');
  const [tenderedInput, setTenderedInput] = useState('');
  const [allowPartial, setAllowPartial] = useState(false);
  const [partialDueDate, setPartialDueDate] = useState(() => getDefaultTomorrowKey());
  const [installments, setInstallments] = useState('1');
  const [busy, setBusy] = useState(false);
  const submitLockRef = useRef(false);

  const parseBRL = (v: string) => {
    const trimmed = v.trim();
    if (!trimmed) return 0;
    const n = Number(trimmed.replace(/\./g, '').replace(',', '.').replace(/[^\d.]/g, ''));
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
  };

  const catalogItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (catalogMode === 'products') {
      return products
        .filter((p) => p.isActive)
        .filter(
          (p) =>
            !q ||
            p.name.toLowerCase().includes(q) ||
            (p.barcode && p.barcode.toLowerCase().includes(q)) ||
            p.category.toLowerCase().includes(q),
        );
    }
    return services
      .filter((s) => s.isActive)
      .filter((s) => !q || s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q));
  }, [catalogMode, products, services, search]);

  const addToCart = (
    itemType: 'product' | 'service',
    id: number,
    name: string,
    priceCents: number,
    stock: number | null,
  ) => {
    if (itemType === 'product' && !financeConfig.allowNegativeStock && stock !== null && stock <= 0) {
      onToast('error', `${name} está sem estoque disponível.`);
      return;
    }
    const key = `${itemType}:${id}`;
    setCart((prev) => {
      const existing = prev.find((x) => x.key === key);
      if (existing) {
        if (
          itemType === 'product' &&
          !financeConfig.allowNegativeStock &&
          stock !== null &&
          existing.quantity + 1 > stock
        ) {
          onToast('error', `Limite de estoque atingido para ${name} (${stock} un.).`);
          return prev;
        }
        return prev.map((x) => (x.key === key ? { ...x, quantity: x.quantity + 1 } : x));
      }
      return [...prev, { key, itemType, refId: id, name, unitPriceCents: priceCents, quantity: 1, maxStock: stock }];
    });
  };

  const subtotalCents = cart.reduce((a, c) => a + c.unitPriceCents * c.quantity, 0);

  // DEF-006: Invalidate any prior exceptional approval whenever cart subtotal changes
  useEffect(() => {
    setExceptionalApproved(false);
    setExceptionalReason('');
  }, [subtotalCents]);

  const rawDiscountCents = parseBRL(discountInput);

  const discountEval = useMemo(
    () =>
      validateDiscountRule({
        subtotalCents,
        orderDiscountCents: rawDiscountCents,
        config: financeConfig,
        callerRole: userRole,
        exceptionalApproved,
        exceptionalReason,
      }),
    [subtotalCents, rawDiscountCents, financeConfig, userRole, exceptionalApproved, exceptionalReason],
  );

  const effectiveDiscountCents = Math.min(subtotalCents, rawDiscountCents);
  const totalCents = Math.max(0, subtotalCents - effectiveDiscountCents);

  // DEF-007: Strictly parse tendered cash with ZERO fallback to totalCents
  const rawTenderedCents = payMethod === 'cash' ? parseBRL(tenderedInput) : totalCents;

  const cashValidation = useMemo(() => {
    if (payMethod !== 'cash') return null;
    return validateCashTender({
      totalDueCents: totalCents,
      tenderedCents: rawTenderedCents,
      allowPartial,
      clientId: clientId ? Number(clientId) : null,
      dueDate: partialDueDate,
    });
  }, [payMethod, totalCents, rawTenderedCents, allowPartial, clientId, partialDueDate]);

  const appliedPaymentCents =
    payMethod === 'cash'
      ? cashValidation?.appliedPaymentCents ?? 0
      : totalCents;
  const changeCents =
    payMethod === 'cash'
      ? cashValidation?.changeCents ?? 0
      : 0;
  const remainingCents =
    payMethod === 'cash'
      ? cashValidation?.remainingBalanceCents ?? totalCents
      : 0;

  const canOfferPartial =
    payMethod === 'cash' &&
    totalCents > 0 &&
    rawTenderedCents > 0 &&
    rawTenderedCents < totalCents;

  useEffect(() => {
    if (!canOfferPartial && allowPartial) {
      setAllowPartial(false);
    }
  }, [canOfferPartial, allowPartial]);

  const canFinalize =
    !busy &&
    cart.length > 0 &&
    discountEval.ok &&
    (payMethod !== 'cash' || Boolean(cashValidation?.ok));

  const handleFinalize = async () => {
    if (submitLockRef.current || busy) return;
    if (cart.length === 0) {
      onToast('error', 'Adicione ao menos um item ao carrinho.');
      return;
    }
    if (!discountEval.ok) {
      onToast('error', discountEval.errorMessage || 'Desconto acima do limite permitido.');
      return;
    }
    if (payMethod === 'cash' && cashValidation && !cashValidation.ok) {
      onToast('error', cashValidation.errorMessage || 'Pagamento em dinheiro insuficiente.');
      return;
    }

    submitLockRef.current = true;
    setBusy(true);
    const correlationId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? `pdv_${crypto.randomUUID()}`
        : `pdv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    try {
      const order = await apiRequest<OrderRecord>('/api/orders', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          type: 'pos',
          clientId: clientId ? Number(clientId) : null,
          professionalId: profId ? Number(profId) : null,
          discountCents: effectiveDiscountCents,
          discountReason: exceptionalReason.trim(),
          exceptionalDiscountApproved: discountEval.requiresException && exceptionalApproved,
          exceptionalDiscountReason: exceptionalReason.trim(),
          correlationId,
          idempotencyKey: `${correlationId}_order`,
          items: cart.map((c) => ({
            itemType: c.itemType,
            productId: c.itemType === 'product' ? c.refId : null,
            serviceId: c.itemType === 'service' ? c.refId : null,
            professionalId: profId ? Number(profId) : null,
            quantity: c.quantity,
          })),
        }),
      });

      await apiRequest(`/api/orders/${order.id}/payments`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          allowPartial: payMethod === 'cash' ? allowPartial : false,
          partialDueDate: payMethod === 'cash' && allowPartial ? partialDueDate : null,
          requireFullSettlement: !(payMethod === 'cash' && allowPartial),
          correlationId,
          payments: [
            {
              method: payMethod,
              amountCents: payMethod === 'cash' ? appliedPaymentCents : totalCents,
              tenderedCents: payMethod === 'cash' ? rawTenderedCents : undefined,
              installments: payMethod === 'credit' ? Math.max(1, Number(installments) || 1) : 1,
              idempotencyKey: `${correlationId}_pay`,
            },
          ],
        }),
      });

      setCart([]);
      setDiscountInput('');
      setExceptionalApproved(false);
      setExceptionalReason('');
      setTenderedInput('');
      setAllowPartial(false);
      setClientId('');
      await onRefresh();
      onToast(
        'success',
        changeCents > 0
          ? `Venda ${order.code} concluída! Troco: ${formatCurrencyBRL(changeCents)}`
          : allowPartial && remainingCents > 0
            ? `Venda parcial ${order.code} registrada! Saldo restante: ${formatCurrencyBRL(remainingCents)}`
            : `Venda ${order.code} concluída com sucesso!`,
      );
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao concluir venda no PDV.');
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const enabledMethods = PAYMENT_METHODS.filter((m) => financeConfig.enabledPaymentMethods[m]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Catalog */}
      <div className="lg:col-span-7 space-y-4">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[#646675] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar produto, serviço ou código de barras"
              className="korte-input w-full rounded-xl pl-9 pr-3 py-2.5 text-sm"
            />
          </div>
          <div className="inline-flex rounded-xl bg-black/5 dark:bg-white/5 p-1">
            <button
              type="button"
              onClick={() => setCatalogMode('products')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                catalogMode === 'products' ? 'bg-white dark:bg-[#141416] shadow-xs' : 'text-[#646675]'
              }`}
            >
              Produtos
            </button>
            <button
              type="button"
              onClick={() => setCatalogMode('services')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                catalogMode === 'services' ? 'bg-white dark:bg-[#141416] shadow-xs' : 'text-[#646675]'
              }`}
            >
              Serviços
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {catalogItems.length === 0 ? (
            <div className="col-span-full korte-surface rounded-2xl p-8 text-center text-sm text-[#646675]">
              Nenhum item encontrado.
            </div>
          ) : catalogMode === 'products' ? (
            (catalogItems as ProductItem[]).map((p) => {
              const outOfStock = p.stockQuantity <= 0 && !financeConfig.allowNegativeStock;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={outOfStock}
                  onClick={() => addToCart('product', p.id, p.name, p.priceCents, p.stockQuantity)}
                  className="korte-surface rounded-2xl p-4 text-left hover:border-[#6842FF]/50 transition-colors disabled:opacity-45 cursor-pointer"
                >
                  <p className="text-[11px] font-medium text-[#646675] truncate">{p.category}</p>
                  <p className="mt-1 text-sm font-semibold text-[#141416] dark:text-[#F3F4F8] line-clamp-2 min-h-[2.5rem]">
                    {p.name}
                  </p>
                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <span className="font-display font-bold text-sm tabular-nums text-[#6842FF]">
                      {formatCurrencyBRL(p.priceCents)}
                    </span>
                    <span
                      className={`text-[11px] tabular-nums ${
                        p.stockQuantity <= p.minStock ? 'text-[#C9363B] font-semibold' : 'text-[#646675]'
                      }`}
                    >
                      {p.stockQuantity} un.
                    </span>
                  </div>
                </button>
              );
            })
          ) : (
            (catalogItems as ServiceItem[]).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => addToCart('service', s.id, s.name, s.priceCents, null)}
                className="korte-surface rounded-2xl p-4 text-left hover:border-[#6842FF]/50 transition-colors cursor-pointer"
              >
                <p className="text-[11px] font-medium text-[#646675] truncate">{s.category}</p>
                <p className="mt-1 text-sm font-semibold text-[#141416] dark:text-[#F3F4F8] line-clamp-2 min-h-[2.5rem]">
                  {s.name}
                </p>
                <div className="mt-3 flex items-baseline justify-between gap-2">
                  <span className="font-display font-bold text-sm tabular-nums text-[#6842FF]">
                    {formatCurrencyBRL(s.priceCents)}
                  </span>
                  <span className="text-[11px] text-[#646675]">{s.durationMinutes}m</span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right Sticky Checkout Cart */}
      <aside className="lg:col-span-5">
        <div className="korte-surface rounded-3xl p-6 space-y-5 sticky top-20">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-bold inline-flex items-center gap-2">
              <ShoppingCart className="h-4 w-4 text-[#6842FF]" /> Carrinho (
              {cart.reduce((a, c) => a + c.quantity, 0)})
            </h3>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={() => setCart([])}
                className="text-xs text-[#C9363B] hover:underline cursor-pointer"
              >
                Limpar
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <select
              aria-label="Cliente da venda"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              className="korte-input rounded-xl px-2.5 py-2 text-xs"
            >
              <option value="">Cliente avulso</option>
              {clients.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Profissional da comissão"
              value={profId}
              onChange={(e) => setProfId(e.target.value)}
              className="korte-input rounded-xl px-2.5 py-2 text-xs"
            >
              <option value="">Profissional (comissão)</option>
              {professionals
                .filter((p) => p.isActive)
                .map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {getProfessionalDisplayName(p)}
                  </option>
                ))}
            </select>
          </div>

          {cart.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#646675]">
              Selecione produtos ou serviços ao lado para iniciar a venda.
            </p>
          ) : (
            <div className="divide-y divide-black/8 dark:divide-white/8 max-h-56 overflow-y-auto">
              {cart.map((c) => (
                <div key={c.key} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{c.name}</p>
                    <p className="text-[#646675] tabular-nums">{formatCurrencyBRL(c.unitPriceCents)} un.</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setCart((prev) =>
                          prev
                            .map((x) => (x.key === c.key ? { ...x, quantity: x.quantity - 1 } : x))
                            .filter((x) => x.quantity > 0),
                        )
                      }
                      className="h-6 w-6 rounded-lg bg-black/5 dark:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center font-bold tabular-nums">{c.quantity}</span>
                    <button
                      type="button"
                      onClick={() => addToCart(c.itemType, c.refId, c.name, c.unitPriceCents, c.maxStock)}
                      className="h-6 w-6 rounded-lg bg-black/5 dark:bg-white/10 flex items-center justify-center cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCart((prev) => prev.filter((x) => x.key !== c.key))}
                      className="p-1 text-[#C9363B] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Discount with real-time limit indicator & DEF-006 exception policy */}
          <div className="space-y-3 pt-3 border-t border-black/8 dark:border-white/8">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-3 text-xs">
                <label htmlFor="pdv-discount-input">Desconto (R$)</label>
                <input
                  id="pdv-discount-input"
                  type="text"
                  inputMode="decimal"
                  placeholder="0,00"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className={`korte-input w-28 rounded-lg px-2 py-1 text-right tabular-nums text-xs ${
                    rawDiscountCents > 0 && !discountEval.ok
                      ? 'border-[#C9363B] text-[#C9363B] focus:ring-[#C9363B]'
                      : ''
                  }`}
                />
              </div>
              {cart.length > 0 && (
                <div className="flex items-center justify-between text-[11px] text-[#646675] dark:text-[#9C9FB0] tabular-nums">
                  <span>{discountEval.helperText}</span>
                  {rawDiscountCents > 0 && (
                    <span>Aplicado: {discountEval.appliedPercent.toFixed(2).replace('.', ',')}%</span>
                  )}
                </div>
              )}
            </div>

            {cart.length > 0 && rawDiscountCents > discountEval.maxAllowedCents && (
              <div className="rounded-2xl border border-[#C9363B]/35 bg-[#C9363B]/8 p-3 space-y-2 text-xs">
                <p className="font-semibold text-[#C9363B] dark:text-[#F87171] flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    {discountEval.errorMessage ||
                      'Desconto excepcional autorizado para este fechamento.'}
                  </span>
                </p>

                {financeConfig.allowExceptionalDiscounts &&
                  !discountEval.exceedsExceptionalLimit &&
                  ((financeConfig.discountApproverRoles ?? ['owner', 'manager']).includes(userRole) ||
                    (userRole === 'owner' && financeConfig.allowOwnerDiscountOverride)) && (
                    <div className="space-y-2 pt-1 border-t border-[#C9363B]/20">
                      <label className="flex items-center gap-2 font-semibold text-[#141416] dark:text-[#F3F4F8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={exceptionalApproved}
                          onChange={(e) => setExceptionalApproved(e.target.checked)}
                          className="accent-[#6842FF]"
                        />
                        <ShieldCheck className="h-3.5 w-3.5 text-[#6842FF]" />
                        Autorizar desconto excepcional (até {discountEval.exceptionalPercent}%)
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
                    </div>
                  )}
              </div>
            )}

            {/* Payment method & cash tender (DEF-007) */}
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Forma de pagamento"
                value={payMethod}
                onChange={(e) => {
                  setPayMethod(e.target.value as PaymentMethod);
                  setAllowPartial(false);
                }}
                className="korte-input rounded-xl px-2.5 py-2 text-xs"
              >
                {enabledMethods.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
              {payMethod === 'cash' ? (
                <input
                  id="pdv-cash-tendered"
                  aria-label="Valor recebido em dinheiro"
                  type="text"
                  inputMode="decimal"
                  placeholder="Recebido R$"
                  value={tenderedInput}
                  onChange={(e) => setTenderedInput(e.target.value)}
                  className={`korte-input rounded-xl px-2.5 py-2 text-xs tabular-nums ${
                    cart.length > 0 && cashValidation && !cashValidation.ok
                      ? 'border-[#C9363B] text-[#C9363B]'
                      : ''
                  }`}
                />
              ) : payMethod === 'credit' ? (
                <select
                  aria-label="Parcelas"
                  value={installments}
                  onChange={(e) => setInstallments(e.target.value)}
                  className="korte-input rounded-xl px-2.5 py-2 text-xs"
                >
                  {[1, 2, 3, 4, 6, 12].map((n) => (
                    <option key={n} value={String(n)}>
                      {n}x
                    </option>
                  ))}
                </select>
              ) : (
                <div />
              )}
            </div>

            {payMethod === 'cash' && cart.length > 0 && (
              <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-3 space-y-1.5 text-xs tabular-nums">
                <div className="flex justify-between text-[#646675]">
                  <span>Dinheiro entregue</span>
                  <span className="font-semibold text-[#141416] dark:text-[#F3F4F8]">
                    {formatCurrencyBRL(rawTenderedCents)}
                  </span>
                </div>
                <div className="flex justify-between text-[#646675]">
                  <span>Valor aplicado</span>
                  <span className="font-semibold text-[#141416] dark:text-[#F3F4F8]">
                    {formatCurrencyBRL(appliedPaymentCents)}
                  </span>
                </div>
                {changeCents > 0 && (
                  <div className="flex justify-between font-semibold text-[#11845B] dark:text-[#34D399]">
                    <span>Troco</span>
                    <span>{formatCurrencyBRL(changeCents)}</span>
                  </div>
                )}
                {remainingCents > 0 && (
                  <div className="flex justify-between font-semibold text-[#C9363B] dark:text-[#F87171]">
                    <span>Saldo restante</span>
                    <span>{formatCurrencyBRL(remainingCents)}</span>
                  </div>
                )}
              </div>
            )}

            {payMethod === 'cash' && cart.length > 0 && canOfferPartial && (
              <div className="rounded-2xl border border-[#F5A524]/35 bg-[#F5A524]/8 p-3 space-y-2 text-xs">
                <label className="flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowPartial}
                    onChange={(e) => setAllowPartial(e.target.checked)}
                    className="accent-[#6842FF]"
                  />
                  Autorizar pagamento parcial (gera conta a receber)
                </label>
                {allowPartial && (
                  <div className="grid grid-cols-1 gap-2 pt-1">
                    <div>
                      <label className="block text-[11px] text-[#646675] mb-0.5">
                        Vencimento do saldo ({formatCurrencyBRL(remainingCents)})
                      </label>
                      <input
                        type="date"
                        value={partialDueDate}
                        onChange={(e) => setPartialDueDate(e.target.value)}
                        className="korte-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {payMethod === 'cash' && cart.length > 0 && cashValidation && !cashValidation.ok && (
              <div
                role="alert"
                className="rounded-2xl border border-[#C9363B]/40 bg-[#C9363B]/10 px-3 py-2.5 text-xs font-semibold text-[#C9363B] dark:text-[#F87171]"
              >
                {cashValidation.errorMessage}
              </div>
            )}

            <div className="flex justify-between items-baseline text-base font-bold pt-2">
              <span>Total</span>
              <span className="font-display text-2xl tabular-nums">{formatCurrencyBRL(totalCents)}</span>
            </div>

            <button
              type="button"
              disabled={!canFinalize}
              onClick={() => void handleFinalize()}
              className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-[#6842FF] text-white text-sm font-semibold hover:bg-[#5734E6] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="h-4 w-4" />
              {busy ? 'Finalizando...' : allowPartial ? 'Registrar pagamento parcial' : 'Finalizar venda'}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
