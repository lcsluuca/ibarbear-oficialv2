import type {
  Appointment,
  CashClosingAlert,
  CashMovement,
  CashRegister,
  CommissionRule,
  CrmConfig,
  DayKey,
  DiscountApprovalAudit,
  FinanceConfig,
  FinancialEntry,
  IntegrityCheckResult,
  OrderRecord,
  PaymentMethod,
  PermissionMatrix,
  ProgressiveTier,
  WeeklySchedule,
} from '../../types/index.ts';
import type { FirestoreDriver } from '../providers/firestore/client.ts';

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface PaginationInput {
  limit?: number;
  cursor?: string | null;
}

export interface UserEntity {
  id: number;
  legacyId?: number;
  uid: string;
  email: string;
  name: string;
  passwordHash: string | null;
  emailVerified: boolean;
  role: 'owner' | 'superadmin';
  avatarUrl: string | null;
  tokenVersion: number;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  passwordChangedAt: Date | null;
  createdAt: Date;
}

export interface BarbershopEntity {
  id: number;
  legacyId?: number;
  ownerId: number;
  name: string;
  slug: string;
  description: string;
  logoUrl: string | null;
  coverUrl: string | null;
  galleryJson: string[];
  accentColor: string;
  themeStyle: string;
  phone: string;
  whatsapp: string;
  email: string;
  instagram: string;
  address: string;
  city: string;
  state: string;
  timezone: string;
  businessHoursJson: WeeklySchedule;
  crmConfigJson: CrmConfig | null;
  financeConfigJson: FinanceConfig | null;
  showProducts: boolean;
  onboardingStep: number;
  onboardingCompleted: boolean;
  isDemo: boolean;
  isSandbox: boolean;
  sandboxParentShopId: number | null;
  sandboxLastResetAt: Date | null;
  isPublished: boolean;
  plan: 'trial' | 'monthly' | 'annual';
  subscriptionStatus: string;
  subscriptionExpiresAt: Date;
  mpPreapprovalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TeamMemberEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  userId: number | null;
  professionalId: number | null;
  name: string;
  email: string;
  role: string;
  permissionsJson: Partial<PermissionMatrix> | null;
  isActive: boolean;
  createdAt: Date;
}

export interface ProfessionalEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  name: string;
  displayName: string | null;
  specialty: string;
  bio: string;
  phone: string;
  photoUrl: string | null;
  commissionRate: number;
  cardFeeRate: number;
  deductCardFee: boolean;
  workHoursJson: WeeklySchedule;
  isActive: boolean;
  createdAt: Date;
}

export interface ClientEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  name: string;
  whatsapp: string;
  normalizedPhone: string;
  email: string | null;
  birthDate: string | null;
  photoUrl: string | null;
  notes: string;
  preferences: string;
  preferredProfessionalId: number | null;
  appointmentRemindersConsent: boolean;
  promoConsent: boolean;
  promoConsentAt: Date | null;
  promoConsentSource: string | null;
  promoConsentBy: number | null;
  photoConsent: boolean;
  photoConsentAt: Date | null;
  photoConsentSource: string | null;
  photoConsentBy: number | null;
  creditBalanceCents: number;
  status: 'active' | 'inactive' | 'blocked';
  tagsJson: string[];
  sharedPhoneFlag: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  name: string;
  description: string;
  category: string;
  priceCents: number;
  durationMinutes: number;
  defaultCommissionRate: number | null;
  isActive: boolean;
  createdAt: Date;
}

export interface ProductEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  name: string;
  category: string;
  description: string;
  photoUrl: string | null;
  barcode: string | null;
  costCents: number;
  priceCents: number;
  stockQuantity: number;
  minStock: number;
  isActive: boolean;
  showOnPublic: boolean;
  createdAt: Date;
}

export interface StockMovementEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  productId: number;
  type: 'in' | 'out' | 'adjustment';
  quantity: number;
  reason: string;
  createdBy: number | null;
  createdAt: Date;
}

export interface AppointmentEntity {
  id: number;
  legacyId?: number;
  code: string;
  barbershopId: number;
  professionalId: number;
  serviceId: number;
  clientId: number | null;
  serviceNameSnapshot: string;
  priceCentsSnapshot: number;
  durationMinutesSnapshot: number;
  commissionRateSnapshot: number;
  cardFeeRateSnapshot: number;
  deductCardFeeSnapshot: boolean;
  paymentMethod: PaymentMethod | string;
  paymentStatus: Appointment['paymentStatus'];
  clientName: string;
  clientWhatsapp: string;
  clientEmail: string | null;
  notes: string;
  date: string;
  startMinutes: number;
  endMinutes: number;
  originalDate: string | null;
  originalStartMinutes: number | null;
  effectiveDate: string | null;
  effectiveStartMinutes: number | null;
  effectiveCompletedAt: Date | null;
  anticipatedByUserId: number | null;
  anticipationReason: string | null;
  status: Appointment['status'];
  source: 'public' | 'admin';
  createdAt: Date;
  updatedAt: Date;
}

export interface CommissionPayoutEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  code: string;
  professionalId: number;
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
  cashRegisterId: number | null;
  paymentMethod: string | null;
  notes: string;
  itemIdsJson: string[];
  paidAt: Date | null;
  createdByUserId: number | null;
  createdAt: Date;
}

export interface AuditLogEntity {
  id: number;
  legacyId?: number;
  barbershopId: number | null;
  userId: number | null;
  actorName: string;
  actorRole: string;
  module: string;
  action: string;
  entityType: string;
  entityId: string | null;
  reason: string | null;
  beforeJson: Record<string, unknown> | null;
  afterJson: Record<string, unknown> | null;
  detailsJson: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  isSandbox: boolean;
  createdAt: Date;
}

export interface IntegrityReportEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  runByUserId: number | null;
  runByName: string;
  overallStatus: 'ok' | 'warning' | 'critical';
  okCount: number;
  warningCount: number;
  criticalCount: number;
  checksJson: IntegrityCheckResult[];
  createdAt: Date;
}

export interface SessionEntity {
  jti: string;
  userId: number | null;
  adminAccountId: number | null;
  kind: 'user' | 'superadmin';
  tokenVersion: number;
  userAgent: string;
  ipAddress: string;
  expiresAt: Date;
  lastSeenAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
  createdAt: Date;
}

export interface AdminAccountEntity {
  id: number;
  legacyId?: number;
  email: string;
  name: string;
  passwordHash: string;
  role: 'global_admin' | 'support_ops';
  mfaEnabled: boolean;
  mfaSecretEnc: string | null;
  mfaRecoveryHashesJson: string[];
  tokenVersion: number;
  failedAttempts: number;
  lockedUntil: Date | null;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionPaymentEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  plan: 'monthly' | 'annual';
  amountCents: number;
  status: string;
  paymentMethod: string;
  idempotencyKey: string;
  mpPaymentId: string | null;
  mpPreferenceId: string | null;
  checkoutUrl: string | null;
  paidAt: Date | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  createdAt: Date;
}

export interface FinancialGoalEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  scope: 'shop' | 'professional';
  professionalId: number | null;
  metric: 'revenue' | 'product_sales' | 'new_clients' | 'avg_ticket';
  periodType: 'daily' | 'weekly' | 'monthly' | 'annual';
  periodKey: string;
  targetValue: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExpenseCategoryEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  name: string;
  type: 'operational' | 'cost_of_goods' | 'tax' | 'commission' | 'fee' | 'other';
  isDefault: boolean;
  color: string;
  createdAt: Date;
}

export interface GiftCardEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  code: string;
  clientId: number | null;
  initialCents: number;
  balanceCents: number;
  status: 'active' | 'used' | 'expired' | 'canceled';
  expiresAt: Date | null;
  createdAt: Date;
}

export type AuthTokenPurpose = 'verify_email' | 'reset_password' | 'change_email' | 'staff_invite';

export interface AuthTokenEntity {
  id: number;
  legacyId?: number;
  userId: number | null;
  email: string;
  purpose: AuthTokenPurpose;
  tokenHash: string;
  attempts: number;
  maxAttempts: number;
  metadataJson: Record<string, unknown> | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export interface ClientNoteEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  clientId: number;
  userId: number | null;
  authorName: string;
  content: string;
  createdAt: Date;
}

export interface ClientCutPhotoEntity {
  id: number;
  legacyId?: number;
  barbershopId: number;
  clientId: number;
  appointmentId: number | null;
  professionalId: number | null;
  imageUrl: string | null;
  imageData: string | null;
  imageMimeType: string | null;
  caption: string;
  consentGranted: boolean;
  isPrivate: boolean;
  takenAt: string;
  createdAt: Date;
}

export interface SupportTicketEntity {
  id: number;
  legacyId?: number;
  name: string;
  email: string;
  subject: string;
  message: string;
  status: string;
  createdAt: Date;
}

export interface PlatformConfigEntity {
  id?: number;
  key: string;
  value: string;
  updatedAt: Date;
}

export interface SystemLogEntity {
  id: number;
  correlationId: string;
  level: string;
  category: string;
  route: string;
  method: string;
  statusCode: number | null;
  durationMs: number | null;
  message: string;
  detailsJson: Record<string, unknown> | null;
  barbershopId: number | null;
  userId: number | null;
  createdAt: Date;
}

export interface ClientErrorLogEntity {
  id: number;
  barbershopId: number | null;
  userId: number | null;
  severity: string;
  correlationId: string;
  route: string;
  message: string;
  stack: string;
  userAgent: string;
  createdAt: Date;
}

// ---------------------------------------------------------------------------
// 24 REPOSITORY INTERFACES
// ---------------------------------------------------------------------------

export interface UserRepository {
  findById(id: number): Promise<UserEntity | null>;
  findByUid(uid: string): Promise<UserEntity | null>;
  findByEmail(email: string): Promise<UserEntity | null>;
  create(input: Omit<UserEntity, 'id' | 'createdAt'>): Promise<UserEntity>;
  update(id: number, patch: Partial<UserEntity>): Promise<UserEntity | null>;
  upsertFromFirebase(input: {
    uid: string;
    email: string;
    name: string;
    emailVerified: boolean;
    avatarUrl: string | null;
    isAdmin: boolean;
  }): Promise<UserEntity | null>;
  incrementTokenVersion(id: number): Promise<number>;
}

export interface BarbershopRepository {
  findById(id: number): Promise<BarbershopEntity | null>;
  findBySlug(slug: string): Promise<BarbershopEntity | null>;
  findByOwner(ownerId: number): Promise<BarbershopEntity[]>;
  findSandboxByParent(ownerId: number, parentShopId: number): Promise<BarbershopEntity | null>;
  listAll(page?: PaginationInput): Promise<CursorPage<BarbershopEntity>>;
  create(input: Omit<BarbershopEntity, 'id' | 'createdAt' | 'updatedAt'>): Promise<BarbershopEntity>;
  update(id: number, patch: Partial<BarbershopEntity>): Promise<BarbershopEntity | null>;
}

export interface TeamRepository {
  listByShop(barbershopId: number): Promise<TeamMemberEntity[]>;
  findActiveByUser(barbershopId: number, userId: number): Promise<TeamMemberEntity | null>;
  create(input: Omit<TeamMemberEntity, 'id' | 'createdAt'>): Promise<TeamMemberEntity>;
  update(barbershopId: number, id: number, patch: Partial<TeamMemberEntity>): Promise<TeamMemberEntity | null>;
  deactivate(barbershopId: number, id: number): Promise<boolean>;
}

export interface ClientRepository {
  listByShop(barbershopId: number, page?: PaginationInput): Promise<CursorPage<ClientEntity>>;
  findById(barbershopId: number, id: number): Promise<ClientEntity | null>;
  findByNormalizedPhone(barbershopId: number, phone: string): Promise<ClientEntity | null>;
  create(input: Omit<ClientEntity, 'id' | 'createdAt' | 'updatedAt'>): Promise<ClientEntity>;
  update(barbershopId: number, id: number, patch: Partial<ClientEntity>): Promise<ClientEntity | null>;
  remove(barbershopId: number, id: number): Promise<boolean>;
}

export interface ProfessionalRepository {
  listByShop(barbershopId: number, onlyActive?: boolean): Promise<ProfessionalEntity[]>;
  findById(barbershopId: number, id: number): Promise<ProfessionalEntity | null>;
  create(input: Omit<ProfessionalEntity, 'id' | 'createdAt'>): Promise<ProfessionalEntity>;
  update(barbershopId: number, id: number, patch: Partial<ProfessionalEntity>): Promise<ProfessionalEntity | null>;
  remove(barbershopId: number, id: number): Promise<boolean>;
}

export interface AppointmentRepository {
  listByShop(
    barbershopId: number,
    filters?: { date?: string; startDate?: string; endDate?: string; limit?: number; cursor?: string | null },
  ): Promise<CursorPage<AppointmentEntity>>;
  listByClient(barbershopId: number, clientId: number): Promise<AppointmentEntity[]>;
  findById(barbershopId: number, id: number): Promise<AppointmentEntity | null>;
  findByCode(barbershopId: number, code: string): Promise<AppointmentEntity | null>;
  createAtomic(params: {
    barbershopId: number;
    professionalId: number;
    serviceId: number;
    date: string;
    startMinutes: number;
    endMinutes: number;
    payload: Omit<AppointmentEntity, 'id' | 'code' | 'createdAt' | 'updatedAt'>;
    allowOverlapCheck?: boolean;
  }): Promise<AppointmentEntity>;
  rescheduleAtomic(params: {
    barbershopId: number;
    appointmentId: number;
    targetProfessionalId: number;
    targetDate: string;
    targetStartMinutes: number;
    targetEndMinutes: number;
    patch: Partial<AppointmentEntity>;
  }): Promise<AppointmentEntity | null>;
  updateStatus(barbershopId: number, id: number, patch: Partial<AppointmentEntity>): Promise<AppointmentEntity | null>;
  remove(barbershopId: number, id: number): Promise<boolean>;
}

export interface ServiceRepository {
  listByShop(barbershopId: number, onlyActive?: boolean): Promise<ServiceEntity[]>;
  findById(barbershopId: number, id: number): Promise<ServiceEntity | null>;
  create(input: Omit<ServiceEntity, 'id' | 'createdAt'>): Promise<ServiceEntity>;
  update(barbershopId: number, id: number, patch: Partial<ServiceEntity>): Promise<ServiceEntity | null>;
  remove(barbershopId: number, id: number): Promise<boolean>;
}

export interface ProductRepository {
  listByShop(barbershopId: number, onlyActive?: boolean): Promise<ProductEntity[]>;
  findById(barbershopId: number, id: number): Promise<ProductEntity | null>;
  create(input: Omit<ProductEntity, 'id' | 'createdAt'>): Promise<ProductEntity>;
  update(barbershopId: number, id: number, patch: Partial<ProductEntity>): Promise<ProductEntity | null>;
  remove(barbershopId: number, id: number): Promise<boolean>;
}

export interface InventoryRepository {
  listMovements(barbershopId: number, productId?: number, limit?: number): Promise<StockMovementEntity[]>;
  adjustStockAtomic(params: {
    barbershopId: number;
    productId: number;
    type: 'in' | 'out' | 'adjustment';
    quantity: number;
    reason: string;
    createdBy: number | null;
    allowNegativeStock?: boolean;
  }): Promise<{ product: ProductEntity; movement: StockMovementEntity }>;
}

export interface OrderRepository {
  listByShop(
    barbershopId: number,
    filters?: { status?: string; effectiveDate?: string; limit?: number; cursor?: string | null },
  ): Promise<CursorPage<OrderRecord>>;
  findById(barbershopId: number, orderId: number): Promise<OrderRecord | null>;
  findByIdempotencyKey(barbershopId: number, key: string): Promise<OrderRecord | null>;
}

export interface PaymentRepository {
  listByOrder(barbershopId: number, orderId: number): Promise<OrderRecord['payments']>;
  listByShop(barbershopId: number, limit?: number): Promise<OrderRecord['payments']>;
}

export interface CashRegisterRepository {
  listByShop(barbershopId: number, limit?: number): Promise<CashRegister[]>;
  findOpen(barbershopId: number): Promise<CashRegister | null>;
  findById(barbershopId: number, id: number): Promise<CashRegister | null>;
  listMovements(barbershopId: number, cashRegisterId: number): Promise<CashMovement[]>;
}

export interface CommissionRepository {
  listRules(barbershopId: number): Promise<CommissionRule[]>;
  createRule(
    barbershopId: number,
    input: Omit<CommissionRule, 'id' | 'barbershopId' | 'createdAt'>,
  ): Promise<CommissionRule>;
  deleteRule(barbershopId: number, id: number): Promise<boolean>;
  listPayouts(barbershopId: number): Promise<CommissionPayoutEntity[]>;
}

export interface FinancialRepository {
  listCategories(barbershopId: number): Promise<ExpenseCategoryEntity[]>;
  createCategory(
    barbershopId: number,
    input: Omit<ExpenseCategoryEntity, 'id' | 'barbershopId' | 'createdAt'>,
  ): Promise<ExpenseCategoryEntity>;
  ensureDefaultCategories(barbershopId: number): Promise<void>;
  listEntries(barbershopId: number, kind?: 'payable' | 'receivable'): Promise<FinancialEntry[]>;
  findEntryById(barbershopId: number, id: number): Promise<FinancialEntry | null>;
  createEntry(
    barbershopId: number,
    input: Omit<FinancialEntry, 'id' | 'barbershopId' | 'createdAt'>,
  ): Promise<FinancialEntry>;
  updateEntry(barbershopId: number, id: number, patch: Partial<FinancialEntry>): Promise<FinancialEntry | null>;
  listGoals(barbershopId: number): Promise<FinancialGoalEntity[]>;
  createGoal(
    barbershopId: number,
    input: Omit<FinancialGoalEntity, 'id' | 'barbershopId' | 'createdAt' | 'updatedAt'>,
  ): Promise<FinancialGoalEntity>;
  deleteGoal(barbershopId: number, id: number): Promise<boolean>;
  listGiftCards(barbershopId: number): Promise<GiftCardEntity[]>;
  findGiftCardByCode(barbershopId: number, code: string): Promise<GiftCardEntity | null>;
  createGiftCard(
    barbershopId: number,
    input: Omit<GiftCardEntity, 'id' | 'barbershopId' | 'createdAt'>,
  ): Promise<GiftCardEntity>;
  updateGiftCard(barbershopId: number, id: number, patch: Partial<GiftCardEntity>): Promise<GiftCardEntity | null>;
}

export interface SubscriptionRepository {
  findPaymentById(id: number): Promise<SubscriptionPaymentEntity | null>;
  findPaymentByIdempotencyKey(key: string): Promise<SubscriptionPaymentEntity | null>;
  listPaymentsByShop(barbershopId: number): Promise<SubscriptionPaymentEntity[]>;
  createPaymentIntent(
    input: Omit<SubscriptionPaymentEntity, 'id' | 'createdAt'>,
  ): Promise<SubscriptionPaymentEntity>;
  updatePayment(id: number, patch: Partial<SubscriptionPaymentEntity>): Promise<SubscriptionPaymentEntity | null>;
}

export interface AuditRepository {
  append(input: Omit<AuditLogEntity, 'id' | 'createdAt'>): Promise<AuditLogEntity>;
  listByShop(
    barbershopId: number,
    filters?: { module?: string; entityType?: string; startDate?: string; endDate?: string; limit?: number },
  ): Promise<AuditLogEntity[]>;
}

export interface IntegrityRepository {
  saveReport(input: Omit<IntegrityReportEntity, 'id' | 'createdAt'>): Promise<IntegrityReportEntity>;
  listReports(barbershopId: number, limit?: number): Promise<IntegrityReportEntity[]>;
}

export interface SessionRepository {
  create(input: Omit<SessionEntity, 'createdAt' | 'lastSeenAt'>): Promise<SessionEntity>;
  findByJti(jti: string): Promise<SessionEntity | null>;
  listActiveByUser(userId: number): Promise<SessionEntity[]>;
  listByUser(userId: number, limit?: number): Promise<SessionEntity[]>;
  touchLastSeen(jti: string): Promise<void>;
  revokeByJti(jti: string, reason: string): Promise<void>;
  revokeAllForUser(userId: number, reason: string, exceptJti?: string): Promise<number>;
  revokeAllForAdmin(adminAccountId: number, reason: string): Promise<number>;
}

export interface SuperAdminRepository {
  listAccounts(): Promise<AdminAccountEntity[]>;
  findByEmail(email: string): Promise<AdminAccountEntity | null>;
  findById(id: number): Promise<AdminAccountEntity | null>;
  createAccount(
    input: Omit<AdminAccountEntity, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<AdminAccountEntity>;
  updateAccount(id: number, patch: Partial<AdminAccountEntity>): Promise<AdminAccountEntity | null>;
  incrementTokenVersion(id: number): Promise<number>;
}

export interface AuthTokenRepository {
  issue(params: {
    userId?: number | null;
    email: string;
    purpose: AuthTokenPurpose;
    tokenHash: string;
    ttlMinutes: number;
    maxAttempts: number;
    metadataJson?: Record<string, unknown> | null;
  }): Promise<AuthTokenEntity>;
  verifyAndConsume(params: {
    email?: string;
    purpose: AuthTokenPurpose;
    tokenHash: string;
  }): Promise<{
    valid: boolean;
    reason?: 'not_found' | 'expired' | 'already_used' | 'max_attempts';
    record?: AuthTokenEntity;
  }>;
}

export interface CrmRepository {
  listNotes(barbershopId: number, clientId: number): Promise<ClientNoteEntity[]>;
  addNote(input: Omit<ClientNoteEntity, 'id' | 'createdAt'>): Promise<ClientNoteEntity>;
  listCutPhotos(barbershopId: number, clientId: number): Promise<ClientCutPhotoEntity[]>;
  findCutPhoto(barbershopId: number, photoId: number): Promise<ClientCutPhotoEntity | null>;
  addCutPhoto(input: Omit<ClientCutPhotoEntity, 'id' | 'createdAt'>): Promise<ClientCutPhotoEntity>;
  deleteCutPhoto(barbershopId: number, photoId: number): Promise<boolean>;
}

export interface SupportRepository {
  createTicket(input: Omit<SupportTicketEntity, 'id' | 'createdAt'>): Promise<SupportTicketEntity>;
  listTickets(limit?: number): Promise<SupportTicketEntity[]>;
}

export interface PlatformConfigRepository {
  getValue(key: string): Promise<string | null>;
  setValue(key: string, value: string): Promise<PlatformConfigEntity>;
}

export interface TelemetryRepository {
  recordSystemLog(input: Omit<SystemLogEntity, 'id' | 'createdAt'>): Promise<SystemLogEntity>;
  listSystemLogs(filters: {
    level?: string;
    category?: string;
    search?: string;
    page: number;
    pageSize: number;
  }): Promise<{ items: SystemLogEntity[]; total: number }>;
  listRecentAlerts(sinceDate: Date, limit?: number): Promise<SystemLogEntity[]>;
  recordClientError(input: Omit<ClientErrorLogEntity, 'id' | 'createdAt'>): Promise<ClientErrorLogEntity>;
  listClientErrors(limit?: number): Promise<ClientErrorLogEntity[]>;
  getHealthMetrics24h(): Promise<{
    systemErrors24h: number;
    clientErrors24h: number;
    criticalLastHour: number;
    activeSessions: number;
    totalBarbershops: number;
  }>;
}

export interface DatabaseContext {
  provider: 'postgres' | 'firestore';
  readonly firestoreDriver?: FirestoreDriver;
  users: UserRepository;
  barbershops: BarbershopRepository;
  team: TeamRepository;
  clients: ClientRepository;
  professionals: ProfessionalRepository;
  appointments: AppointmentRepository;
  services: ServiceRepository;
  products: ProductRepository;
  inventory: InventoryRepository;
  orders: OrderRepository;
  payments: PaymentRepository;
  cashRegisters: CashRegisterRepository;
  commissions: CommissionRepository;
  financial: FinancialRepository;
  subscriptions: SubscriptionRepository;
  audit: AuditRepository;
  integrity: IntegrityRepository;
  sessions: SessionRepository;
  superadmin: SuperAdminRepository;
  authTokens: AuthTokenRepository;
  crm: CrmRepository;
  support: SupportRepository;
  platformConfig: PlatformConfigRepository;
  telemetry: TelemetryRepository;
}

export type { CashClosingAlert, DayKey, DiscountApprovalAudit, ProgressiveTier };
