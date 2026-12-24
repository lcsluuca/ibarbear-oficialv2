import { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  ArrowRight,
  Sparkles,
  Wallet,
  CreditCard,
  Receipt,
  CheckCircle2,
  X,
} from 'lucide-react';
import { formatCurrencyBRL } from '../../../utils/scheduling.ts';
import {
  comparePeriodMetrics,
  computeUnifiedKpis,
  PAYMENT_METHOD_LABELS,
  type DreReport,
  type FinancialInsight,
  type UnifiedKpisReport,
} from '../../../utils/erpFinance.ts';
import { buildRevenueSeries, resolveDateRange, type PeriodPreset } from '../../../utils/finance.ts';
import type {
  Appointment,
  FinanceSection,
  FinancialEntry,
  OrderRecord,
  PaymentMethod,
} from '../../../types/index.ts';

interface FinanceOverviewTabProps {
  dre: DreReport;
  unifiedKpis?: UnifiedKpisReport;
  insights: FinancialInsight[];
  orders: OrderRecord[];
  entries: FinancialEntry[];
  appointments: Appointment[];
  openCashBalanceCents: number;
  unsettledCents: number;
  period: PeriodPreset;
  customStart: string;
  customEnd: string;
  isDark: boolean;
  onNavigateSection: (section: FinanceSection) => void;
}

const CHART_COLORS = ['#6842FF', '#11845B', '#3B82F6', '#F59E0B', '#EC4899', '#64748B', '#0EA5E9', '#94A3B8'];

export function FinanceOverviewTab({
  dre,
  unifiedKpis,
  insights,
  orders,
  entries,
  appointments,
  openCashBalanceCents,
  unsettledCents,
  period,
  customStart,
  customEnd,
  isDark,
  onNavigateSection,
}: FinanceOverviewTabProps) {
  const [drilldown, setDrilldown] = useState<{ title: string; subtitle: string; rows: { label: string; value: string }[] } | null>(null);

  const range = useMemo(
    () => resolveDateRange(period, new Date(), customStart, customEnd),
    [period, customStart, customEnd],
  );

  const kpisReport = useMemo(
    () =>
      unifiedKpis ??
      computeUnifiedKpis({
        orders,
        appointments,
        entries,
        startDate: dre.startDate,
        endDate: dre.endDate,
      }),
    [unifiedKpis, orders, appointments, entries, dre.startDate, dre.endDate],
  );

  const prevKpis = useMemo(
    () =>
      computeUnifiedKpis({
        orders,
        appointments,
        entries,
        startDate: range.prevStart,
        endDate: range.prevEnd,
      }),
    [orders, appointments, entries, range.prevStart, range.prevEnd],
  );

  const revDelta = comparePeriodMetrics(kpisReport.netRevenueCents, prevKpis.netRevenueCents);

  const series = useMemo(() => buildRevenueSeries(appointments, range), [appointments, range]);

  const openPayablesCents = useMemo(
    () =>
      entries
        .filter((e) => e.kind === 'payable' && (e.status === 'pending' || e.status === 'partial' || e.status === 'overdue'))
        .reduce((a, e) => a + Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents - e.paidAmountCents), 0),
    [entries],
  );

  const openReceivablesCents = kpisReport.pendingCents;

  const overduePayablesCount = useMemo(
    () => entries.filter((e) => e.kind === 'payable' && e.status === 'overdue').length,
    [entries],
  );

  const activeOrdersInRange = useMemo(
    () =>
      orders.filter(
        (o) =>
          (o.status === 'paid' || o.status === 'partial') &&
          o.totalCents > 0 &&
          o.items.length > 0 &&
          o.effectiveDate >= dre.startDate &&
          o.effectiveDate <= dre.endDate,
      ),
    [orders, dre.startDate, dre.endDate],
  );

  const avgTicketCents =
    kpisReport.completedSalesCount > 0
      ? kpisReport.avgSaleTicketCents
      : kpisReport.avgAppointmentTicketCents;

  const paymentData = useMemo(() => {
    const map = new Map<PaymentMethod, number>();
    for (const o of activeOrdersInRange) {
      for (const p of o.payments) {
        if (p.status === 'refunded') continue;
        map.set(p.method, (map.get(p.method) ?? 0) + p.amountCents);
      }
    }
    if (map.size === 0) {
      for (const a of appointments) {
        if (a.status !== 'completed') continue;
        const eff = a.effectiveDate || a.date;
        if (eff < dre.startDate || eff > dre.endDate) continue;
        map.set(a.paymentMethod, (map.get(a.paymentMethod) ?? 0) + a.priceCentsSnapshot);
      }
    }
    return [...map.entries()]
      .map(([method, cents]) => ({
        name: PAYMENT_METHOD_LABELS[method] || method,
        value: Number((cents / 100).toFixed(2)),
        cents,
      }))
      .sort((a, b) => b.cents - a.cents);
  }, [activeOrdersInRange, appointments, dre.startDate, dre.endDate]);

  const revSplitData = [
    { name: 'Serviços', valor: Number((dre.serviceRevenueCents / 100).toFixed(2)) },
    { name: 'Produtos', valor: Number((dre.productRevenueCents / 100).toFixed(2)) },
    { name: 'Despesas', valor: Number(((dre.operationalExpensesCents + dre.otherExpensesCents) / 100).toFixed(2)) },
    { name: 'Comissões', valor: Number((dre.commissionsCents / 100).toFixed(2)) },
    { name: 'Taxas', valor: Number((dre.cardFeesCents / 100).toFixed(2)) },
  ];

  const gridStroke = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(20,20,22,0.07)';
  const axisTick = isDark ? '#9C9FB0' : '#646675';

  const kpis = [
    {
      label: 'Receita líquida',
      value: formatCurrencyBRL(dre.netRevenueCents),
      meta: revDelta.label,
      positive: revDelta.percent === null ? null : revDelta.percent >= 0,
      onClick: () =>
        setDrilldown({
          title: 'Composição da receita líquida',
          subtitle: `${dre.startDate} a ${dre.endDate}`,
          rows: [
            { label: 'Serviços', value: formatCurrencyBRL(dre.serviceRevenueCents) },
            { label: 'Produtos', value: formatCurrencyBRL(dre.productRevenueCents) },
            { label: '(-) Descontos', value: formatCurrencyBRL(-dre.discountsCents) },
            { label: '(-) Devoluções e estornos', value: formatCurrencyBRL(-dre.refundsCents) },
          ],
        }),
    },
    {
      label: 'Resultado líquido (Lucro)',
      value: formatCurrencyBRL(dre.netResultCents),
      meta: `Margem ${dre.netMarginPercent}%`,
      positive: dre.netResultCents >= 0,
      onClick: () => onNavigateSection('relatorios'),
    },
    {
      label: 'Saldo em caixa aberto',
      value: formatCurrencyBRL(openCashBalanceCents),
      meta: unsettledCents > 0 ? `${formatCurrencyBRL(unsettledCents)} a compensar` : 'Pronto para operação',
      positive: true,
      onClick: () => onNavigateSection('caixa'),
    },
    {
      label: 'Contas a pagar em aberto',
      value: formatCurrencyBRL(openPayablesCents),
      meta: overduePayablesCount > 0 ? `${overduePayablesCount} vencida(s)` : 'Em dia',
      positive: overduePayablesCount === 0,
      onClick: () => onNavigateSection('contas-pagar'),
    },
    {
      label: 'Contas a receber',
      value: formatCurrencyBRL(openReceivablesCents),
      meta: 'Cartões e saldos em aberto',
      positive: true,
      onClick: () => onNavigateSection('contas-receber'),
    },
    {
      label: 'Ticket médio',
      value: formatCurrencyBRL(avgTicketCents),
      meta: kpisReport.emptySalesMessage ?? `${kpisReport.completedSalesCount} venda(s) concluída(s)`,
      positive: null,
      onClick: () => onNavigateSection('comandas'),
    },
    {
      label: 'Comissões do período',
      value: formatCurrencyBRL(dre.commissionsCents),
      meta: 'Serviços e produtos',
      positive: null,
      onClick: () => onNavigateSection('comissoes'),
    },
    {
      label: 'Taxas de cartão e gateway',
      value: formatCurrencyBRL(dre.cardFeesCents),
      meta: 'Conforme regras de adquirente',
      positive: null,
      onClick: () => onNavigateSection('configuracoes'),
    },
  ];

  return (
    <div className="space-y-8">
      {/* KPI Banking Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={k.onClick}
            className="korte-surface rounded-2xl p-5 text-left hover:border-[#6842FF]/40 transition-colors group"
          >
            <p className="text-xs font-medium text-[#646675] dark:text-[#9C9FB0] flex items-center justify-between gap-2">
              <span>{k.label}</span>
              <ArrowRight className="h-3.5 w-3.5 opacity-0 group-hover:opacity-100 transition-opacity text-[#6842FF]" />
            </p>
            <p className="mt-2 font-display text-2xl font-bold tracking-tight tabular-nums text-[#141416] dark:text-[#F3F4F8]">
              {k.value}
            </p>
            <p className="mt-1.5 text-xs font-medium inline-flex items-center gap-1 tabular-nums">
              {k.positive === true && <TrendingUp className="h-3.5 w-3.5 text-[#11845B]" />}
              {k.positive === false && <TrendingDown className="h-3.5 w-3.5 text-[#C9363B]" />}
              <span
                className={
                  k.positive === true
                    ? 'text-[#11845B] dark:text-[#34D399]'
                    : k.positive === false
                      ? 'text-[#C9363B] dark:text-[#F87171]'
                      : 'text-[#646675] dark:text-[#9C9FB0]'
                }
              >
                {k.meta}
              </span>
            </p>
          </button>
        ))}
      </div>

      {/* Quick Actions Strip */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => onNavigateSection('pdv')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#6842FF] text-white text-xs font-semibold hover:bg-[#5734E6] transition-colors"
        >
          <CreditCard className="h-4 w-4" />
          Nova venda no PDV
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('comandas')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#141416] dark:bg-white text-white dark:text-[#141416] text-xs font-semibold hover:opacity-90 transition-opacity"
        >
          <Receipt className="h-4 w-4" />
          Gerenciar comandas
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('caixa')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-black/12 dark:border-white/15 text-[#141416] dark:text-[#F3F4F8] text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
        >
          <Wallet className="h-4 w-4" />
          Operar caixa
        </button>
      </div>

      {/* IBarbear Intelligence Financial Panel */}
      <section className="korte-surface rounded-3xl p-6">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <span className="h-9 w-9 rounded-xl bg-[#EAE5FF] dark:bg-[#6842FF]/20 text-[#6842FF] dark:text-[#A99BFF] flex items-center justify-center">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold text-[#141416] dark:text-[#F3F4F8]">
                IBarbear Intelligence — Diagnóstico financeiro
              </h2>
              <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">
                Leitura baseada exclusivamente em registros reais da barbearia.
              </p>
            </div>
          </div>
        </div>

        {insights.length === 0 ? (
          <div className="flex items-center gap-3 py-4 text-sm text-[#646675] dark:text-[#9C9FB0]">
            <CheckCircle2 className="h-5 w-5 text-[#11845B] shrink-0" />
            <span>
              Sem alertas críticos neste período. Continue registrando comandas, despesas e recebimentos para acompanhar indicadores automáticos.
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {insights.map((ins) => (
              <div
                key={ins.id}
                className="rounded-2xl border border-black/8 dark:border-white/10 p-4 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-sm font-semibold text-[#141416] dark:text-[#F3F4F8] flex items-center gap-2">
                      {ins.tone === 'danger' && <AlertTriangle className="h-4 w-4 text-[#C9363B] shrink-0" />}
                      {ins.title}
                    </p>
                    <span className="text-xs font-bold tabular-nums text-[#6842FF] dark:text-[#A99BFF] shrink-0">
                      {ins.metric}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-[#646675] dark:text-[#9C9FB0] leading-relaxed">
                    {ins.explanation}
                  </p>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#646675] dark:text-[#9C9FB0]">
                  <span>Período: {ins.periodLabel}</span>
                  <button
                    type="button"
                    onClick={() => onNavigateSection(ins.targetSection)}
                    className="font-semibold text-[#6842FF] dark:text-[#A99BFF] hover:underline inline-flex items-center gap-1"
                  >
                    {ins.actionLabel}
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Interactive Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-8 korte-surface rounded-3xl p-6">
          <h3 className="font-display text-base font-bold text-[#141416] dark:text-[#F3F4F8]">
            Evolução de agendamentos e faturamento
          </h3>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mb-5">
            Concluído, previsto e comparativo com o período imediatamente anterior.
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 8, right: 12, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="ibRevGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6842FF" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#6842FF" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                <XAxis dataKey="label" tick={{ fill: axisTick, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={16} />
                <YAxis tick={{ fill: axisTick, fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => `R$${v}`} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#141416',
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: '12px',
                    color: '#fff',
                    fontSize: '12px',
                  }}
                  formatter={(v: unknown, name: unknown) => [
                    Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
                    name === 'concluido' ? 'Concluído' : name === 'previsto' ? 'Previsto' : 'Anterior',
                  ]}
                />
                <Area type="monotone" dataKey="anterior" stroke="#9C9FB0" strokeWidth={1.5} strokeDasharray="4 4" fill="none" />
                <Area type="monotone" dataKey="previsto" stroke="#A99BFF" strokeWidth={1.75} fill="none" />
                <Area type="monotone" dataKey="concluido" stroke="#6842FF" strokeWidth={2.5} fill="url(#ibRevGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="lg:col-span-4 korte-surface rounded-3xl p-6">
          <h3 className="font-display text-base font-bold text-[#141416] dark:text-[#F3F4F8]">
            Meios de pagamento
          </h3>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mb-4">
            Distribuição real no período selecionado.
          </p>
          {paymentData.length === 0 ? (
            <p className="text-sm text-[#646675] dark:text-[#9C9FB0] py-12 text-center">
              Sem recebimentos registrados no período.
            </p>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={paymentData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={78} paddingAngle={2}>
                    {paymentData.map((_, i) => (
                      <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(v: unknown) =>
                      Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                    }
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="mt-3 space-y-1.5">
            {paymentData.slice(0, 5).map((item, i) => (
              <div key={item.name} className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-2 text-[#141416] dark:text-[#F3F4F8]">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
                  {item.name}
                </span>
                <span className="tabular-nums font-semibold text-[#141416] dark:text-[#F3F4F8]">
                  {formatCurrencyBRL(item.cents)}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="lg:col-span-12 korte-surface rounded-3xl p-6">
          <h3 className="font-display text-base font-bold text-[#141416] dark:text-[#F3F4F8]">
            Receitas vs custos e deduções (DRE do período)
          </h3>
          <p className="text-xs text-[#646675] dark:text-[#9C9FB0] mb-5">
            Comparativo rápido entre receitas de serviços/produtos e saídas operacionais.
          </p>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={revSplitData} margin={{ top: 4, right: 12, left: -10, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                <XAxis dataKey="name" tick={{ fill: axisTick, fontSize: 12 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: axisTick, fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => `R$${v}`} />
                <Tooltip
                  formatter={(v: unknown) =>
                    Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                  }
                />
                <Bar dataKey="valor" radius={[8, 8, 0, 0]} fill="#6842FF" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* KPI Drill-down Modal */}
      {drilldown && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="korte-surface w-full max-w-md rounded-3xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#141416] dark:text-[#F3F4F8]">
                  {drilldown.title}
                </h3>
                <p className="text-xs text-[#646675] dark:text-[#9C9FB0]">{drilldown.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setDrilldown(null)}
                aria-label="Fechar detalhamento"
                className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="divide-y divide-black/8 dark:divide-white/8">
              {drilldown.rows.map((r) => (
                <div key={r.label} className="py-3 flex items-center justify-between text-sm">
                  <span className="text-[#646675] dark:text-[#9C9FB0]">{r.label}</span>
                  <span className="font-semibold tabular-nums text-[#141416] dark:text-[#F3F4F8]">
                    {r.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
