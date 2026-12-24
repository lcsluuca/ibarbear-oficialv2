import type {
  AdminModule,
  Appointment,
  Barbershop,
  CardFeeRule,
  CashClosingAlert,
  CashMovement,
  CommissionRule,
  DayKey,
  ExpenseCategory,
  FinanceConfig,
  FinancialEntry,
  FinancialGoal,
  OrderRecord,
  PaymentMethod,
  PermissionMatrix,
  ProductItem,
  Professional,
  ServiceItem,
  TeamRole,
} from '../types/index.ts';
import { addDays, DEFAULT_TIMEZONE, getDayKey, getTodayKeyInZone, parseDateKey } from './scheduling.ts';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Dinheiro',
  pix: 'Pix',
  credit: 'Cartão de crédito',
  debit: 'Cartão de débito',
  transfer: 'Transferência',
  voucher: 'Vale-presente',
  store_credit: 'Crédito em loja',
  pending: 'Pendente / A receber',
};

export const PAYMENT_METHODS: PaymentMethod[] = [
  'cash',
  'pix',
  'credit',
  'debit',
  'transfer',
  'voucher',
  'store_credit',
  'pending',
];

export const RECURRENCE_LABELS: Record<FinancialEntry['recurrence'], string> = {
  once: 'Única',
  weekly: 'Semanal',
  biweekly: 'Quinzenal',
  monthly: 'Mensal',
  quarterly: 'Trimestral',
  semiannual: 'Semestral',
  annual: 'Anual',
};

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  owner: 'Proprietário',
  manager: 'Gerente',
  financial: 'Financeiro',
  auditor: 'Auditor (somente leitura)',
  reception: 'Recepção',
  barber: 'Barbeiro',
};

export const PERMISSION_LABELS: Record<keyof PermissionMatrix, string> = {
  viewFullFinance: 'Ver financeiro completo',
  openCashRegister: 'Abrir caixa',
  closeCashRegister: 'Fechar caixa',
  createSales: 'Registrar vendas e comandas',
  viewOwnCommissions: 'Ver próprias comissões',
  viewProfit: 'Visualizar lucro e margens',
  registerExpenses: 'Lançar e pagar despesas',
  authorizeRefunds: 'Autorizar estornos e cancelamentos',
  editFinanceRules: 'Editar taxas e regras financeiras',
  viewAuditCenter: 'Acessar Central de Auditoria',
  runIntegrityChecks: 'Executar verificações de integridade',
  manageSandbox: 'Gerenciar ambiente Sandbox',
  approveCashDivergence: 'Aprovar divergência de caixa',
  exportReports: 'Exportar relatórios (CSV/PDF/Excel)',
  manageGoals: 'Criar e editar metas',
  closeCommissions: 'Fechar e pagar comissões',
  manageTeamPermissions: 'Gerenciar permissões da equipe',
  viewVerifiableAi: 'Ver Inteligência Verificável',
};

export const DEFAULT_ROLE_PERMISSIONS: Record<Exclude<TeamRole, 'owner'>, PermissionMatrix> = {
  manager: {
    viewFullFinance: true,
    openCashRegister: true,
    closeCashRegister: true,
    createSales: true,
    viewOwnCommissions: true,
    viewProfit: true,
    registerExpenses: true,
    authorizeRefunds: true,
    editFinanceRules: false,
    viewAuditCenter: true,
    runIntegrityChecks: true,
    manageSandbox: false,
    approveCashDivergence: true,
    exportReports: true,
    manageGoals: true,
    closeCommissions: true,
    manageTeamPermissions: false,
    viewVerifiableAi: true,
  },
  financial: {
    viewFullFinance: true,
    openCashRegister: true,
    closeCashRegister: true,
    createSales: true,
    viewOwnCommissions: false,
    viewProfit: true,
    registerExpenses: true,
    authorizeRefunds: true,
    editFinanceRules: false,
    viewAuditCenter: true,
    runIntegrityChecks: true,
    manageSandbox: false,
    approveCashDivergence: true,
    exportReports: true,
    manageGoals: true,
    closeCommissions: true,
    manageTeamPermissions: false,
    viewVerifiableAi: true,
  },
  auditor: {
    viewFullFinance: true,
    openCashRegister: false,
    closeCashRegister: false,
    createSales: false,
    viewOwnCommissions: false,
    viewProfit: true,
    registerExpenses: false,
    authorizeRefunds: false,
    editFinanceRules: false,
    viewAuditCenter: true,
    runIntegrityChecks: true,
    manageSandbox: false,
    approveCashDivergence: false,
    exportReports: true,
    manageGoals: false,
    closeCommissions: false,
    manageTeamPermissions: false,
    viewVerifiableAi: true,
  },
  reception: {
    viewFullFinance: false,
    openCashRegister: true,
    closeCashRegister: true,
    createSales: true,
    viewOwnCommissions: false,
    viewProfit: false,
    registerExpenses: false,
    authorizeRefunds: false,
    editFinanceRules: false,
    viewAuditCenter: false,
    runIntegrityChecks: false,
    manageSandbox: false,
    approveCashDivergence: false,
    exportReports: false,
    manageGoals: false,
    closeCommissions: false,
    manageTeamPermissions: false,
    viewVerifiableAi: false,
  },
  barber: {
    viewFullFinance: false,
    openCashRegister: false,
    closeCashRegister: false,
    createSales: false,
    viewOwnCommissions: true,
    viewProfit: false,
    registerExpenses: false,
    authorizeRefunds: false,
    editFinanceRules: false,
    viewAuditCenter: false,
    runIntegrityChecks: false,
    manageSandbox: false,
    approveCashDivergence: false,
    exportReports: false,
    manageGoals: false,
    closeCommissions: false,
    manageTeamPermissions: false,
    viewVerifiableAi: false,
  },
};

export const OWNER_PERMISSIONS: PermissionMatrix = {
  viewFullFinance: true,
  openCashRegister: true,
  closeCashRegister: true,
  createSales: true,
  viewOwnCommissions: true,
  viewProfit: true,
  registerExpenses: true,
  authorizeRefunds: true,
  editFinanceRules: true,
  viewAuditCenter: true,
  runIntegrityChecks: true,
  manageSandbox: true,
  approveCashDivergence: true,
  exportReports: true,
  manageGoals: true,
  closeCommissions: true,
  manageTeamPermissions: true,
  viewVerifiableAi: true,
};

export const DEFAULT_CARD_FEE_RULES: CardFeeRule[] = [
  {
    id: 'debit-default',
    acquirer: 'Padrão',
    brand: 'Todas',
    modality: 'debit',
    installments: 1,
    feeRateBps: 149,
    settlementDays: 1,
    anticipationFeeBps: 0,
    isActive: true,
  },
  {
    id: 'credit-1x',
    acquirer: 'Padrão',
    brand: 'Todas',
    modality: 'credit',
    installments: 1,
    feeRateBps: 299,
    settlementDays: 30,
    anticipationFeeBps: 199,
    isActive: true,
  },
  {
    id: 'credit-2x',
    acquirer: 'Padrão',
    brand: 'Todas',
    modality: 'credit',
    installments: 2,
    feeRateBps: 459,
    settlementDays: 30,
    anticipationFeeBps: 250,
    isActive: true,
  },
  {
    id: 'credit-3x',
    acquirer: 'Padrão',
    brand: 'Todas',
    modality: 'credit',
    installments: 3,
    feeRateBps: 559,
    settlementDays: 30,
    anticipationFeeBps: 290,
    isActive: true,
  },
];

export const DEFAULT_FINANCE_CONFIG: FinanceConfig = {
  enabledPaymentMethods: {
    cash: true,
    pix: true,
    credit: true,
    debit: true,
    transfer: true,
    voucher: true,
    store_credit: true,
    pending: true,
  },
  cardFeeRules: DEFAULT_CARD_FEE_RULES,
  salesTaxRateBps: 600,
  maxDiscountPercent: 20,
  requireCashOpenForPos: false,
  autoOpenTabOnStart: true,
  allowNegativeStock: false,
  defaultProductCommissionRate: 15,
  rolePermissions: DEFAULT_ROLE_PERMISSIONS,
  paymentRulesConfigured: false,
  publicLinkSharedAt: null,
};

export const DEFAULT_EXPENSE_CATEGORIES: Omit<ExpenseCategory, 'id' | 'barbershopId'>[] = [
  { name: 'Aluguel', type: 'operational', isDefault: true, color: '#6842FF' },
  { name: 'Água', type: 'operational', isDefault: true, color: '#3B82F6' },
  { name: 'Energia elétrica', type: 'operational', isDefault: true, color: '#F59E0B' },
  { name: 'Internet', type: 'operational', isDefault: true, color: '#06B6D4' },
  { name: 'Telefone', type: 'operational', isDefault: true, color: '#0EA5E9' },
  { name: 'Produtos e insumos', type: 'cost_of_goods', isDefault: true, color: '#8B5CF6' },
  { name: 'Cosméticos', type: 'cost_of_goods', isDefault: true, color: '#A855F7' },
  { name: 'Equipamentos', type: 'operational', isDefault: true, color: '#64748B' },
  { name: 'Manutenção', type: 'operational', isDefault: true, color: '#78716C' },
  { name: 'Limpeza', type: 'operational', isDefault: true, color: '#14B8A6' },
  { name: 'Marketing', type: 'operational', isDefault: true, color: '#EC4899' },
  { name: 'Impostos', type: 'tax', isDefault: true, color: '#EF4444' },
  { name: 'Taxas bancárias e cartão', type: 'fee', isDefault: true, color: '#F97316' },
  { name: 'Comissões', type: 'commission', isDefault: true, color: '#22C55E' },
  { name: 'Outras despesas', type: 'other', isDefault: true, color: '#94A3B8' },
];

/** Explicit round-half-away-from-zero for integer cent calculations. */
export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value >= 0 ? Math.floor(value + 0.5) : Math.ceil(value - 0.5);
}

export function resolveFinanceConfig(raw?: Partial<FinanceConfig> | null): FinanceConfig {
  const methods = { ...DEFAULT_FINANCE_CONFIG.enabledPaymentMethods };
  if (raw?.enabledPaymentMethods) {
    for (const k of PAYMENT_METHODS) {
      if (typeof raw.enabledPaymentMethods[k] === 'boolean') {
        methods[k] = raw.enabledPaymentMethods[k];
      }
    }
  }
  const rolePermissions: Record<Exclude<TeamRole, 'owner'>, PermissionMatrix> = {
    manager: { ...DEFAULT_ROLE_PERMISSIONS.manager, ...(raw?.rolePermissions?.manager || {}) },
    financial: { ...DEFAULT_ROLE_PERMISSIONS.financial, ...(raw?.rolePermissions?.financial || {}) },
    auditor: { ...DEFAULT_ROLE_PERMISSIONS.auditor, ...(raw?.rolePermissions?.auditor || {}) },
    reception: { ...DEFAULT_ROLE_PERMISSIONS.reception, ...(raw?.rolePermissions?.reception || {}) },
    barber: { ...DEFAULT_ROLE_PERMISSIONS.barber, ...(raw?.rolePermissions?.barber || {}) },
  };
  return {
    enabledPaymentMethods: methods,
    cardFeeRules:
      Array.isArray(raw?.cardFeeRules) && raw.cardFeeRules.length > 0
        ? raw.cardFeeRules
        : DEFAULT_CARD_FEE_RULES,
    salesTaxRateBps: Number.isFinite(raw?.salesTaxRateBps)
      ? Math.max(0, Math.min(5000, Math.round(Number(raw!.salesTaxRateBps))))
      : DEFAULT_FINANCE_CONFIG.salesTaxRateBps,
    maxDiscountPercent: Number.isFinite(raw?.maxDiscountPercent)
      ? Math.max(0, Math.min(100, Math.round(Number(raw!.maxDiscountPercent))))
      : DEFAULT_FINANCE_CONFIG.maxDiscountPercent,
    allowExceptionalDiscounts:
      typeof raw?.allowExceptionalDiscounts === 'boolean' ? raw.allowExceptionalDiscounts : true,
    requireDiscountReason:
      typeof raw?.requireDiscountReason === 'boolean' ? raw.requireDiscountReason : true,
    allowOwnerDiscountOverride:
      typeof raw?.allowOwnerDiscountOverride === 'boolean' ? raw.allowOwnerDiscountOverride : true,
    maxExceptionalDiscountPercent: Number.isFinite(raw?.maxExceptionalDiscountPercent)
      ? Math.max(0, Math.min(100, Math.round(Number(raw!.maxExceptionalDiscountPercent))))
      : 50,
    discountApproverRoles:
      Array.isArray(raw?.discountApproverRoles) && raw.discountApproverRoles.length > 0
        ? raw.discountApproverRoles
        : ['owner', 'manager'],
    requireCashOpenForPos: Boolean(raw?.requireCashOpenForPos),
    autoOpenTabOnStart:
      typeof raw?.autoOpenTabOnStart === 'boolean' ? raw.autoOpenTabOnStart : true,
    allowNegativeStock: Boolean(raw?.allowNegativeStock),
    defaultProductCommissionRate: Number.isFinite(raw?.defaultProductCommissionRate)
      ? Math.max(0, Math.min(100, Math.round(Number(raw!.defaultProductCommissionRate))))
      : DEFAULT_FINANCE_CONFIG.defaultProductCommissionRate,
    rolePermissions,
    paymentRulesConfigured: Boolean(raw?.paymentRulesConfigured),
    publicLinkSharedAt: raw?.publicLinkSharedAt ?? null,
  };
}

export function resolveEffectivePermissions(
  role: TeamRole,
  config: FinanceConfig,
  overrides?: Partial<PermissionMatrix> | null,
): PermissionMatrix {
  if (role === 'owner') return { ...OWNER_PERMISSIONS };
  const base = config.rolePermissions[role] ?? DEFAULT_ROLE_PERMISSIONS[role];
  return { ...base, ...(overrides || {}) };
}

export function formatDeltaLabel(current: number, previous: number): {
  percent: number | null;
  label: string;
} {
  if (previous <= 0 && current <= 0) {
    return { percent: 0, label: '0%' };
  }
  if (previous <= 0 && current > 0) {
    return { percent: null, label: 'Sem base de comparação' };
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  return { percent: pct, label: `${pct > 0 ? '+' : ''}${pct}%` };
}

export function isFutureAppointmentDate(
  appointmentDate: string,
  timeZone: string = DEFAULT_TIMEZONE,
  now: Date = new Date(),
): boolean {
  const today = getTodayKeyInZone(timeZone, now);
  return appointmentDate > today;
}

export function findCardFeeRule(
  config: FinanceConfig,
  method: PaymentMethod,
  installments = 1,
  acquirer?: string | null,
  brand?: string | null,
): CardFeeRule | null {
  if (method !== 'credit' && method !== 'debit') return null;
  const active = config.cardFeeRules.filter((r) => r.isActive && r.modality === method);
  const inst = Math.max(1, Math.round(installments));
  const normAcq = acquirer?.trim().toLowerCase() || '';
  const normBrand = brand?.trim().toLowerCase() || '';

  const exact = active.find(
    (r) =>
      r.installments === inst &&
      (normAcq ? r.acquirer.toLowerCase() === normAcq : true) &&
      (normBrand ? r.brand.toLowerCase() === normBrand : true),
  );
  if (exact) return exact;

  const sameInst = active.find((r) => r.installments === inst);
  if (sameInst) return sameInst;

  return active.sort((a, b) => Math.abs(a.installments - inst) - Math.abs(b.installments - inst))[0] ?? null;
}

export function calculateCardFeeCents(
  amountCents: number,
  feeRateBps: number,
  anticipationFeeBps = 0,
): { feeCents: number; netAmountCents: number } {
  const safeAmount = Math.max(0, Math.round(amountCents));
  const totalBps = Math.max(0, Math.round(feeRateBps)) + Math.max(0, Math.round(anticipationFeeBps));
  const feeCents = roundCents((safeAmount * totalBps) / 10000);
  return {
    feeCents: Math.min(safeAmount, feeCents),
    netAmountCents: Math.max(0, safeAmount - feeCents),
  };
}

export function calculatePaymentSettlement(params: {
  method: PaymentMethod;
  amountCents: number;
  tenderedCents?: number;
  installments?: number;
  acquirer?: string | null;
  brand?: string | null;
  anticipateCard?: boolean;
  config: FinanceConfig;
  paidDate: string;
}): {
  changeCents: number;
  feeRateBps: number;
  anticipationFeeBps: number;
  feeCents: number;
  netAmountCents: number;
  settlementDays: number;
  expectedSettlementDate: string;
  settlementStatus: 'settled' | 'pending';
} {
  const amount = Math.max(0, Math.round(params.amountCents));
  if (params.method === 'cash') {
    const tendered = Math.max(amount, Math.round(params.tenderedCents ?? amount));
    return {
      changeCents: tendered - amount,
      feeRateBps: 0,
      anticipationFeeBps: 0,
      feeCents: 0,
      netAmountCents: amount,
      settlementDays: 0,
      expectedSettlementDate: params.paidDate,
      settlementStatus: 'settled',
    };
  }
  if (params.method === 'pending') {
    return {
      changeCents: 0,
      feeRateBps: 0,
      anticipationFeeBps: 0,
      feeCents: 0,
      netAmountCents: amount,
      settlementDays: 0,
      expectedSettlementDate: params.paidDate,
      settlementStatus: 'pending',
    };
  }
  if (params.method === 'credit' || params.method === 'debit') {
    const rule = findCardFeeRule(
      params.config,
      params.method,
      params.installments ?? 1,
      params.acquirer,
      params.brand,
    );
    const feeRateBps = rule?.feeRateBps ?? 0;
    const anticipationFeeBps = params.anticipateCard ? (rule?.anticipationFeeBps ?? 0) : 0;
    const settlementDays = params.anticipateCard ? 1 : (rule?.settlementDays ?? (params.method === 'debit' ? 1 : 30));
    const { feeCents, netAmountCents } = calculateCardFeeCents(amount, feeRateBps, anticipationFeeBps);
    const expectedSettlementDate = addDays(params.paidDate, settlementDays);
    return {
      changeCents: 0,
      feeRateBps,
      anticipationFeeBps,
      feeCents,
      netAmountCents,
      settlementDays,
      expectedSettlementDate,
      settlementStatus: settlementDays <= 0 ? 'settled' : 'pending',
    };
  }
  // pix, transfer, voucher, store_credit settle immediately
  return {
    changeCents: 0,
    feeRateBps: 0,
    anticipationFeeBps: 0,
    feeCents: 0,
    netAmountCents: amount,
    settlementDays: 0,
    expectedSettlementDate: params.paidDate,
    settlementStatus: 'settled',
  };
}

export function calculateChangeCents(amountCents: number, tenderedCents: number): number {
  const amount = Math.max(0, Math.round(amountCents));
  const tendered = Math.max(0, Math.round(tenderedCents));
  return Math.max(0, tendered - amount);
}

export function summarizeSplitPayments(
  payments: { amountCents: number; appliedPaymentCents?: number; refundedCents?: number; status?: 'active' | 'refunded' }[],
  orderTotalCents: number,
): {
  paidCents: number;
  balanceCents: number;
  status: 'unpaid' | 'partial' | 'paid';
} {
  const paidCents = payments
    .filter((p) => p.status !== 'refunded')
    .reduce((acc, p) => {
      const applied =
        p.appliedPaymentCents && p.appliedPaymentCents > 0 ? p.appliedPaymentCents : p.amountCents;
      return acc + Math.max(0, Math.round(applied) - Math.max(0, Math.round(p.refundedCents || 0)));
    }, 0);
  const total = Math.max(0, Math.round(orderTotalCents));
  const balanceCents = Math.max(0, total - paidCents);
  const status = paidCents <= 0 ? 'unpaid' : balanceCents === 0 ? 'paid' : 'partial';
  return { paidCents, balanceCents, status };
}

export interface CashRegisterTotals {
  openingBalanceCents: number;
  cashSalesInCents: number;
  manualCashInCents: number;
  supplyCents: number;
  bleedCents: number;
  manualCashOutCents: number;
  cashRefundsCents: number;
  cashAdjustmentsCents: number;
  expectedPhysicalCashCents: number;
  electronicSettledCents: number;
  unsettledPendingCents: number;
  totalFeesCents: number;
  byMethod: Record<PaymentMethod, number>;
}

export function calculateCashRegisterTotals(
  movements: CashMovement[],
  openingBalanceCents = 0,
): CashRegisterTotals {
  const byMethod: Record<PaymentMethod, number> = {
    cash: 0,
    pix: 0,
    credit: 0,
    debit: 0,
    transfer: 0,
    voucher: 0,
    store_credit: 0,
    pending: 0,
  };

  let cashSalesInCents = 0;
  let manualCashInCents = 0;
  let supplyCents = 0;
  let bleedCents = 0;
  let manualCashOutCents = 0;
  let cashRefundsCents = 0;
  let cashAdjustmentsCents = 0;
  let electronicSettledCents = 0;
  let unsettledPendingCents = 0;
  let totalFeesCents = 0;

  for (const m of movements) {
    if (m.type === 'opening') continue;
    const amt = Math.round(m.amountCents);
    const net = Math.round(m.netAmountCents);
    totalFeesCents += Math.max(0, Math.round(m.feeCents));

    if (m.type === 'sale_in') {
      byMethod[m.method] = (byMethod[m.method] ?? 0) + amt;
      if (m.method === 'cash') {
        cashSalesInCents += amt;
      } else if (m.settled && m.method !== 'pending') {
        electronicSettledCents += net;
      } else {
        unsettledPendingCents += net;
      }
    } else if (m.type === 'supply') {
      supplyCents += amt;
    } else if (m.type === 'bleed') {
      bleedCents += amt;
    } else if (m.type === 'manual_in') {
      if (m.method === 'cash') manualCashInCents += amt;
      else if (m.settled) electronicSettledCents += net;
      else unsettledPendingCents += net;
    } else if (m.type === 'manual_out') {
      if (m.method === 'cash') manualCashOutCents += amt;
    } else if (m.type === 'refund') {
      if (m.method === 'cash') cashRefundsCents += Math.abs(amt);
    } else if (m.type === 'adjustment') {
      if (m.method === 'cash') cashAdjustmentsCents += amt;
    }
  }

  const expectedPhysicalCashCents =
    Math.round(openingBalanceCents) +
    cashSalesInCents +
    manualCashInCents +
    supplyCents -
    bleedCents -
    manualCashOutCents -
    cashRefundsCents +
    cashAdjustmentsCents;

  return {
    openingBalanceCents: Math.round(openingBalanceCents),
    cashSalesInCents,
    manualCashInCents,
    supplyCents,
    bleedCents,
    manualCashOutCents,
    cashRefundsCents,
    cashAdjustmentsCents,
    expectedPhysicalCashCents,
    electronicSettledCents,
    unsettledPendingCents,
    totalFeesCents,
    byMethod,
  };
}

/**
 * Resolves commission using strict priority order:
 * 1. Professional + specific item (service or product)
 * 2. Specific item (any professional)
 * 3. Professional + item type + time/day rule (if matching)
 * 4. Active progressive tier based on accumulated revenue
 * 5. Service default commission rate (for services)
 * 6. Professional default commission rate (for services) / global product rate (for products)
 */
export function resolveCommissionForItem(params: {
  itemType: 'service' | 'product';
  itemTotalCents: number;
  quantity: number;
  professional: Pick<Professional, 'id' | 'commissionRate'> | null;
  service?: Pick<ServiceItem, 'id' | 'defaultCommissionRate'> | null;
  product?: Pick<ProductItem, 'id'> | null;
  rules: CommissionRule[];
  defaultProductCommissionRate: number;
  dateKey?: string;
  timeHHMM?: string;
  profAccumulatedRevenueCents?: number;
}): {
  ratePercent: number;
  fixedCents: number;
  commissionCents: number;
  source: string;
} {
  const {
    itemType,
    itemTotalCents,
    quantity,
    professional,
    service,
    product,
    rules,
    defaultProductCommissionRate,
    dateKey,
    timeHHMM,
    profAccumulatedRevenueCents = 0,
  } = params;

  const active = rules.filter((r) => r.isActive && r.itemType === itemType);
  const itemId = itemType === 'service' ? service?.id : product?.id;
  const dayKey: DayKey | null = dateKey ? getDayKey(dateKey) : null;

  const matchesPeriod = (r: CommissionRule): boolean => {
    if (r.dayKeysJson.length > 0 && dayKey && !r.dayKeysJson.includes(dayKey)) return false;
    if (r.startHour && timeHHMM && timeHHMM < r.startHour) return false;
    if (r.endHour && timeHHMM && timeHHMM > r.endHour) return false;
    return true;
  };

  const applyRule = (r: CommissionRule, source: string) => {
    if (r.ruleType === 'fixed') {
      const fixed = Math.max(0, Math.round(r.fixedCents)) * Math.max(1, quantity);
      return {
        ratePercent: 0,
        fixedCents: fixed,
        commissionCents: fixed,
        source,
      };
    }
    let rate = r.percentRate;
    if (Array.isArray(r.progressiveTiersJson) && r.progressiveTiersJson.length > 0) {
      const sorted = [...r.progressiveTiersJson].sort((a, b) => b.minRevenueCents - a.minRevenueCents);
      const hit = sorted.find((t) => profAccumulatedRevenueCents >= t.minRevenueCents);
      if (hit) rate = hit.ratePercent;
    }
    return {
      ratePercent: rate,
      fixedCents: 0,
      commissionCents: roundCents((Math.max(0, itemTotalCents) * rate) / 100),
      source,
    };
  };

  const sortByPriority = (arr: CommissionRule[]) => [...arr].sort((a, b) => a.priority - b.priority);

  // 1. Prof + specific item
  if (professional && itemId) {
    const r = sortByPriority(
      active.filter(
        (x) =>
          x.professionalId === professional.id &&
          (itemType === 'service' ? x.serviceId === itemId : x.productId === itemId) &&
          matchesPeriod(x),
      ),
    )[0];
    if (r) return applyRule(r, 'prof_item_rule');
  }

  // 2. Specific item (any prof)
  if (itemId) {
    const r = sortByPriority(
      active.filter(
        (x) =>
          x.professionalId === null &&
          (itemType === 'service' ? x.serviceId === itemId : x.productId === itemId) &&
          matchesPeriod(x),
      ),
    )[0];
    if (r) return applyRule(r, 'item_rule');
  }

  // 3. Prof + period rule (no specific item)
  if (professional) {
    const r = sortByPriority(
      active.filter(
        (x) =>
          x.professionalId === professional.id &&
          x.serviceId === null &&
          x.productId === null &&
          (x.dayKeysJson.length > 0 || Boolean(x.startHour) || Boolean(x.endHour)) &&
          matchesPeriod(x),
      ),
    )[0];
    if (r) return applyRule(r, 'prof_period_rule');
  }

  // 4. Prof general / progressive rule
  if (professional) {
    const r = sortByPriority(
      active.filter(
        (x) =>
          x.professionalId === professional.id &&
          x.serviceId === null &&
          x.productId === null &&
          matchesPeriod(x),
      ),
    )[0];
    if (r) return applyRule(r, 'prof_rule');
  }

  // 5. Global service/product rule
  const globalRule = sortByPriority(
    active.filter(
      (x) => x.professionalId === null && x.serviceId === null && x.productId === null && matchesPeriod(x),
    ),
  )[0];
  if (globalRule) return applyRule(globalRule, 'global_rule');

  // 6. Service default rate
  if (itemType === 'service' && typeof service?.defaultCommissionRate === 'number') {
    const rate = service.defaultCommissionRate;
    return {
      ratePercent: rate,
      fixedCents: 0,
      commissionCents: roundCents((Math.max(0, itemTotalCents) * rate) / 100),
      source: 'service_default',
    };
  }

  // 7. Professional default (services) or global product rate
  const fallbackRate =
    itemType === 'service'
      ? (professional?.commissionRate ?? 0)
      : defaultProductCommissionRate;
  return {
    ratePercent: fallbackRate,
    fixedCents: 0,
    commissionCents: roundCents((Math.max(0, itemTotalCents) * fallbackRate) / 100),
    source: itemType === 'service' ? 'professional_default' : 'product_default',
  };
}

export function buildNextRecurrenceDates(
  baseDate: string,
  recurrence: FinancialEntry['recurrence'],
  count: number,
): string[] {
  if (recurrence === 'once' || count <= 1) return [baseDate];
  const dates: string[] = [baseDate];
  const [y, m, d] = baseDate.split('-').map(Number);

  const addMonthsClamped = (monthsToAdd: number): string => {
    const total = (y * 12 + (m - 1)) + monthsToAdd;
    const ny = Math.floor(total / 12);
    const nm = total % 12;
    const lastDay = new Date(Date.UTC(ny, nm + 1, 0, 12, 0, 0)).getUTCDate();
    const nd = Math.min(d, lastDay);
    return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
  };

  for (let i = 1; i < count; i++) {
    switch (recurrence) {
      case 'weekly':
        dates.push(addDays(baseDate, 7 * i));
        break;
      case 'biweekly':
        dates.push(addDays(baseDate, 14 * i));
        break;
      case 'monthly':
        dates.push(addMonthsClamped(i));
        break;
      case 'quarterly':
        dates.push(addMonthsClamped(3 * i));
        break;
      case 'semiannual':
        dates.push(addMonthsClamped(6 * i));
        break;
      case 'annual':
        dates.push(addMonthsClamped(12 * i));
        break;
    }
  }
  return dates;
}

export interface GoalProgressResult {
  goalId: number;
  actualValue: number;
  targetValue: number;
  percentComplete: number;
  remainingValue: number;
  businessDaysLeft: number;
  requiredDailyAverage: number;
  projectedEndValue: number;
  insufficientHistory: boolean;
  onTrack: boolean;
}

export function computeGoalProgress(
  goal: FinancialGoal,
  actualValue: number,
  elapsedBusinessDays: number,
  totalBusinessDays: number,
): GoalProgressResult {
  const target = Math.max(1, goal.targetValue);
  const actual = Math.max(0, Math.round(actualValue));
  const percentComplete = Math.round((actual / target) * 100);
  const remainingValue = Math.max(0, target - actual);
  const safeTotal = Math.max(1, totalBusinessDays);
  const safeElapsed = Math.max(0, Math.min(safeTotal, elapsedBusinessDays));
  const businessDaysLeft = Math.max(0, safeTotal - safeElapsed);
  const requiredDailyAverage =
    businessDaysLeft > 0 ? roundCents(remainingValue / businessDaysLeft) : remainingValue;
  const insufficientHistory = safeElapsed < 2 && goal.periodType !== 'daily';
  const projectedEndValue = insufficientHistory
    ? actual
    : safeElapsed > 0
      ? roundCents((actual / safeElapsed) * safeTotal)
      : actual;
  return {
    goalId: goal.id,
    actualValue: actual,
    targetValue: target,
    percentComplete,
    remainingValue,
    businessDaysLeft,
    requiredDailyAverage,
    projectedEndValue,
    insufficientHistory,
    onTrack: goal.metric === 'avg_ticket' ? actual >= target : projectedEndValue >= target,
  };
}

export interface DreLineItem {
  key: string;
  label: string;
  amountCents: number;
  isSubtotal?: boolean;
  details: { date: string; description: string; amountCents: number; source: string }[];
}

export interface DreReport {
  regime: 'cash' | 'accrual';
  startDate: string;
  endDate: string;
  grossRevenueCents: number;
  serviceRevenueCents: number;
  productRevenueCents: number;
  discountsCents: number;
  refundsCents: number;
  netRevenueCents: number;
  cogsSoldCents: number;
  grossProfitCents: number;
  cardFeesCents: number;
  commissionsCents: number;
  taxesCents: number;
  operationalExpensesCents: number;
  otherExpensesCents: number;
  operatingResultCents: number;
  netResultCents: number;
  netMarginPercent: number;
  lines: DreLineItem[];
}

/**
 * Computes Managerial DRE (Demonstrativo do Resultado do Exercício).
 * CRITICAL ACCOUNTING RULE: To avoid double-counting goods purchased for resale vs COGS sold,
 * accrual mode uses `order_items.costCentsSnapshot` for products sold (ignoring `cost_of_goods`
 * inventory purchase entries), while cash mode reflects actual cash outlays paid in the period.
 */
export function computeDRE(params: {
  regime: 'cash' | 'accrual';
  startDate: string;
  endDate: string;
  orders: OrderRecord[];
  legacyAppointments: Appointment[];
  entries: FinancialEntry[];
  salesTaxRateBps: number;
}): DreReport {
  const { regime, startDate, endDate, orders, legacyAppointments, entries, salesTaxRateBps } = params;
  const inRange = (d: string | null | undefined) => Boolean(d && d >= startDate && d <= endDate);

  const serviceDetails: DreLineItem['details'] = [];
  const productDetails: DreLineItem['details'] = [];
  const discountDetails: DreLineItem['details'] = [];
  const refundDetails: DreLineItem['details'] = [];
  const cogsDetails: DreLineItem['details'] = [];
  const feeDetails: DreLineItem['details'] = [];
  const commDetails: DreLineItem['details'] = [];
  const opDetails: DreLineItem['details'] = [];
  const taxDetails: DreLineItem['details'] = [];
  const otherDetails: DreLineItem['details'] = [];

  let serviceRevenueCents = 0;
  let productRevenueCents = 0;
  let discountsCents = 0;
  let refundsCents = 0;
  let cogsSoldCents = 0;
  let cardFeesCents = 0;
  let commissionsCents = 0;
  let taxesCents = 0;
  let operationalExpensesCents = 0;
  let otherExpensesCents = 0;

  const linkedAppointmentIds = new Set<number>();
  for (const o of orders) {
    if (o.appointmentId) linkedAppointmentIds.add(o.appointmentId);
    if (o.status === 'canceled') continue;

    if (regime === 'accrual') {
      if (!inRange(o.effectiveDate)) continue;
      for (const it of o.items) {
        const netQty = Math.max(0, it.quantity - it.returnedQuantity);
        const ratio = it.quantity > 0 ? netQty / it.quantity : 0;
        const grossItem = roundCents(it.unitPriceCents * it.quantity);
        if (it.itemType === 'service') {
          serviceRevenueCents += grossItem;
          serviceDetails.push({ date: o.effectiveDate, description: `${o.code} · ${it.descriptionSnapshot}`, amountCents: grossItem, source: 'Comanda/PDV' });
        } else {
          productRevenueCents += grossItem;
          productDetails.push({ date: o.effectiveDate, description: `${o.code} · ${it.descriptionSnapshot}`, amountCents: grossItem, source: 'Comanda/PDV' });
          const cogs = roundCents(it.costCentsSnapshot * netQty);
          if (cogs > 0) {
            cogsSoldCents += cogs;
            cogsDetails.push({ date: o.effectiveDate, description: `${o.code} · Custo ${it.descriptionSnapshot} (${netQty} un.)`, amountCents: -cogs, source: 'CMV' });
          }
        }
        if (it.discountCents > 0) {
          discountsCents += it.discountCents;
          discountDetails.push({ date: o.effectiveDate, description: `${o.code} · Desc. ${it.descriptionSnapshot}`, amountCents: -it.discountCents, source: 'Desconto' });
        }
        if (it.returnedQuantity > 0) {
          const retVal = roundCents((it.totalCents / Math.max(1, it.quantity)) * it.returnedQuantity);
          refundsCents += retVal;
          refundDetails.push({ date: o.effectiveDate, description: `${o.code} · Devolução ${it.descriptionSnapshot}`, amountCents: -retVal, source: 'Devolução' });
        }
        const comm = roundCents(it.commissionCents * ratio);
        if (comm > 0) {
          commissionsCents += comm;
          commDetails.push({ date: o.effectiveDate, description: `${o.code} · Comissão ${it.descriptionSnapshot}`, amountCents: -comm, source: 'Comissão' });
        }
      }
      if (o.discountCents > 0) {
        discountsCents += o.discountCents;
        discountDetails.push({ date: o.effectiveDate, description: `${o.code} · Desconto na comanda`, amountCents: -o.discountCents, source: 'Desconto' });
      }
      for (const p of o.payments) {
        if (p.status === 'refunded') {
          refundsCents += p.amountCents;
          refundDetails.push({ date: o.effectiveDate, description: `${o.code} · Estorno (${PAYMENT_METHOD_LABELS[p.method]})`, amountCents: -p.amountCents, source: 'Estorno' });
        } else if (p.feeCents > 0) {
          cardFeesCents += p.feeCents;
          feeDetails.push({ date: o.effectiveDate, description: `${o.code} · Taxa ${PAYMENT_METHOD_LABELS[p.method]}`, amountCents: -p.feeCents, source: 'Taxa cartão' });
        }
      }
    } else {
      // Cash regime: recognize payments received in the period
      for (const p of o.payments) {
        const payDate = p.paidAt.slice(0, 10);
        if (!inRange(payDate)) continue;
        if (p.method === 'pending') continue;
        if (p.status === 'refunded') {
          refundsCents += p.amountCents;
          refundDetails.push({ date: payDate, description: `${o.code} · Estorno (${PAYMENT_METHOD_LABELS[p.method]})`, amountCents: -p.amountCents, source: 'Estorno' });
          continue;
        }
        // Only count settled cash / immediate payments OR cards whose expected settlement arrived
        if (p.settlementStatus === 'pending' && !inRange(p.expectedSettlementDate)) continue;
        const serviceShare = o.items.filter((i) => i.itemType === 'service').reduce((a, i) => a + i.totalCents, 0);
        const totalItems = o.items.reduce((a, i) => a + i.totalCents, 0);
        const svcRatio = totalItems > 0 ? serviceShare / totalItems : 1;
        const svcPart = roundCents(p.amountCents * svcRatio);
        const prodPart = p.amountCents - svcPart;
        if (svcPart > 0) {
          serviceRevenueCents += svcPart;
          serviceDetails.push({ date: payDate, description: `${o.code} · Recebimento serviços (${PAYMENT_METHOD_LABELS[p.method]})`, amountCents: svcPart, source: 'Caixa' });
        }
        if (prodPart > 0) {
          productRevenueCents += prodPart;
          productDetails.push({ date: payDate, description: `${o.code} · Recebimento produtos (${PAYMENT_METHOD_LABELS[p.method]})`, amountCents: prodPart, source: 'Caixa' });
        }
        if (p.feeCents > 0) {
          cardFeesCents += p.feeCents;
          feeDetails.push({ date: payDate, description: `${o.code} · Taxa ${PAYMENT_METHOD_LABELS[p.method]}`, amountCents: -p.feeCents, source: 'Taxa cartão' });
        }
      }
    }
  }

  // Include legacy completed appointments with no linked order (zero double-counting!)
  for (const a of legacyAppointments) {
    if (a.status !== 'completed') continue;
    if (linkedAppointmentIds.has(a.id)) continue;
    const eff = a.effectiveDate || a.date;
    if (!inRange(eff)) continue;
    serviceRevenueCents += a.priceCentsSnapshot;
    serviceDetails.push({ date: eff, description: `${a.code} · ${a.serviceNameSnapshot}`, amountCents: a.priceCentsSnapshot, source: 'Agenda' });
    const comm = roundCents((a.priceCentsSnapshot * a.commissionRateSnapshot) / 100);
    if (comm > 0 && regime === 'accrual') {
      commissionsCents += comm;
      commDetails.push({ date: eff, description: `${a.code} · Comissão ${a.serviceNameSnapshot}`, amountCents: -comm, source: 'Agenda' });
    }
  }

  // Financial entries (expenses & manual revenues)
  for (const e of entries) {
    if (e.status === 'canceled') continue;
    if (e.isSystemGenerated && e.kind === 'receivable') continue; // already accounted via orders
    const targetDate = regime === 'cash' ? e.paidDate : e.competenceDate;
    if (!inRange(targetDate)) continue;
    const amount = regime === 'cash' ? e.paidAmountCents : e.amountCents;
    if (amount <= 0) continue;

    if (e.kind === 'receivable') {
      serviceRevenueCents += amount;
      serviceDetails.push({ date: targetDate!, description: e.description, amountCents: amount, source: 'Lançamento' });
      continue;
    }

    const catType = e.categoryType ?? 'operational';
    if (catType === 'cost_of_goods') {
      // Only include inventory purchases in CASH regime to avoid double counting with CMV in ACCRUAL
      if (regime === 'cash') {
        cogsSoldCents += amount;
        cogsDetails.push({ date: targetDate!, description: e.description, amountCents: -amount, source: 'Compra estoque' });
      }
    } else if (catType === 'tax') {
      taxesCents += amount;
      taxDetails.push({ date: targetDate!, description: e.description, amountCents: -amount, source: 'Imposto' });
    } else if (catType === 'fee') {
      cardFeesCents += amount;
      feeDetails.push({ date: targetDate!, description: e.description, amountCents: -amount, source: 'Taxa' });
    } else if (catType === 'commission') {
      if (regime === 'cash') {
        commissionsCents += amount;
        commDetails.push({ date: targetDate!, description: e.description, amountCents: -amount, source: 'Repasse comissão' });
      }
    } else if (catType === 'other') {
      otherExpensesCents += amount;
      otherDetails.push({ date: targetDate!, description: e.description, amountCents: -amount, source: 'Outras' });
    } else {
      operationalExpensesCents += amount;
      opDetails.push({ date: targetDate!, description: e.description, amountCents: -amount, source: 'Despesa operacional' });
    }
  }

  const grossRevenueCents = serviceRevenueCents + productRevenueCents;
  const netRevenueCents = Math.max(0, grossRevenueCents - discountsCents - refundsCents);

  // If no explicit tax entries were logged in accrual, show estimated tax line only when configured > 0?
  // NO — strictly avoid invented tax entries; only display real entries recorded or explicitly flagged estimate.
  const estimatedTaxCents = taxesCents === 0 && salesTaxRateBps > 0 ? 0 : taxesCents;
  const grossProfitCents = netRevenueCents - cogsSoldCents;
  const operatingResultCents =
    grossProfitCents - cardFeesCents - commissionsCents - estimatedTaxCents - operationalExpensesCents;
  const netResultCents = operatingResultCents - otherExpensesCents;
  const netMarginPercent =
    netRevenueCents > 0 ? Math.round((netResultCents / netRevenueCents) * 100) : 0;

  const lines: DreLineItem[] = [
    { key: 'rev_services', label: 'Receita de serviços', amountCents: serviceRevenueCents, details: serviceDetails },
    { key: 'rev_products', label: 'Receita de produtos', amountCents: productRevenueCents, details: productDetails },
    { key: 'gross_rev', label: 'Receita bruta total', amountCents: grossRevenueCents, isSubtotal: true, details: [] },
    { key: 'discounts', label: '(-) Descontos concedidos', amountCents: -discountsCents, details: discountDetails },
    { key: 'refunds', label: '(-) Cancelamentos e devoluções', amountCents: -refundsCents, details: refundDetails },
    { key: 'net_rev', label: 'Receita líquida', amountCents: netRevenueCents, isSubtotal: true, details: [] },
    { key: 'cogs', label: regime === 'accrual' ? '(-) Custo das mercadorias vendidas (CMV)' : '(-) Compras de produtos e insumos', amountCents: -cogsSoldCents, details: cogsDetails },
    { key: 'gross_profit', label: 'Lucro bruto', amountCents: grossProfitCents, isSubtotal: true, details: [] },
    { key: 'fees', label: '(-) Taxas de cartão e gateway', amountCents: -cardFeesCents, details: feeDetails },
    { key: 'commissions', label: '(-) Comissões', amountCents: -commissionsCents, details: commDetails },
    { key: 'taxes', label: '(-) Impostos registrados', amountCents: -estimatedTaxCents, details: taxDetails },
    { key: 'opex', label: '(-) Despesas operacionais', amountCents: -operationalExpensesCents, details: opDetails },
    { key: 'op_result', label: 'Resultado operacional', amountCents: operatingResultCents, isSubtotal: true, details: [] },
    { key: 'other_exp', label: '(-) Outras despesas', amountCents: -otherExpensesCents, details: otherDetails },
    { key: 'net_result', label: 'Resultado líquido do período', amountCents: netResultCents, isSubtotal: true, details: [] },
  ];

  return {
    regime,
    startDate,
    endDate,
    grossRevenueCents,
    serviceRevenueCents,
    productRevenueCents,
    discountsCents,
    refundsCents,
    netRevenueCents,
    cogsSoldCents,
    grossProfitCents,
    cardFeesCents,
    commissionsCents,
    taxesCents: estimatedTaxCents,
    operationalExpensesCents,
    otherExpensesCents,
    operatingResultCents,
    netResultCents,
    netMarginPercent,
    lines,
  };
}

export interface FinancialInsight {
  id: string;
  priority: 'alta' | 'media' | 'baixa';
  tone: 'warning' | 'danger' | 'info' | 'success';
  title: string;
  metric: string;
  periodLabel: string;
  explanation: string;
  actionLabel: string;
  targetSection: 'visao-geral' | 'caixa' | 'comandas' | 'pdv' | 'contas-pagar' | 'contas-receber' | 'comissoes' | 'metas' | 'relatorios' | 'configuracoes';
}

export function computeFinancialIntelligence(params: {
  dre: DreReport;
  entries: FinancialEntry[];
  orders: OrderRecord[];
  products: ProductItem[];
  overduePayableCount: number;
  overduePayableCents: number;
  upcoming7dPayableCents: number;
  cashBalanceCents: number;
  todayKey: string;
}): FinancialInsight[] {
  const {
    dre,
    orders,
    products,
    overduePayableCount,
    overduePayableCents,
    upcoming7dPayableCents,
    cashBalanceCents,
    todayKey,
  } = params;
  const insights: FinancialInsight[] = [];

  if (overduePayableCount > 0) {
    insights.push({
      id: 'overdue-ap',
      priority: 'alta',
      tone: 'danger',
      title: `${overduePayableCount} ${overduePayableCount === 1 ? 'conta vencida' : 'contas vencidas'} em aberto`,
      metric: `R$ ${(overduePayableCents / 100).toFixed(2).replace('.', ',')}`,
      periodLabel: `Até ${todayKey}`,
      explanation: 'Soma dos saldos pendentes com vencimento anterior à data atual da barbearia.',
      actionLabel: 'Ver contas a pagar',
      targetSection: 'contas-pagar',
    });
  }

  if (upcoming7dPayableCents > cashBalanceCents && upcoming7dPayableCents > 0) {
    const gap = upcoming7dPayableCents - cashBalanceCents;
    insights.push({
      id: 'cash-gap-7d',
      priority: 'alta',
      tone: 'warning',
      title: 'Possível aperto de caixa nos próximos 7 dias',
      metric: `Déficit de R$ ${(gap / 100).toFixed(2).replace('.', ',')}`,
      periodLabel: 'Próximos 7 dias',
      explanation: 'Obrigações a vencer nos próximos 7 dias superam o saldo líquido recebido em caixa.',
      actionLabel: 'Revisar vencimentos',
      targetSection: 'contas-pagar',
    });
  }

  if (dre.netRevenueCents > 0 && dre.cardFeesCents / dre.netRevenueCents > 0.04) {
    const pct = ((dre.cardFeesCents / dre.netRevenueCents) * 100).toFixed(1);
    insights.push({
      id: 'card-fee-pressure',
      priority: 'media',
      tone: 'warning',
      title: `Taxas de cartão consomem ${pct}% da receita líquida`,
      metric: `R$ ${(dre.cardFeesCents / 100).toFixed(2).replace('.', ',')}`,
      periodLabel: `${dre.startDate} a ${dre.endDate}`,
      explanation: 'Percentual calculado dividindo o total de taxas de adquirente pela receita líquida do período.',
      actionLabel: 'Revisar taxas',
      targetSection: 'configuracoes',
    });
  }

  // Products without sales in 45 days
  const cutoff45 = addDays(todayKey, -45);
  const soldProductIds = new Set<number>();
  for (const o of orders) {
    if (o.status === 'canceled' || o.effectiveDate < cutoff45) continue;
    for (const it of o.items) {
      if (it.itemType === 'product' && it.productId && it.quantity - it.returnedQuantity > 0) {
        soldProductIds.add(it.productId);
      }
    }
  }
  const stagnant = products.filter((p) => p.isActive && p.stockQuantity > 0 && !soldProductIds.has(p.id));
  if (stagnant.length > 0 && orders.length > 0) {
    insights.push({
      id: 'stagnant-products',
      priority: 'baixa',
      tone: 'info',
      title: `${stagnant.length} ${stagnant.length === 1 ? 'produto parado' : 'produtos parados'} há mais de 45 dias`,
      metric: `${stagnant.reduce((a, p) => a + p.stockQuantity, 0)} un. em estoque`,
      periodLabel: 'Últimos 45 dias',
      explanation: 'Produtos ativos com saldo em estoque que não registraram vendas no PDV ou comandas no período.',
      actionLabel: 'Abrir PDV',
      targetSection: 'pdv',
    });
  }

  if (dre.netRevenueCents > 0 && dre.netMarginPercent >= 25) {
    insights.push({
      id: 'healthy-margin',
      priority: 'baixa',
      tone: 'success',
      title: `Margem líquida saudável de ${dre.netMarginPercent}%`,
      metric: `R$ ${(dre.netResultCents / 100).toFixed(2).replace('.', ',')}`,
      periodLabel: `${dre.startDate} a ${dre.endDate}`,
      explanation: 'Resultado líquido dividido pela receita líquida no regime selecionado.',
      actionLabel: 'Ver DRE completo',
      targetSection: 'relatorios',
    });
  }

  return insights.slice(0, 5);
}

export interface OnboardingChecklistItem {
  id: string;
  label: string;
  done: boolean;
  actionModule: AdminModule;
  actionLabel: string;
}

export function computeOnboardingChecklist(params: {
  barbershop: Barbershop;
  professionals: Professional[];
  services: ServiceItem[];
  financeConfig?: FinanceConfig | null;
}): {
  items: OnboardingChecklistItem[];
  completedCount: number;
  totalCount: number;
  percent: number;
  isComplete: boolean;
} {
  const { barbershop, professionals, services, financeConfig } = params;
  const hasShop = Boolean(barbershop.name.trim() && barbershop.slug.trim());
  const hasPro = professionals.some((p) => p.isActive);
  const hasService = services.some((s) => s.isActive);
  const hasHours = Object.values(barbershop.businessHoursJson || {}).some((d) => d?.enabled);
  const hasPublicCustomization = Boolean(
    barbershop.description.trim() || barbershop.coverUrl || barbershop.logoUrl || barbershop.galleryJson.length > 0,
  );
  const hasPaymentRules = Boolean(financeConfig?.paymentRulesConfigured);
  const hasSharedLink = Boolean(financeConfig?.publicLinkSharedAt);

  const items: OnboardingChecklistItem[] = [
    { id: 'shop', label: 'Cadastrar dados da barbearia', done: hasShop, actionModule: 'espaco', actionLabel: 'Revisar dados' },
    { id: 'pro', label: 'Cadastrar primeiro profissional', done: hasPro, actionModule: 'equipe', actionLabel: 'Adicionar profissional' },
    { id: 'service', label: 'Cadastrar serviços e preços', done: hasService, actionModule: 'servicos', actionLabel: 'Adicionar serviço' },
    { id: 'hours', label: 'Configurar horários de funcionamento', done: hasHours, actionModule: 'espaco', actionLabel: 'Definir horários' },
    { id: 'public', label: 'Personalizar página pública', done: hasPublicCustomization, actionModule: 'espaco', actionLabel: 'Personalizar' },
    { id: 'payments', label: 'Configurar formas de pagamento e taxas', done: hasPaymentRules, actionModule: 'financeiro', actionLabel: 'Configurar' },
    { id: 'share', label: 'Compartilhar link de agendamento', done: hasSharedLink, actionModule: 'espaco', actionLabel: 'Copiar link' },
  ];

  const completedCount = items.filter((i) => i.done).length;
  const totalCount = items.length;
  const percent = Math.round((completedCount / totalCount) * 100);
  return {
    items,
    completedCount,
    totalCount,
    percent,
    isComplete: completedCount === totalCount,
  };
}

export function countBusinessDaysInRange(startDate: string, endDate: string): number {
  let count = 0;
  let cur = startDate;
  while (cur <= endDate && count < 400) {
    const day = parseDateKey(cur).getUTCDay();
    if (day !== 0) count++; // Mon-Sat typical barbershop workweek
    cur = addDays(cur, 1);
  }
  return Math.max(1, count);
}

export function currentMonthRange(todayKey: string): { start: string; end: string; periodKey: string } {
  const [y, m] = todayKey.split('-').map(Number);
  const start = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0, 12, 0, 0)).getUTCDate();
  const end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end, periodKey: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}` };
}

// ---------------------------------------------------------------------------
// IBARBEAR STUDIO 3.2 — SMART CASH CLOSING (DENOMINATIONS & PRE-CLOSE ALERTS)
// ---------------------------------------------------------------------------

export interface BrlDenomination {
  key: string;
  label: string;
  cents: number;
  kind: 'bill' | 'coin';
}

export const BRL_DENOMINATIONS: BrlDenomination[] = [
  { key: '200', label: 'R$ 200', cents: 20000, kind: 'bill' },
  { key: '100', label: 'R$ 100', cents: 10000, kind: 'bill' },
  { key: '50', label: 'R$ 50', cents: 5000, kind: 'bill' },
  { key: '20', label: 'R$ 20', cents: 2000, kind: 'bill' },
  { key: '10', label: 'R$ 10', cents: 1000, kind: 'bill' },
  { key: '5', label: 'R$ 5', cents: 500, kind: 'bill' },
  { key: '2', label: 'R$ 2', cents: 200, kind: 'bill' },
  { key: '1', label: 'R$ 1,00', cents: 100, kind: 'coin' },
  { key: '0.50', label: 'R$ 0,50', cents: 50, kind: 'coin' },
  { key: '0.25', label: 'R$ 0,25', cents: 25, kind: 'coin' },
  { key: '0.10', label: 'R$ 0,10', cents: 10, kind: 'coin' },
  { key: '0.05', label: 'R$ 0,05', cents: 5, kind: 'coin' },
];

export function calculateDenominationTotalCents(counts?: Record<string, number> | null): number {
  if (!counts) return 0;
  let total = 0;
  for (const denom of BRL_DENOMINATIONS) {
    const qty = Number(counts[denom.key] ?? 0);
    if (Number.isFinite(qty) && qty > 0) {
      total += Math.floor(qty) * denom.cents;
    }
  }
  return total;
}

export function evaluateCashClosingAlerts(params: {
  expectedCashCents: number;
  countedCashCents?: number | null;
  openingBalanceCents: number;
  openOrdersCount: number;
  openOrdersTotalCents: number;
  movements: Pick<CashMovement, 'type' | 'method' | 'amountCents' | 'settled'>[];
  pendingSettlementCents: number;
}): CashClosingAlert[] {
  const alerts: CashClosingAlert[] = [];

  if (params.openOrdersCount > 0) {
    alerts.push({
      code: 'OPEN_ORDERS',
      severity: 'warning',
      title: `${params.openOrdersCount} comanda(s) em aberto`,
      detail: `Existem comandas não finalizadas somando R$ ${(params.openOrdersTotalCents / 100)
        .toFixed(2)
        .replace('.', ',')}. Finalize ou confirme se ficarão para o próximo turno.`,
      affectedCount: params.openOrdersCount,
      amountCents: params.openOrdersTotalCents,
    });
  }

  const totalBleedsCents = params.movements
    .filter((m) => m.type === 'bleed' || m.type === 'manual_out')
    .reduce((acc, m) => acc + Math.abs(m.amountCents), 0);
  const totalSalesInCents = params.movements
    .filter((m) => m.type === 'sale_in')
    .reduce((acc, m) => acc + Math.max(0, m.amountCents), 0);

  if (totalBleedsCents > 0 && totalBleedsCents > Math.max(params.openingBalanceCents, totalSalesInCents) * 0.6) {
    alerts.push({
      code: 'UNUSUAL_BLEED',
      severity: 'warning',
      title: 'Sangrias acima do padrão do turno',
      detail: `Total retirado em sangrias/saídas (R$ ${(totalBleedsCents / 100)
        .toFixed(2)
        .replace('.', ',')}) supera 60% da base de caixa do turno.`,
      amountCents: totalBleedsCents,
    });
  }

  const refundMovements = params.movements.filter((m) => m.type === 'refund');
  if (refundMovements.length >= 2) {
    const refundTotal = refundMovements.reduce((acc, m) => acc + Math.abs(m.amountCents), 0);
    alerts.push({
      code: 'MULTIPLE_REFUNDS',
      severity: 'warning',
      title: `${refundMovements.length} estornos registrados no turno`,
      detail: `Verifique as justificativas dos estornos totalizando R$ ${(refundTotal / 100)
        .toFixed(2)
        .replace('.', ',')}.`,
      affectedCount: refundMovements.length,
      amountCents: refundTotal,
    });
  }

  if (params.pendingSettlementCents > 0) {
    alerts.push({
      code: 'PENDING_SETTLEMENT',
      severity: 'info',
      title: 'Valores D+N aguardando liquidação',
      detail: `R$ ${(params.pendingSettlementCents / 100)
        .toFixed(2)
        .replace('.', ',')} em cartão/pendente não compõem o dinheiro físico da gaveta.`,
      amountCents: params.pendingSettlementCents,
    });
  }

  if (params.countedCashCents !== null && params.countedCashCents !== undefined) {
    const divergence = params.countedCashCents - params.expectedCashCents;
    if (divergence !== 0) {
      const absDiv = Math.abs(divergence);
      alerts.push({
        code: divergence > 0 ? 'CASH_SURPLUS' : 'CASH_SHORTAGE',
        severity: absDiv >= 5000 ? 'critical' : 'warning',
        title: divergence > 0 ? 'Sobra de caixa detectada' : 'Quebra (falta) de caixa detectada',
        detail: `Diferença de R$ ${(absDiv / 100)
          .toFixed(2)
          .replace('.', ',')} entre o saldo esperado e o valor contado. Justificativa obrigatória.`,
        amountCents: divergence,
      });
    }
  }

  return alerts;
}

// ---------------------------------------------------------------------------
// IBARBEAR STUDIO 3.2.1 — CENTRALIZED P0/P1 FINANCIAL ENGINES
// ---------------------------------------------------------------------------

function fmtBRLCents(cents: number): string {
  const abs = Math.abs(Math.round(cents)) / 100;
  return `R$ ${abs.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export type PeriodComparisonStatus = 'no_movement' | 'no_base' | 'drop_100' | 'comparable';

export interface PeriodComparisonResult {
  status: PeriodComparisonStatus;
  percent: number | null;
  label: string;
  detailLabel: string;
}

/**
 * DEF-009: Single source of truth for period-over-period comparisons.
 * Never fabricates +100% when the previous period is zero.
 */
export function comparePeriodMetrics(current: number, previous: number): PeriodComparisonResult {
  const curr = Number.isFinite(current) ? current : 0;
  const prev = Number.isFinite(previous) ? previous : 0;
  if (prev <= 0 && curr <= 0) {
    return {
      status: 'no_movement',
      percent: null,
      label: 'Sem movimentação',
      detailLabel: 'Sem movimentação no período atual nem no período anterior.',
    };
  }
  if (prev <= 0 && curr > 0) {
    return {
      status: 'no_base',
      percent: null,
      label: 'Sem base percentual de comparação',
      detailLabel: 'O período anterior está zerado, portanto não há base percentual válida.',
    };
  }
  if (prev > 0 && curr <= 0) {
    return {
      status: 'drop_100',
      percent: -100,
      label: 'Queda de 100%',
      detailLabel: 'Houve movimento no período anterior e nenhuma receita no período atual.',
    };
  }
  const pct = Math.round(((curr - prev) / prev) * 100);
  const sign = pct > 0 ? '+' : '';
  return {
    status: 'comparable',
    percent: pct,
    label: `${sign}${pct}% vs. período anterior`,
    detailLabel: `Variação de ${sign}${pct}% calculada sobre base anterior (${fmtBRLCents(prev)}).`,
  };
}

export interface DiscountValidationInput {
  subtotalCents: number;
  orderDiscountCents: number;
  itemDiscountsCents?: number;
  couponDiscountCents?: number;
  promotionDiscountCents?: number;
  config: FinanceConfig;
  callerRole: TeamRole;
  exceptionalApproved?: boolean;
  exceptionalReason?: string | null;
}

export interface DiscountValidationResult {
  ok: boolean;
  requiresException: boolean;
  exceedsExceptionalLimit: boolean;
  subtotalCents: number;
  totalDiscountCents: number;
  allowedPercent: number;
  maxAllowedCents: number;
  exceptionalPercent: number;
  maxExceptionalCents: number;
  appliedPercent: number;
  helperText: string;
  errorMessage: string | null;
}

/**
 * DEF-006: Centralized integer-cent discount rule used across PDV, Comandas, and API.
 * Uses Math.floor so monetary cap NEVER exceeds the configured percentage.
 */
export function validateDiscountRule(input: DiscountValidationInput): DiscountValidationResult {
  const subtotalCents = Math.max(0, Math.round(input.subtotalCents));
  const totalDiscountCents = Math.max(
    0,
    Math.round(input.orderDiscountCents) +
      Math.round(input.itemDiscountsCents ?? 0) +
      Math.round(input.couponDiscountCents ?? 0) +
      Math.round(input.promotionDiscountCents ?? 0),
  );
  const allowedPercent = Math.max(0, Math.min(100, input.config.maxDiscountPercent ?? 20));
  const maxAllowedCents = Math.floor((subtotalCents * allowedPercent) / 100);
  const exceptionalPercent = Math.max(
    allowedPercent,
    Math.min(100, input.config.maxExceptionalDiscountPercent ?? 50),
  );
  const maxExceptionalCents = Math.floor((subtotalCents * exceptionalPercent) / 100);
  const appliedPercent =
    subtotalCents > 0 ? Math.round((totalDiscountCents / subtotalCents) * 10000) / 100 : 0;

  const helperText = `Limite permitido: ${allowedPercent}% — ${fmtBRLCents(maxAllowedCents)}`;

  if (totalDiscountCents > subtotalCents) {
    return {
      ok: false,
      requiresException: false,
      exceedsExceptionalLimit: true,
      subtotalCents,
      totalDiscountCents,
      allowedPercent,
      maxAllowedCents,
      exceptionalPercent,
      maxExceptionalCents,
      appliedPercent,
      helperText,
      errorMessage: 'O desconto não pode ser maior que o subtotal da venda.',
    };
  }

  if (totalDiscountCents <= maxAllowedCents) {
    return {
      ok: true,
      requiresException: false,
      exceedsExceptionalLimit: false,
      subtotalCents,
      totalDiscountCents,
      allowedPercent,
      maxAllowedCents,
      exceptionalPercent,
      maxExceptionalCents,
      appliedPercent,
      helperText,
      errorMessage: null,
    };
  }

  // Exceeds standard limit
  const allowExceptional = input.config.allowExceptionalDiscounts !== false;
  const requireReason = input.config.requireDiscountReason !== false;
  const approverRoles = input.config.discountApproverRoles ?? ['owner', 'manager'];
  const allowOwnerOverride = input.config.allowOwnerDiscountOverride !== false;
  const roleCanApprove =
    (input.callerRole === 'owner' && allowOwnerOverride) ||
    approverRoles.includes(input.callerRole);

  if (!allowExceptional) {
    return {
      ok: false,
      requiresException: false,
      exceedsExceptionalLimit: true,
      subtotalCents,
      totalDiscountCents,
      allowedPercent,
      maxAllowedCents,
      exceptionalPercent,
      maxExceptionalCents,
      appliedPercent,
      helperText,
      errorMessage: `Desconto de ${fmtBRLCents(totalDiscountCents)} (${appliedPercent.toFixed(2).replace('.', ',')}%) excede o limite de ${allowedPercent}% (${fmtBRLCents(maxAllowedCents)}). Descontos excepcionais estão desativados.`,
    };
  }

  if (totalDiscountCents > maxExceptionalCents) {
    return {
      ok: false,
      requiresException: true,
      exceedsExceptionalLimit: true,
      subtotalCents,
      totalDiscountCents,
      allowedPercent,
      maxAllowedCents,
      exceptionalPercent,
      maxExceptionalCents,
      appliedPercent,
      helperText,
      errorMessage: `Desconto de ${fmtBRLCents(totalDiscountCents)} ultrapassa até o limite excepcional de ${exceptionalPercent}% (${fmtBRLCents(maxExceptionalCents)}).`,
    };
  }

  const cleanReason = (input.exceptionalReason || '').trim();
  const approvedAndValid =
    Boolean(input.exceptionalApproved) &&
    roleCanApprove &&
    (!requireReason || cleanReason.length >= 5);

  if (approvedAndValid) {
    return {
      ok: true,
      requiresException: true,
      exceedsExceptionalLimit: false,
      subtotalCents,
      totalDiscountCents,
      allowedPercent,
      maxAllowedCents,
      exceptionalPercent,
      maxExceptionalCents,
      appliedPercent,
      helperText,
      errorMessage: null,
    };
  }

  let errorMessage = `Desconto de ${fmtBRLCents(totalDiscountCents)} (${appliedPercent.toFixed(2).replace('.', ',')}%) excede o limite permitido de ${allowedPercent}% (${fmtBRLCents(maxAllowedCents)}).`;
  if (!roleCanApprove) {
    errorMessage += ' Seu perfil não pode aprovar descontos excepcionais.';
  } else if (!input.exceptionalApproved) {
    errorMessage += ' Confirme explicitamente a autorização excepcional com justificativa.';
  } else if (requireReason && cleanReason.length < 5) {
    errorMessage += ' Informe uma justificativa com ao menos 5 caracteres.';
  }

  return {
    ok: false,
    requiresException: true,
    exceedsExceptionalLimit: false,
    subtotalCents,
    totalDiscountCents,
    allowedPercent,
    maxAllowedCents,
    exceptionalPercent,
    maxExceptionalCents,
    appliedPercent,
    helperText,
    errorMessage,
  };
}

export interface CashTenderValidationResult {
  ok: boolean;
  errorCode?: 'ZERO_TENDERED' | 'INSUFFICIENT_CASH' | 'PARTIAL_MISSING_CLIENT' | 'PARTIAL_MISSING_DUE_DATE';
  errorMessage: string | null;
  totalDueCents: number;
  tenderedCents: number;
  appliedPaymentCents: number;
  changeCents: number;
  remainingBalanceCents: number;
  isPartial: boolean;
}

/**
 * DEF-007: Strict separation between tendered cash and applied payment amount.
 * Never inflates insufficient or zero cash into full payment.
 */
export function validateCashTender(params: {
  totalDueCents: number;
  tenderedCents: number;
  allowPartial?: boolean;
  clientId?: number | null;
  dueDate?: string | null;
}): CashTenderValidationResult {
  const totalDue = Math.max(0, Math.round(params.totalDueCents));
  const tendered = Math.max(0, Math.round(params.tenderedCents));

  if (totalDue === 0) {
    return {
      ok: true,
      errorMessage: null,
      totalDueCents: 0,
      tenderedCents: tendered,
      appliedPaymentCents: 0,
      changeCents: tendered,
      remainingBalanceCents: 0,
      isPartial: false,
    };
  }

  if (tendered <= 0) {
    return {
      ok: false,
      errorCode: 'ZERO_TENDERED',
      errorMessage: `Informe o valor recebido em dinheiro. Ainda faltam ${fmtBRLCents(totalDue)} para concluir esta venda.`,
      totalDueCents: totalDue,
      tenderedCents: 0,
      appliedPaymentCents: 0,
      changeCents: 0,
      remainingBalanceCents: totalDue,
      isPartial: false,
    };
  }

  if (tendered < totalDue) {
    const missing = totalDue - tendered;
    if (!params.allowPartial) {
      return {
        ok: false,
        errorCode: 'INSUFFICIENT_CASH',
        errorMessage: `Pagamento insuficiente. Ainda faltam ${fmtBRLCents(missing)} para concluir esta venda.`,
        totalDueCents: totalDue,
        tenderedCents: tendered,
        appliedPaymentCents: tendered,
        changeCents: 0,
        remainingBalanceCents: missing,
        isPartial: false,
      };
    }
    if (!params.clientId) {
      return {
        ok: false,
        errorCode: 'PARTIAL_MISSING_CLIENT',
        errorMessage: 'Selecione um cliente identificado para registrar saldo pendente (pagamento parcial).',
        totalDueCents: totalDue,
        tenderedCents: tendered,
        appliedPaymentCents: tendered,
        changeCents: 0,
        remainingBalanceCents: missing,
        isPartial: true,
      };
    }
    if (!params.dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(params.dueDate)) {
      return {
        ok: false,
        errorCode: 'PARTIAL_MISSING_DUE_DATE',
        errorMessage: 'Informe a data de vencimento do saldo restante para pagamento parcial.',
        totalDueCents: totalDue,
        tenderedCents: tendered,
        appliedPaymentCents: tendered,
        changeCents: 0,
        remainingBalanceCents: missing,
        isPartial: true,
      };
    }
    return {
      ok: true,
      errorMessage: null,
      totalDueCents: totalDue,
      tenderedCents: tendered,
      appliedPaymentCents: tendered,
      changeCents: 0,
      remainingBalanceCents: missing,
      isPartial: true,
    };
  }

  return {
    ok: true,
    errorMessage: null,
    totalDueCents: totalDue,
    tenderedCents: tendered,
    appliedPaymentCents: totalDue,
    changeCents: tendered - totalDue,
    remainingBalanceCents: 0,
    isPartial: false,
  };
}

export interface ProductStockAlertClassification {
  shouldAlert: boolean;
  scope: 'none' | 'storefront' | 'internal';
  severity: 'ok' | 'warning' | 'critical';
  title: string;
  detail: string;
}

/**
 * DEF-010: Strict classification matrix respecting product active state and public visibility.
 */
export function classifyProductStockAlert(
  product: Pick<ProductItem, 'name' | 'isActive' | 'showOnPublic' | 'stockQuantity' | 'minStock'>,
): ProductStockAlertClassification {
  if (!product.isActive) {
    return {
      shouldAlert: false,
      scope: 'none',
      severity: 'ok',
      title: 'Produto inativo',
      detail: 'Produtos inativos não geram recomendação comercial ou alerta de vitrine.',
    };
  }
  const isOut = product.stockQuantity <= 0;
  const isLow = product.stockQuantity <= product.minStock;
  if (!isLow) {
    return {
      shouldAlert: false,
      scope: 'none',
      severity: 'ok',
      title: 'Estoque regular',
      detail: `${product.name} está acima do estoque mínimo.`,
    };
  }
  if (product.showOnPublic) {
    return isOut
      ? {
          shouldAlert: true,
          scope: 'storefront',
          severity: 'critical',
          title: 'Produto esgotado na vitrine',
          detail: `${product.name} está visível na vitrine pública e com estoque zerado. Reponha para não perder vendas.`,
        }
      : {
          shouldAlert: true,
          scope: 'storefront',
          severity: 'warning',
          title: 'Alerta de reposição na vitrine',
          detail: `Restam ${product.stockQuantity} unidade(s) de ${product.name} na vitrine pública (mínimo: ${product.minStock}).`,
        };
  }
  return isOut
    ? {
        shouldAlert: true,
        scope: 'internal',
        severity: 'warning',
        title: 'Estoque interno esgotado',
        detail: `${product.name} está oculto da vitrine pública e com estoque interno zerado.`,
      }
    : {
        shouldAlert: true,
        scope: 'internal',
        severity: 'warning',
        title: 'Alerta interno de reposição',
        detail: `${product.name} (uso interno/oculto) está abaixo do estoque mínimo (${product.stockQuantity}/${product.minStock}).`,
      };
}

export interface UnifiedKpiMetric {
  key: string;
  label: string;
  valueCents: number;
  count: number;
  formula: string;
  sourceLabel: string;
  emptyText?: string;
}

export interface UnifiedKpisReport {
  startDate: string;
  endDate: string;
  avgAppointmentTicketCents: number;
  avgSaleTicketCents: number;
  avgClientTicketCents: number;
  grossRevenueCents: number;
  netRevenueCents: number;
  receivedCents: number;
  pendingCents: number;
  operatingResultCents: number;
  completedAppointmentsCount: number;
  completedSalesCount: number;
  distinctClientsCount: number;
  emptySalesMessage: string | null;
  metrics: UnifiedKpiMetric[];
}

/**
 * DEF-008: Single centralized KPI engine shared by Dashboard, Financeiro, Relatórios, and Integrity.
 * Never double-counts appointments linked to an order, and excludes open/empty/canceled/refunded orders.
 */
export function computeUnifiedKpis(params: {
  orders: OrderRecord[];
  appointments: Appointment[];
  entries: FinancialEntry[];
  startDate: string;
  endDate: string;
}): UnifiedKpisReport {
  const { orders, appointments, entries, startDate, endDate } = params;

  const inRange = (d?: string | null) => Boolean(d && d >= startDate && d <= endDate);

  // Exclude open, empty, canceled, and fully refunded orders from completed sales
  const completedSales = orders.filter(
    (o) =>
      inRange(o.effectiveDate) &&
      (o.status === 'paid' || o.status === 'partial') &&
      o.totalCents > 0 &&
      o.items.length > 0,
  );

  const linkedApptIds = new Set(
    orders
      .filter((o) => o.appointmentId && o.status !== 'canceled' && o.status !== 'refunded')
      .map((o) => o.appointmentId!),
  );

  // Completed appointments in period (unlinked to avoid double counting)
  const completedApptsAll = appointments.filter(
    (a) => a.status === 'completed' && inRange(a.effectiveDate || a.date),
  );
  const unlinkedCompletedAppts = completedApptsAll.filter((a) => !linkedApptIds.has(a.id));

  const salesGrossCents = completedSales.reduce((a, o) => a + o.subtotalCents, 0);
  const salesDiscountsCents = completedSales.reduce((a, o) => a + o.discountCents, 0);
  const salesNetCents = completedSales.reduce((a, o) => a + o.totalCents, 0);
  const salesReceivedCents = completedSales.reduce((a, o) => a + o.paidCents, 0);
  const salesPendingCents = completedSales.reduce((a, o) => a + o.balanceCents, 0);
  const salesCommissionsCents = completedSales.reduce(
    (a, o) => a + o.items.reduce((s, it) => s + it.commissionCents, 0),
    0,
  );
  const salesFeesCents = completedSales.reduce(
    (a, o) => a + o.payments.filter((p) => p.status === 'active').reduce((s, p) => s + p.feeCents, 0),
    0,
  );
  const salesCogsCents = completedSales.reduce(
    (a, o) =>
      a +
      o.items
        .filter((it) => it.itemType === 'product')
        .reduce((s, it) => s + it.costCentsSnapshot * Math.max(0, it.quantity - it.returnedQuantity), 0),
    0,
  );

  const unlinkedApptRevenueCents = unlinkedCompletedAppts.reduce((a, x) => a + x.priceCentsSnapshot, 0);
  const unlinkedApptCommCents = unlinkedCompletedAppts.reduce(
    (a, x) => a + roundCents((x.priceCentsSnapshot * x.commissionRateSnapshot) / 100),
    0,
  );

  const grossRevenueCents = salesGrossCents + unlinkedApptRevenueCents;
  const netRevenueCents = Math.max(0, grossRevenueCents - salesDiscountsCents);
  const receivedCents = salesReceivedCents + unlinkedApptRevenueCents;

  const openReceivablesEntries = entries.filter(
    (e) =>
      e.kind === 'receivable' &&
      (e.status === 'pending' || e.status === 'partial' || e.status === 'overdue'),
  );
  const pendingEntriesCents = openReceivablesEntries.reduce(
    (a, e) => a + Math.max(0, e.amountCents + e.interestCents + e.fineCents - e.discountCents - e.paidAmountCents),
    0,
  );
  const pendingCents = salesPendingCents > 0 ? Math.max(salesPendingCents, pendingEntriesCents) : pendingEntriesCents;

  const operationalExpensesCents = entries
    .filter((e) => e.kind === 'payable' && e.status !== 'canceled' && inRange(e.competenceDate))
    .reduce((a, e) => a + e.amountCents, 0);

  const operatingResultCents =
    netRevenueCents - salesFeesCents - salesCogsCents - salesCommissionsCents - unlinkedApptCommCents - operationalExpensesCents;

  const totalCompletedUnits = completedSales.length + unlinkedCompletedAppts.length;
  const avgSaleTicketCents =
    completedSales.length > 0 ? Math.round(salesNetCents / completedSales.length) : 0;

  const apptTotalValue = completedApptsAll.reduce((a, x) => a + x.priceCentsSnapshot, 0);
  const avgAppointmentTicketCents =
    completedApptsAll.length > 0 ? Math.round(apptTotalValue / completedApptsAll.length) : 0;

  const clientKeys = new Set<string>();
  for (const o of completedSales) {
    clientKeys.add(o.clientId ? `c:${o.clientId}` : `n:${(o.clientName || 'avulso').trim().toLowerCase()}`);
  }
  for (const a of unlinkedCompletedAppts) {
    clientKeys.add(a.clientId ? `c:${a.clientId}` : `p:${(a.clientWhatsapp || a.clientName).trim().toLowerCase()}`);
  }
  const distinctClientsCount = clientKeys.size;
  const avgClientTicketCents =
    distinctClientsCount > 0 ? Math.round(netRevenueCents / distinctClientsCount) : 0;

  const emptySalesMessage = totalCompletedUnits === 0 ? 'Sem vendas concluídas no período.' : null;

  const metrics: UnifiedKpiMetric[] = [
    {
      key: 'avg_appointment_ticket',
      label: 'Ticket médio de atendimento',
      valueCents: avgAppointmentTicketCents,
      count: completedApptsAll.length,
      formula: 'SUM(atendimentos concluídos) / COUNT(atendimentos concluídos)',
      sourceLabel: `${completedApptsAll.length} atendimento(s) concluído(s)`,
      emptyText: completedApptsAll.length === 0 ? 'Sem vendas concluídas no período.' : undefined,
    },
    {
      key: 'avg_sale_ticket',
      label: 'Ticket médio de venda',
      valueCents: avgSaleTicketCents,
      count: completedSales.length,
      formula: 'SUM(comandas pagas/parciais com itens) / COUNT(comandas)',
      sourceLabel: `${completedSales.length} venda(s) concluída(s) (exclui abertas/estornadas)`,
      emptyText: completedSales.length === 0 ? 'Sem vendas concluídas no período.' : undefined,
    },
    {
      key: 'avg_client_ticket',
      label: 'Ticket médio por cliente',
      valueCents: avgClientTicketCents,
      count: distinctClientsCount,
      formula: 'Receita líquida / COUNT(clientes distintos sem dupla contagem)',
      sourceLabel: `${distinctClientsCount} cliente(s) distinto(s)`,
      emptyText: distinctClientsCount === 0 ? 'Sem vendas concluídas no período.' : undefined,
    },
    {
      key: 'gross_revenue',
      label: 'Faturamento bruto',
      valueCents: grossRevenueCents,
      count: totalCompletedUnits,
      formula: 'SUM(subtotal comandas válidas) + SUM(atend. sem comanda vinculada)',
      sourceLabel: `${completedSales.length} venda(s) + ${unlinkedCompletedAppts.length} atend. avulso(s)`,
    },
    {
      key: 'net_revenue',
      label: 'Receita líquida',
      valueCents: netRevenueCents,
      count: totalCompletedUnits,
      formula: 'Faturamento bruto - Descontos concedidos',
      sourceLabel: `Descontos: ${fmtBRLCents(salesDiscountsCents)}`,
    },
    {
      key: 'received',
      label: 'Valor efetivamente recebido',
      valueCents: receivedCents,
      count: totalCompletedUnits,
      formula: 'SUM(pagamentos ativos em comandas) + atend. concluídos sem comanda',
      sourceLabel: `Recebido em caixa/meios líquidos`,
    },
    {
      key: 'pending',
      label: 'Valores pendentes',
      valueCents: pendingCents,
      count: openReceivablesEntries.length,
      formula: 'MAX(saldo em comandas parciais, títulos a receber em aberto)',
      sourceLabel: `${openReceivablesEntries.length} título(s) a receber em aberto`,
    },
    {
      key: 'operating_result',
      label: 'Resultado operacional',
      valueCents: operatingResultCents,
      count: totalCompletedUnits,
      formula: 'Receita líquida - Taxas - CMV - Comissões - Despesas operacionais',
      sourceLabel: `Despesas lançadas: ${fmtBRLCents(operationalExpensesCents)}`,
    },
  ];

  return {
    startDate,
    endDate,
    avgAppointmentTicketCents,
    avgSaleTicketCents,
    avgClientTicketCents,
    grossRevenueCents,
    netRevenueCents,
    receivedCents,
    pendingCents,
    operatingResultCents,
    completedAppointmentsCount: completedApptsAll.length,
    completedSalesCount: completedSales.length,
    distinctClientsCount,
    emptySalesMessage,
    metrics,
  };
}


