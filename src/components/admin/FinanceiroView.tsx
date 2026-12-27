import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import {
  LayoutDashboard,
  Wallet,
  ReceiptText,
  ShoppingCart,
  ArrowUpCircle,
  ArrowDownCircle,
  CalendarClock,
  CalendarCheck,
  Percent,
  Target,
  FileBarChart2,
  Settings2,
  RefreshCw,
  BrainCircuit,
  ShieldAlert,
  ShieldCheck,
  FlaskConical,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import {
  resolveFinanceConfig,
  type CashRegisterTotals,
  type DreReport,
  type FinancialInsight,
  type UnifiedKpisReport,
} from '../../utils/erpFinance.ts';
import { resolveDateRange, type PeriodPreset } from '../../utils/finance.ts';
import { FinanceOverviewTab } from './finance/FinanceOverviewTab.tsx';
import { CaixaTab } from './finance/CaixaTab.tsx';
import { ComandasTab } from './finance/ComandasTab.tsx';
import { PdvTab } from './finance/PdvTab.tsx';
import { EntriesTab } from './finance/EntriesTab.tsx';
import { ComissoesTab } from './finance/ComissoesTab.tsx';
import { MetasTab } from './finance/MetasTab.tsx';
import { InteligenciaTab } from './finance/InteligenciaTab.tsx';
import { IntegridadeTab } from './finance/IntegridadeTab.tsx';
import { AuditoriaTab } from './finance/AuditoriaTab.tsx';
import { SandboxTab } from './finance/SandboxTab.tsx';
import { DreReportsTab } from './finance/DreReportsTab.tsx';
import { FinanceSettingsTab } from './finance/FinanceSettingsTab.tsx';
import type {
  Appointment,
  CashRegister,
  ExpenseCategory,
  FinanceConfig,
  FinanceSection,
  FinancialEntry,
  OrderRecord,
  PermissionMatrix,
  TeamRole,
  WorkspacePayload,
} from '../../types/index.ts';

interface FinanceiroViewProps {
  workspace: WorkspacePayload;
  period: PeriodPreset;
  customStart: string;
  customEnd: string;
  isDark: boolean;
  initialSection?: FinanceSection;
  onRefresh: () => Promise<void>;
  onSelectAppointment?: (appt: Appointment) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

interface OverviewResponse {
  role: TeamRole;
  permissions: PermissionMatrix;
  config: FinanceConfig;
  todayKey: string;
  dre: DreReport;
  unifiedKpis?: UnifiedKpisReport;
  insights: FinancialInsight[];
  openCashRegister: CashRegister | null;
  openCashTotals: CashRegisterTotals | null;
  ordersCount: number;
  entriesCount: number;
  categories: ExpenseCategory[];
  orders: OrderRecord[];
  entries: FinancialEntry[];
}

const SECTION_TABS: {
  id: FinanceSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
}[] = [
  { id: 'visao-geral', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'caixa', label: 'Caixa', icon: Wallet },
  { id: 'comandas', label: 'Comandas', icon: ReceiptText },
  { id: 'pdv', label: 'PDV', icon: ShoppingCart },
  { id: 'receitas', label: 'Receitas', icon: ArrowUpCircle },
  { id: 'despesas', label: 'Despesas', icon: ArrowDownCircle },
  { id: 'contas-pagar', label: 'Contas a pagar', icon: CalendarClock },
  { id: 'contas-receber', label: 'Contas a receber', icon: CalendarCheck },
  { id: 'comissoes', label: 'Comissões', icon: Percent },
  { id: 'metas', label: 'Metas', icon: Target },
  { id: 'inteligencia', label: 'Inteligência IA', icon: BrainCircuit },
  { id: 'integridade', label: 'Integridade (40)', icon: ShieldAlert },
  { id: 'auditoria', label: 'Auditoria', icon: ShieldCheck },
  { id: 'sandbox', label: 'Sandbox', icon: FlaskConical },
  { id: 'relatorios', label: 'Relatórios / DRE', icon: FileBarChart2 },
  { id: 'configuracoes', label: 'Configurações', icon: Settings2 },
];

export function FinanceiroView({
  workspace,
  period,
  customStart,
  customEnd,
  isDark,
  initialSection = 'visao-geral',
  onRefresh,
  onToast,
}: FinanceiroViewProps) {
  const { barbershop, professionals, services, products, appointments } = workspace;
  const clients = workspace.clients || [];

  const [section, setSection] = useState<FinanceSection>(initialSection);
  const [regime, setRegime] = useState<'accrual' | 'cash'>('accrual');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<OverviewResponse | null>(null);

  const initialRange = useMemo(
    () => resolveDateRange(period, new Date(), customStart, customEnd),
    [period, customStart, customEnd],
  );
  const [dreStart, setDreStart] = useState(initialRange.start);
  const [dreEnd, setDreEnd] = useState(initialRange.end);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    setDreStart(initialRange.start);
    setDreEnd(initialRange.end);
  }, [initialRange.start, initialRange.end]);

  const activeStart = section === 'relatorios' ? dreStart : initialRange.start;
  const activeEnd = section === 'relatorios' ? dreEnd : initialRange.end;

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        startDate: activeStart,
        endDate: activeEnd,
        regime,
      });
      const res = await apiRequest<OverviewResponse>(`/api/finance/overview?${qs.toString()}`, {
        requireAuth: true,
      });
      setData(res);
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Erro ao carregar módulo financeiro.');
    } finally {
      setLoading(false);
    }
  }, [activeStart, activeEnd, regime, onToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleFullRefresh = useCallback(async () => {
    await Promise.all([onRefresh(), loadOverview()]);
  }, [onRefresh, loadOverview]);

  const financeConfig = useMemo(
    () => data?.config ?? resolveFinanceConfig(barbershop.financeConfigJson),
    [data?.config, barbershop.financeConfigJson],
  );

  const openCashBalanceCents = useMemo(() => {
    if (!data?.openCashTotals) return 0;
    return (
      data.openCashTotals.expectedPhysicalCashCents +
      data.openCashTotals.electronicSettledCents
    );
  }, [data?.openCashTotals]);

  const unsettledCents = useMemo(() => {
    if (!data) return 0;
    return data.orders
      .filter((o) => o.status !== 'canceled' && o.status !== 'refunded')
      .reduce((acc, o) => acc + Math.max(0, o.totalCents - o.paidCents), 0);
  }, [data]);

  const cashIsOpen = Boolean(data?.openCashRegister);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#6842FF] dark:text-[#B5A0FF]">
            iBarbear Studio 4.0.0-beta.9 · Financeiro, Governança & Auditoria
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-[-0.03em] mt-0.5">
            Gestão financeira
          </h1>
          <p className="text-xs sm:text-sm text-[#5F5F68] dark:text-[#A0A0AA]">
            Caixa inteligente, comandas, PDV, DRE, integridade com 40 checks, auditoria imutável, inteligência verificável e Sandbox isolado.
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setSection('caixa')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              cashIsOpen
                ? 'bg-[#16A875]/12 text-[#11845B] dark:text-[#34D399]'
                : 'bg-[#F0F0F2] dark:bg-[#19191E] text-[#5F5F68] dark:text-[#A0A0AA]'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${cashIsOpen ? 'bg-[#16A875]' : 'bg-[#94A3B8]'}`}
            />
            {cashIsOpen ? `Caixa aberto · ${data?.openCashRegister?.code}` : 'Caixa fechado'}
          </button>
          <button
            type="button"
            onClick={() => void handleFullRefresh()}
            aria-label="Atualizar dados financeiros"
            className="h-9 w-9 inline-flex items-center justify-center rounded-xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/10 hover:bg-[#F0F0F2] dark:hover:bg-[#1F1F26] cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 12-area navigation strip */}
      <nav
        aria-label="Áreas do módulo financeiro"
        className="flex items-center gap-1 p-1.5 rounded-2xl bg-[#F0F0F2] dark:bg-[#17171C] border border-[#141416]/6 dark:border-white/8 overflow-x-auto no-scrollbar"
      >
        {SECTION_TABS.map((t) => {
          const Icon = t.icon;
          const active = section === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-[#141416] text-white dark:bg-[#6842FF] shadow-xs'
                  : 'text-[#5F5F68] dark:text-[#A0A0AA] hover:text-[#141416] dark:hover:text-white hover:bg-white/60 dark:hover:bg-white/6'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </nav>

      {/* Active section */}
      {loading && !data ? (
        <div className="rounded-3xl bg-white dark:bg-[#17171C] border border-[#141416]/8 dark:border-white/8 p-12 text-center text-sm text-[#5F5F68] dark:text-[#A0A0AA]">
          Carregando dados financeiros...
        </div>
      ) : section === 'visao-geral' && data ? (
        <FinanceOverviewTab
          dre={data.dre}
          unifiedKpis={data.unifiedKpis}
          insights={data.insights}
          orders={data.orders}
          entries={data.entries}
          appointments={appointments}
          openCashBalanceCents={openCashBalanceCents}
          unsettledCents={unsettledCents}
          period={period}
          customStart={customStart}
          customEnd={customEnd}
          isDark={isDark}
          onNavigateSection={setSection}
        />
      ) : section === 'caixa' ? (
        <CaixaTab
          barbershopName={barbershop.name}
          openOrdersCount={
            (data?.orders || []).filter((o) =>
              ['open', 'in_progress', 'awaiting_payment', 'partial'].includes(o.status),
            ).length
          }
          openOrdersTotalCents={(data?.orders || [])
            .filter((o) =>
              ['open', 'in_progress', 'awaiting_payment', 'partial'].includes(o.status),
            )
            .reduce((acc, o) => acc + Math.max(0, o.balanceCents), 0)}
          onRefreshParent={handleFullRefresh}
          onToast={onToast}
        />
      ) : section === 'comandas' ? (
        <ComandasTab
          orders={data?.orders || []}
          professionals={professionals}
          services={services}
          products={products}
          clients={clients}
          financeConfig={financeConfig}
          userRole={data?.role || 'owner'}
          barbershopName={barbershop.name}
          onRefresh={handleFullRefresh}
          onToast={onToast}
        />
      ) : section === 'pdv' ? (
        <PdvTab
          products={products}
          services={services}
          professionals={professionals}
          clients={clients}
          financeConfig={financeConfig}
          userRole={data?.role || 'owner'}
          onRefresh={handleFullRefresh}
          onToast={onToast}
        />
      ) : section === 'receitas' ||
        section === 'despesas' ||
        section === 'contas-pagar' ||
        section === 'contas-receber' ? (
        <EntriesTab
          mode={section}
          entries={data?.entries || []}
          categories={data?.categories || []}
          onRefresh={handleFullRefresh}
          onToast={onToast}
        />
      ) : section === 'comissoes' ? (
        <ComissoesTab
          professionals={professionals}
          services={services}
          products={products}
          barbershopName={barbershop.name}
          onRefreshParent={handleFullRefresh}
          onToast={onToast}
        />
      ) : section === 'metas' ? (
        <MetasTab professionals={professionals} onToast={onToast} />
      ) : section === 'inteligencia' ? (
        <InteligenciaTab onNavigateSection={setSection} onToast={onToast} />
      ) : section === 'integridade' ? (
        <IntegridadeTab barbershopName={barbershop.name} onToast={onToast} />
      ) : section === 'auditoria' ? (
        <AuditoriaTab barbershopName={barbershop.name} onToast={onToast} />
      ) : section === 'sandbox' ? (
        <SandboxTab onRefreshParent={handleFullRefresh} onToast={onToast} />
      ) : section === 'relatorios' && data ? (
        <DreReportsTab
          dre={data.dre}
          regime={regime}
          onChangeRegime={setRegime}
          startDate={dreStart}
          endDate={dreEnd}
          onChangeDates={(s, e) => {
            setDreStart(s);
            setDreEnd(e);
          }}
          barbershopName={barbershop.name}
          onToast={onToast}
        />
      ) : section === 'configuracoes' ? (
        <FinanceSettingsTab
          config={financeConfig}
          onRefresh={handleFullRefresh}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}
