export type DayKey = '0' | '1' | '2' | '3' | '4' | '5' | '6'; // 0 = Domingo, 6 = Sábado

export interface DaySchedule {
  enabled: boolean;
  open: string; // "HH:MM"
  close: string; // "HH:MM"
  breakStart?: string; // "HH:MM"
  breakEnd?: string; // "HH:MM"
}

export type WeeklySchedule = Record<DayKey, DaySchedule>;

export type AppointmentStatus =
  | 'pending'
  | 'confirmed'
  | 'in_progress'
  | 'awaiting_payment'
  | 'completed'
  | 'canceled'
  | 'no_show';

export type PaymentMethod =
  | 'cash'
  | 'pix'
  | 'credit'
  | 'debit'
  | 'transfer'
  | 'voucher'
  | 'store_credit'
  | 'pending';

export type PlanType = 'trial' | 'monthly' | 'annual';
export type SubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'pending'
  | 'past_due'
  | 'expired'
  | 'canceled';

export type ThemeMode = 'light' | 'dark';
export type AdminModule =
  | 'hoje'
  | 'agenda'
  | 'clientes'
  | 'equipe'
  | 'servicos'
  | 'produtos'
  | 'financeiro'
  | 'espaco'
  | 'assinatura';

export type FinanceSection =
  | 'visao-geral'
  | 'caixa'
  | 'comandas'
  | 'pdv'
  | 'receitas'
  | 'despesas'
  | 'contas-pagar'
  | 'contas-receber'
  | 'comissoes'
  | 'metas'
  | 'inteligencia'
  | 'integridade'
  | 'auditoria'
  | 'sandbox'
  | 'relatorios'
  | 'configuracoes';

export type TeamRole = 'owner' | 'manager' | 'reception' | 'barber' | 'financial' | 'auditor';

export interface PermissionMatrix {
  viewFullFinance: boolean;
  openCashRegister: boolean;
  closeCashRegister: boolean;
  createSales: boolean;
  viewOwnCommissions: boolean;
  viewProfit: boolean;
  registerExpenses: boolean;
  authorizeRefunds: boolean;
  editFinanceRules: boolean;
  viewAuditCenter: boolean;
  runIntegrityChecks: boolean;
  manageSandbox: boolean;
  approveCashDivergence: boolean;
  exportReports: boolean;
  manageGoals: boolean;
  closeCommissions: boolean;
  manageTeamPermissions: boolean;
  viewVerifiableAi: boolean;
}

export interface CardFeeRule {
  id: string;
  acquirer: string;
  brand: string;
  modality: 'credit' | 'debit';
  installments: number; // 1..12
  feeRateBps: number; // 250 = 2.50%
  settlementDays: number; // D+1, D+30...
  anticipationFeeBps: number; // 0 = disabled
  isActive: boolean;
}

export interface FinanceConfig {
  enabledPaymentMethods: Record<PaymentMethod, boolean>;
  cardFeeRules: CardFeeRule[];
  salesTaxRateBps: number; // 600 = 6.00%
  maxDiscountPercent: number; // e.g. 20
  allowExceptionalDiscounts?: boolean;
  requireDiscountReason?: boolean;
  allowOwnerDiscountOverride?: boolean;
  maxExceptionalDiscountPercent?: number;
  discountApproverRoles?: TeamRole[];
  requireCashOpenForPos: boolean;
  autoOpenTabOnStart: boolean;
  allowNegativeStock: boolean;
  defaultProductCommissionRate: number; // 0..100
  rolePermissions: Record<Exclude<TeamRole, 'owner'>, PermissionMatrix>;
  paymentRulesConfigured?: boolean;
  publicLinkSharedAt?: string | null;
}

export interface DiscountApprovalAudit {
  originalSubtotalCents: number;
  allowedPercent: number;
  maxAllowedCents: number;
  requestedDiscountCents: number;
  approvedDiscountCents: number;
  reason: string;
  requesterUserId: number | null;
  requesterName: string;
  approverUserId: number | null;
  approverName: string;
  approverRole: TeamRole;
  approvedAt: string;
  orderId: number | null;
  orderCode?: string | null;
}

export type ClientStatus = 'active' | 'inactive' | 'blocked';
export type ClientSegment =
  | 'new'
  | 'recurring'
  | 'vip'
  | 'return_soon'
  | 'at_risk'
  | 'inactive'
  | 'birthday';

export interface WhatsAppTemplates {
  returnReminder: string;
  birthday: string;
  availableSlot: string;
}

export interface CrmConfig {
  recurringMinVisits: number;
  recurringWindowDays: number;
  vipMinVisits: number;
  vipMinSpentCents: number;
  inactiveDays: number;
  returnSoonWindowDays: number;
  customTags: string[];
  templates: WhatsAppTemplates;
}

export interface ClientRecord {
  id: number;
  barbershopId: number;
  name: string;
  whatsapp: string;
  normalizedPhone: string;
  email: string | null;
  birthDate: string | null; // YYYY-MM-DD
  photoUrl: string | null;
  notes: string;
  preferences: string;
  preferredProfessionalId: number | null;
  appointmentRemindersConsent: boolean;
  promoConsent: boolean;
  promoConsentAt: string | null;
  promoConsentSource: string | null;
  promoConsentBy: number | null;
  photoConsent: boolean;
  photoConsentAt: string | null;
  photoConsentSource: string | null;
  photoConsentBy: number | null;
  creditBalanceCents: number;
  status: ClientStatus;
  tagsJson: string[];
  sharedPhoneFlag: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClientCutPhoto {
  id: number;
  barbershopId: number;
  clientId: number;
  appointmentId: number | null;
  professionalId: number | null;
  professionalName?: string | null;
  serviceName?: string | null;
  imageUrl: string | null;
  hasBinaryData: boolean;
  caption: string;
  consentGranted: boolean;
  isPrivate: boolean;
  takenAt: string; // YYYY-MM-DD
  createdAt: string;
}

export interface ClientActivityNote {
  id: number;
  barbershopId: number;
  clientId: number;
  userId: number | null;
  authorName: string;
  content: string;
  createdAt: string;
}

export interface ClientSummary extends ClientRecord {
  lastVisitDate: string | null;
  nextAppointmentDate: string | null;
  nextAppointmentMinutes: number | null;
  favoriteProfessionalId: number | null;
  favoriteProfessionalName: string | null;
  favoriteServiceName: string | null;
  completedCount: number;
  totalAppointmentsCount: number;
  canceledCount: number;
  noShowCount: number;
  totalSpentCents: number;
  averageTicketCents: number;
  averageFrequencyDays: number | null;
  daysSinceLastVisit: number | null;
  daysUntilExpectedReturn: number | null;
  segments: ClientSegment[];
}

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: 'owner' | 'superadmin';
  emailVerified: boolean;
  avatarUrl: string | null;
  createdAt: string;
}

export interface Barbershop {
  id: number;
  ownerId: number;
  name: string;
  slug: string;
  description: string;
  logoUrl: string | null;
  coverUrl: string | null;
  galleryJson: string[];
  accentColor: string;
  themeStyle: 'minimal' | 'editorial' | 'contrast';
  phone: string;
  whatsapp: string;
  email: string;
  instagram: string;
  address: string;
  city: string;
  state: string;
  businessHoursJson: WeeklySchedule;
  crmConfigJson?: CrmConfig | null;
  financeConfigJson?: FinanceConfig | null;
  showProducts: boolean;
  onboardingStep: number;
  onboardingCompleted: boolean;
  isDemo: boolean;
  isSandbox?: boolean;
  sandboxParentShopId?: number | null;
  sandboxLastResetAt?: string | null;
  isPublished: boolean;
  plan: PlanType;
  subscriptionStatus: SubscriptionStatus;
  subscriptionExpiresAt: string;
  createdAt: string;
}

export interface Professional {
  id: number;
  barbershopId: number;
  name: string;
  displayName?: string | null;
  specialty: string;
  bio: string;
  phone: string;
  photoUrl: string | null;
  commissionRate: number; // 0-100
  cardFeeRate: number; // basis points (250 = 2.50%)
  deductCardFee: boolean;
  workHoursJson: WeeklySchedule;
  isActive: boolean;
  createdAt: string;
}

export interface ServiceItem {
  id: number;
  barbershopId: number;
  name: string;
  description: string;
  category: string;
  priceCents: number;
  durationMinutes: number;
  defaultCommissionRate?: number | null;
  isActive: boolean;
  createdAt: string;
}

export interface ProductItem {
  id: number;
  barbershopId: number;
  name: string;
  category: string;
  description: string;
  photoUrl: string | null;
  barcode?: string | null;
  costCents: number;
  priceCents: number;
  stockQuantity: number;
  minStock: number;
  isActive: boolean;
  showOnPublic: boolean;
  createdAt: string;
}

export interface StockMovement {
  id: number;
  productId: number;
  type: 'in' | 'out' | 'adjustment';
  quantity: number;
  reason: string;
  createdAt: string;
}

export interface Appointment {
  id: number;
  code: string;
  barbershopId: number;
  professionalId: number;
  serviceId: number;
  clientId?: number | null;
  serviceNameSnapshot: string;
  priceCentsSnapshot: number;
  durationMinutesSnapshot: number;
  commissionRateSnapshot: number;
  cardFeeRateSnapshot: number;
  deductCardFeeSnapshot: boolean;
  paymentMethod: PaymentMethod;
  paymentStatus?: 'unpaid' | 'partial' | 'paid' | 'refunded';
  clientName: string;
  clientWhatsapp: string;
  clientEmail: string | null;
  notes: string;
  date: string; // YYYY-MM-DD
  startMinutes: number;
  endMinutes: number;
  originalDate?: string | null;
  originalStartMinutes?: number | null;
  effectiveDate?: string | null;
  effectiveStartMinutes?: number | null;
  effectiveCompletedAt?: string | null;
  anticipatedByUserId?: number | null;
  anticipationReason?: string | null;
  status: AppointmentStatus;
  source: 'public' | 'admin';
  createdAt: string;
  professionalName?: string;
  professionalDisplayName?: string;
  professionalPhoto?: string | null;
}

export interface CashRegister {
  id: number;
  barbershopId: number;
  code: string;
  status: 'open' | 'closed';
  openedByUserId: number | null;
  openedByName: string;
  openedAt: string;
  openingBalanceCents: number;
  openingNotes: string;
  closedByUserId: number | null;
  closedByName: string | null;
  closedAt: string | null;
  expectedCashCents: number;
  countedCashCents: number | null;
  divergenceCents: number | null;
  divergenceReason: string | null;
  blindMode?: boolean;
  denominationsJson?: Record<string, number> | null;
  alertsSnapshotJson?: CashClosingAlert[] | null;
  approvedByUserId?: number | null;
  approvedByName?: string | null;
  summaryJson: Record<string, unknown> | null;
}

export interface CashClosingAlert {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
  affectedCount?: number;
  amountCents?: number;
}

export interface CashMovement {
  id: number;
  barbershopId: number;
  cashRegisterId: number;
  type: 'opening' | 'sale_in' | 'manual_in' | 'manual_out' | 'bleed' | 'supply' | 'refund' | 'adjustment';
  method: PaymentMethod;
  amountCents: number;
  netAmountCents: number;
  feeCents: number;
  settled: boolean;
  reason: string;
  originOrDest: string;
  referenceType: string | null;
  referenceId: string | null;
  createdByUserId: number | null;
  createdByName: string;
  createdAt: string;
}

export interface OrderItemRecord {
  id: number;
  orderId: number;
  itemType: 'service' | 'product';
  serviceId: number | null;
  productId: number | null;
  professionalId: number | null;
  professionalName?: string | null;
  descriptionSnapshot: string;
  quantity: number;
  unitPriceCents: number;
  costCentsSnapshot: number;
  discountCents: number;
  totalCents: number;
  commissionRateSnapshot: number;
  commissionFixedCents: number;
  commissionCents: number;
  commissionRuleSource: string;
  returnedQuantity: number;
  restockedQuantity: number;
}

export interface OrderPaymentRecord {
  id: number;
  orderId: number;
  cashRegisterId: number | null;
  method: PaymentMethod;
  amountCents: number;
  appliedPaymentCents?: number;
  tenderedCents: number;
  changeCents: number;
  refundedCents?: number;
  correlationId?: string | null;
  cardBrand: string | null;
  cardAcquirer: string | null;
  installments: number;
  feeRateBps: number;
  anticipationFeeBps: number;
  feeCents: number;
  netAmountCents: number;
  settlementDays: number;
  expectedSettlementDate: string;
  settlementStatus: 'settled' | 'pending';
  origin: 'manual' | 'provider';
  status: 'active' | 'refunded';
  refundReason: string | null;
  paidAt: string;
}

export interface OrderRecord {
  id: number;
  barbershopId: number;
  code: string;
  type: 'tab' | 'pos';
  status: 'open' | 'in_progress' | 'awaiting_payment' | 'partial' | 'paid' | 'canceled' | 'refunded';
  clientId: number | null;
  clientName: string;
  appointmentId: number | null;
  professionalId: number | null;
  professionalName: string | null;
  subtotalCents: number;
  discountCents: number;
  discountReason: string;
  discountApprovedByUserId?: number | null;
  discountApprovedByName?: string | null;
  discountApprovalJson?: DiscountApprovalAudit | null;
  surchargeCents?: number;
  tipCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  refundedCents?: number;
  balanceCents: number;
  correlationId?: string | null;
  notes: string;
  cancelReason: string | null;
  effectiveDate: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItemRecord[];
  payments: OrderPaymentRecord[];
}

export interface ExpenseCategory {
  id: number;
  barbershopId: number;
  name: string;
  type: 'operational' | 'cost_of_goods' | 'tax' | 'commission' | 'fee' | 'other';
  isDefault: boolean;
  color: string;
}

export interface FinancialEntry {
  id: number;
  barbershopId: number;
  kind: 'payable' | 'receivable';
  categoryId: number | null;
  categoryName?: string | null;
  categoryType?: ExpenseCategory['type'] | null;
  description: string;
  counterparty: string;
  amountCents: number;
  paidAmountCents: number;
  interestCents: number;
  fineCents: number;
  discountCents: number;
  competenceDate: string;
  dueDate: string;
  paidDate: string | null;
  paymentMethod: PaymentMethod | null;
  recurrence: 'once' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'semiannual' | 'annual';
  recurrenceGroupId: string | null;
  recurrenceSeq: number;
  status: 'pending' | 'partial' | 'paid' | 'overdue' | 'canceled';
  orderId: number | null;
  appointmentId: number | null;
  cashRegisterId: number | null;
  receiptUrl: string | null;
  notes: string;
  isSystemGenerated: boolean;
  createdAt: string;
}

export interface ProgressiveTier {
  minRevenueCents: number;
  ratePercent: number;
}

export interface CommissionRule {
  id: number;
  barbershopId: number;
  professionalId: number | null;
  itemType: 'service' | 'product';
  serviceId: number | null;
  productId: number | null;
  ruleType: 'percent' | 'fixed';
  percentRate: number;
  fixedCents: number;
  progressiveTiersJson: ProgressiveTier[];
  dayKeysJson: DayKey[];
  startHour: string | null;
  endHour: string | null;
  priority: number;
  isActive: boolean;
  createdAt: string;
}

export interface CommissionPayout {
  id: number;
  barbershopId: number;
  code: string;
  professionalId: number;
  professionalName?: string;
  periodStart: string;
  periodEnd: string;
  grossCents: number;
  cardFeeCents: number;
  advanceCents: number;
  commissionCents: number;
  netPayoutCents: number;
  servicesCount: number;
  productsCount: number;
  status: 'pending' | 'paid' | 'canceled';
  financialEntryId: number | null;
  paymentMethod: PaymentMethod | null;
  notes: string;
  paidAt: string | null;
  createdAt: string;
}

export interface FinancialGoal {
  id: number;
  barbershopId: number;
  scope: 'shop' | 'professional';
  professionalId: number | null;
  metric: 'revenue' | 'product_sales' | 'new_clients' | 'avg_ticket';
  periodType: 'daily' | 'weekly' | 'monthly' | 'annual';
  periodKey: string;
  targetValue: number; // cents for monetary metrics, count for new_clients
  isActive: boolean;
  createdAt: string;
}

export interface TeamMemberRecord {
  id: number;
  barbershopId: number;
  userId: number | null;
  professionalId: number | null;
  name: string;
  email: string;
  role: TeamRole;
  permissionsJson: Partial<PermissionMatrix> | null;
  isActive: boolean;
  createdAt: string;
}

export interface AuditLogEntry {
  id: number;
  barbershopId: number | null;
  userId: number | null;
  actorName?: string;
  actorRole?: string;
  module?: string;
  action: string;
  entityType: string;
  entityId: string | null;
  reason?: string | null;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
  detailsJson: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  isSandbox?: boolean;
  createdAt: string;
}

export type IntegrityCheckSeverity = 'ok' | 'warning' | 'critical' | 'unverifiable';

export interface IntegrityCheckResult {
  id: string; // INT-01..INT-040
  category:
    | 'caixa'
    | 'comandas'
    | 'pagamentos'
    | 'estoque'
    | 'lancamentos'
    | 'comissoes'
    | 'agenda'
    | 'crm'
    | 'isolamento'
    | 'indicadores'
    | 'auditoria';
  title: string;
  description?: string;
  severity: IntegrityCheckSeverity;
  ruleApplied?: string;
  analyzedCount?: number;
  count: number;
  affectedIds: Array<string | number>;
  evidences?: string[];
  financialImpactCents?: number | null;
  explanation: string;
  recommendation: string;
  executedAt?: string;
}

export interface IntegrityReportRecord {
  id: number;
  barbershopId: number;
  runByUserId: number | null;
  runByName: string;
  overallStatus: IntegrityCheckSeverity;
  okCount: number;
  warningCount: number;
  criticalCount: number;
  unverifiableCount?: number;
  checks: IntegrityCheckResult[];
  createdAt: string;
}

export type ConfidenceLevel = 'high' | 'medium' | 'insufficient';

export interface VerifiableInsight {
  id: string;
  title: string;
  severity: 'info' | 'warning' | 'success' | 'danger';
  metricLabel: string;
  metricValue: string;
  formula: string;
  period: string;
  sourceRecordCount: number;
  sourceIds: Array<string | number>;
  confidence: ConfidenceLevel;
  confidenceReason: string;
  detail: string;
  recommendation: string;
  actionSection?: FinanceSection;
}

export interface SandboxStatus {
  isSandbox: boolean;
  parentShopId: number | null;
  hasSandboxShop: boolean;
  sandboxShopId: number | null;
  sandboxSlug: string | null;
  sandboxLastResetAt: string | null;
  counts?: {
    professionals: number;
    services: number;
    products: number;
    clients: number;
    appointments: number;
    orders: number;
    cashRegisters: number;
    financialEntries: number;
  };
}

export interface SubscriptionPayment {
  id: number;
  barbershopId: number;
  plan: 'monthly' | 'annual';
  amountCents: number;
  status: 'pending' | 'approved' | 'rejected' | 'refunded' | 'canceled';
  paymentMethod: string;
  mpPaymentId: string | null;
  checkoutUrl: string | null;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
}

export interface SmartInsight {
  id: string;
  tone: 'info' | 'warning' | 'success' | 'danger';
  title: string;
  detail: string;
  actionModule?: AdminModule;
  actionLabel?: string;
}

export interface WorkspacePayload {
  user: UserProfile;
  barbershop: Barbershop;
  professionals: Professional[];
  services: ServiceItem[];
  products: ProductItem[];
  appointments: Appointment[];
  clients: ClientRecord[];
  payments: SubscriptionPayment[];
  mercadoPagoConfigured: boolean;
  teamRole?: TeamRole;
  permissions?: PermissionMatrix;
  openCashRegister?: CashRegister | null;
  crmVersion?: number;
  isSandbox?: boolean;
  sandboxParentShopId?: number | null;
  appVersion?: string;
}

export interface SuperadminBarbershopRow {
  id: number;
  name: string;
  slug: string;
  ownerName: string;
  ownerEmail: string;
  city: string;
  state: string;
  plan: PlanType;
  subscriptionStatus: SubscriptionStatus;
  subscriptionExpiresAt: string;
  createdAt: string;
  isDemo: boolean;
  isPublished: boolean;
  appointmentCount: number;
  professionalCount: number;
  completedRevenueCents: number;
}
