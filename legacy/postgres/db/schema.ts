import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import type {
  CashClosingAlert,
  CrmConfig,
  DayKey,
  DiscountApprovalAudit,
  FinanceConfig,
  IntegrityCheckResult,
  PermissionMatrix,
  ProgressiveTier,
  WeeklySchedule,
} from '../types/index.ts';

export const DEFAULT_WEEKLY_SCHEDULE: WeeklySchedule = {
  '0': { enabled: false, open: '09:00', close: '14:00' },
  '1': { enabled: false, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '2': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '3': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '4': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '5': { enabled: true, open: '09:00', close: '20:00', breakStart: '12:00', breakEnd: '13:00' },
  '6': { enabled: true, open: '09:00', close: '18:00', breakStart: '13:00', breakEnd: '14:00' },
};

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  emailVerified: boolean('email_verified').notNull().default(false),
  verificationToken: text('verification_token'),
  resetToken: text('reset_token'),
  resetTokenExpiresAt: timestamp('reset_token_expires_at'),
  role: text('role').notNull().default('owner'), // 'owner' | 'superadmin'
  avatarUrl: text('avatar_url'),
  tokenVersion: integer('token_version').notNull().default(1),
  failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until'),
  passwordChangedAt: timestamp('password_changed_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const barbershops = pgTable(
  'barbershops',
  {
    id: serial('id').primaryKey(),
    ownerId: integer('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description').notNull().default(''),
    logoUrl: text('logo_url'),
    coverUrl: text('cover_url'),
    galleryJson: jsonb('gallery_json').$type<string[]>().notNull().default([]),
    accentColor: text('accent_color').notNull().default('#6842FF'),
    themeStyle: text('theme_style').notNull().default('minimal'),
    phone: text('phone').notNull().default(''),
    whatsapp: text('whatsapp').notNull().default(''),
    email: text('email').notNull().default(''),
    instagram: text('instagram').notNull().default(''),
    address: text('address').notNull().default(''),
    city: text('city').notNull().default(''),
    state: text('state').notNull().default(''),
    businessHoursJson: jsonb('business_hours_json')
      .$type<WeeklySchedule>()
      .notNull()
      .default(DEFAULT_WEEKLY_SCHEDULE),
    crmConfigJson: jsonb('crm_config_json').$type<CrmConfig | null>(),
    financeConfigJson: jsonb('finance_config_json').$type<FinanceConfig | null>(),
    showProducts: boolean('show_products').notNull().default(true),
    onboardingStep: integer('onboarding_step').notNull().default(1),
    onboardingCompleted: boolean('onboarding_completed').notNull().default(false),
    isDemo: boolean('is_demo').notNull().default(false),
    isSandbox: boolean('is_sandbox').notNull().default(false),
    sandboxParentShopId: integer('sandbox_parent_shop_id'),
    sandboxLastResetAt: timestamp('sandbox_last_reset_at'),
    isPublished: boolean('is_published').notNull().default(false),
    plan: text('plan').notNull().default('trial'), // 'trial' | 'monthly' | 'annual'
    subscriptionStatus: text('subscription_status').notNull().default('trialing'),
    subscriptionExpiresAt: timestamp('subscription_expires_at').notNull(),
    mpPreapprovalId: text('mp_preapproval_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('barbershops_owner_idx').on(table.ownerId)],
);

export const professionals = pgTable(
  'professionals',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    displayName: text('display_name'),
    specialty: text('specialty').notNull().default(''),
    bio: text('bio').notNull().default(''),
    phone: text('phone').notNull().default(''),
    photoUrl: text('photo_url'),
    commissionRate: integer('commission_rate').notNull().default(50),
    cardFeeRate: integer('card_fee_rate').notNull().default(0),
    deductCardFee: boolean('deduct_card_fee').notNull().default(false),
    workHoursJson: jsonb('work_hours_json')
      .$type<WeeklySchedule>()
      .notNull()
      .default(DEFAULT_WEEKLY_SCHEDULE),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('professionals_shop_idx').on(table.barbershopId)],
);

export const teamMembers = pgTable(
  'team_members',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    professionalId: integer('professional_id').references(() => professionals.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    email: text('email').notNull(),
    role: text('role').notNull().default('reception'), // 'owner' | 'manager' | 'reception' | 'barber'
    permissionsJson: jsonb('permissions_json').$type<Partial<PermissionMatrix> | null>(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('team_members_shop_idx').on(table.barbershopId)],
);

export const clients = pgTable(
  'clients',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    whatsapp: text('whatsapp').notNull(),
    normalizedPhone: text('normalized_phone').notNull(),
    email: text('email'),
    birthDate: text('birth_date'), // YYYY-MM-DD
    photoUrl: text('photo_url'),
    notes: text('notes').notNull().default(''),
    preferences: text('preferences').notNull().default(''),
    preferredProfessionalId: integer('preferred_professional_id').references(
      () => professionals.id,
      { onDelete: 'set null' },
    ),
    appointmentRemindersConsent: boolean('appointment_reminders_consent').notNull().default(true),
    promoConsent: boolean('promo_consent').notNull().default(false),
    promoConsentAt: timestamp('promo_consent_at'),
    promoConsentSource: text('promo_consent_source'),
    promoConsentBy: integer('promo_consent_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    photoConsent: boolean('photo_consent').notNull().default(false),
    photoConsentAt: timestamp('photo_consent_at'),
    photoConsentSource: text('photo_consent_source'),
    photoConsentBy: integer('photo_consent_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    creditBalanceCents: integer('credit_balance_cents').notNull().default(0),
    status: text('status').notNull().default('active'), // 'active' | 'inactive' | 'blocked'
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    sharedPhoneFlag: boolean('shared_phone_flag').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('clients_shop_idx').on(table.barbershopId),
    index('clients_shop_phone_idx').on(table.barbershopId, table.normalizedPhone),
  ],
);

export const services = pgTable(
  'services',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('Cabelo'),
    priceCents: integer('price_cents').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    defaultCommissionRate: integer('default_commission_rate'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('services_shop_idx').on(table.barbershopId)],
);

export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category').notNull().default('Finalização'),
    description: text('description').notNull().default(''),
    photoUrl: text('photo_url'),
    barcode: text('barcode'),
    costCents: integer('cost_cents').notNull().default(0),
    priceCents: integer('price_cents').notNull(),
    stockQuantity: integer('stock_quantity').notNull().default(0),
    minStock: integer('min_stock').notNull().default(3),
    isActive: boolean('is_active').notNull().default(true),
    showOnPublic: boolean('show_on_public').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('products_shop_idx').on(table.barbershopId)],
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // 'in' | 'out' | 'adjustment'
    quantity: integer('quantity').notNull(),
    reason: text('reason').notNull().default(''),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('stock_movements_product_idx').on(table.productId)],
);

export const appointments = pgTable(
  'appointments',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionals.id, { onDelete: 'cascade' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'restrict' }),
    clientId: integer('client_id').references(() => clients.id, { onDelete: 'set null' }),
    serviceNameSnapshot: text('service_name_snapshot').notNull(),
    priceCentsSnapshot: integer('price_cents_snapshot').notNull(),
    durationMinutesSnapshot: integer('duration_minutes_snapshot').notNull(),
    commissionRateSnapshot: integer('commission_rate_snapshot').notNull().default(50),
    cardFeeRateSnapshot: integer('card_fee_rate_snapshot').notNull().default(0),
    deductCardFeeSnapshot: boolean('deduct_card_fee_snapshot').notNull().default(false),
    paymentMethod: text('payment_method').notNull().default('pix'),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    clientName: text('client_name').notNull(),
    clientWhatsapp: text('client_whatsapp').notNull(),
    clientEmail: text('client_email'),
    notes: text('notes').notNull().default(''),
    date: text('date').notNull(), // YYYY-MM-DD
    startMinutes: integer('start_minutes').notNull(),
    endMinutes: integer('end_minutes').notNull(),
    originalDate: text('original_date'),
    originalStartMinutes: integer('original_start_minutes'),
    effectiveDate: text('effective_date'),
    effectiveStartMinutes: integer('effective_start_minutes'),
    effectiveCompletedAt: timestamp('effective_completed_at'),
    anticipatedByUserId: integer('anticipated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    anticipationReason: text('anticipation_reason'),
    status: text('status').notNull().default('pending'),
    source: text('source').notNull().default('public'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('appointments_shop_date_idx').on(table.barbershopId, table.date),
    index('appointments_prof_date_idx').on(table.professionalId, table.date),
    index('appointments_client_idx').on(table.clientId),
  ],
);

// ---------------------------------------------------------------------------
// IBARBEAR 3.1 — FINANCIAL ERP, CASH REGISTER, COMANDAS, POS, AP/AR & GOALS
// ---------------------------------------------------------------------------

export const cashRegisters = pgTable(
  'cash_registers',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    status: text('status').notNull().default('open'), // 'open' | 'closed'
    openedByUserId: integer('opened_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    openedByName: text('opened_by_name').notNull().default('Operador'),
    openedAt: timestamp('opened_at').notNull().defaultNow(),
    openingBalanceCents: integer('opening_balance_cents').notNull().default(0),
    openingNotes: text('opening_notes').notNull().default(''),
    closedByUserId: integer('closed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    closedByName: text('closed_by_name'),
    closedAt: timestamp('closed_at'),
    expectedCashCents: integer('expected_cash_cents').notNull().default(0),
    countedCashCents: integer('counted_cash_cents'),
    divergenceCents: integer('divergence_cents'),
    divergenceReason: text('divergence_reason'),
    blindMode: boolean('blind_mode').notNull().default(false),
    denominationsJson: jsonb('denominations_json').$type<Record<string, number> | null>(),
    alertsSnapshotJson: jsonb('alerts_snapshot_json').$type<CashClosingAlert[] | null>(),
    approvedByUserId: integer('approved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvedByName: text('approved_by_name'),
    summaryJson: jsonb('summary_json').$type<Record<string, unknown> | null>(),
  },
  (table) => [
    index('cash_registers_shop_idx').on(table.barbershopId, table.openedAt),
    uniqueIndex('cash_registers_one_open_per_shop_idx')
      .on(table.barbershopId)
      .where(sql`status = 'open'`),
  ],
);

export const cashMovements = pgTable(
  'cash_movements',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    cashRegisterId: integer('cash_register_id')
      .notNull()
      .references(() => cashRegisters.id, { onDelete: 'restrict' }),
    type: text('type').notNull(), // 'opening' | 'sale_in' | 'manual_in' | 'manual_out' | 'bleed' | 'supply' | 'refund' | 'adjustment'
    method: text('method').notNull().default('cash'),
    amountCents: integer('amount_cents').notNull(),
    netAmountCents: integer('net_amount_cents').notNull(),
    feeCents: integer('fee_cents').notNull().default(0),
    settled: boolean('settled').notNull().default(true),
    reason: text('reason').notNull().default(''),
    originOrDest: text('origin_or_dest').notNull().default(''),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    idempotencyKey: text('idempotency_key').unique(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull().default('Operador'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('cash_movements_register_idx').on(table.cashRegisterId),
    index('cash_movements_shop_idx').on(table.barbershopId, table.createdAt),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    type: text('type').notNull().default('tab'), // 'tab' | 'pos'
    status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'awaiting_payment' | 'partial' | 'paid' | 'canceled' | 'refunded'
    clientId: integer('client_id').references(() => clients.id, { onDelete: 'set null' }),
    clientName: text('client_name').notNull().default('Cliente avulso'),
    appointmentId: integer('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
    professionalId: integer('professional_id').references(() => professionals.id, {
      onDelete: 'set null',
    }),
    subtotalCents: integer('subtotal_cents').notNull().default(0),
    discountCents: integer('discount_cents').notNull().default(0),
    discountReason: text('discount_reason').notNull().default(''),
    discountApprovedByUserId: integer('discount_approved_by_user_id'),
    discountApprovedByName: text('discount_approved_by_name'),
    discountApprovalJson: jsonb('discount_approval_json').$type<DiscountApprovalAudit | null>(),
    surchargeCents: integer('surcharge_cents').notNull().default(0),
    tipCents: integer('tip_cents').notNull().default(0),
    taxCents: integer('tax_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull().default(0),
    paidCents: integer('paid_cents').notNull().default(0),
    refundedCents: integer('refunded_cents').notNull().default(0),
    balanceCents: integer('balance_cents').notNull().default(0),
    correlationId: text('correlation_id'),
    notes: text('notes').notNull().default(''),
    cancelReason: text('cancel_reason'),
    openedByUserId: integer('opened_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    closedByUserId: integer('closed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    effectiveDate: text('effective_date').notNull(), // YYYY-MM-DD
    paidAt: timestamp('paid_at'),
    idempotencyKey: text('idempotency_key').unique(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('orders_shop_status_idx').on(table.barbershopId, table.status),
    index('orders_shop_date_idx').on(table.barbershopId, table.effectiveDate),
    index('orders_appointment_idx').on(table.appointmentId),
    index('orders_client_idx').on(table.clientId),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    itemType: text('item_type').notNull(), // 'service' | 'product'
    serviceId: integer('service_id').references(() => services.id, { onDelete: 'set null' }),
    productId: integer('product_id').references(() => products.id, { onDelete: 'set null' }),
    professionalId: integer('professional_id').references(() => professionals.id, {
      onDelete: 'set null',
    }),
    descriptionSnapshot: text('description_snapshot').notNull(),
    quantity: integer('quantity').notNull().default(1),
    unitPriceCents: integer('unit_price_cents').notNull(),
    costCentsSnapshot: integer('cost_cents_snapshot').notNull().default(0),
    discountCents: integer('discount_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    commissionRateSnapshot: integer('commission_rate_snapshot').notNull().default(0),
    commissionFixedCents: integer('commission_fixed_cents').notNull().default(0),
    commissionCents: integer('commission_cents').notNull().default(0),
    commissionRuleSource: text('commission_rule_source').notNull().default('default'),
    returnedQuantity: integer('returned_quantity').notNull().default(0),
    restockedQuantity: integer('restocked_quantity').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    index('order_items_shop_prof_idx').on(table.barbershopId, table.professionalId),
  ],
);

export const orderPayments = pgTable(
  'order_payments',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    cashRegisterId: integer('cash_register_id').references(() => cashRegisters.id, {
      onDelete: 'set null',
    }),
    method: text('method').notNull(), // PaymentMethod
    amountCents: integer('amount_cents').notNull(),
    appliedPaymentCents: integer('applied_payment_cents').notNull().default(0),
    tenderedCents: integer('tendered_cents').notNull().default(0),
    changeCents: integer('change_cents').notNull().default(0),
    refundedCents: integer('refunded_cents').notNull().default(0),
    correlationId: text('correlation_id'),
    cardBrand: text('card_brand'),
    cardAcquirer: text('card_acquirer'),
    installments: integer('installments').notNull().default(1),
    feeRateBps: integer('fee_rate_bps').notNull().default(0),
    anticipationFeeBps: integer('anticipation_fee_bps').notNull().default(0),
    feeCents: integer('fee_cents').notNull().default(0),
    netAmountCents: integer('net_amount_cents').notNull(),
    settlementDays: integer('settlement_days').notNull().default(0),
    expectedSettlementDate: text('expected_settlement_date').notNull(), // YYYY-MM-DD
    settlementStatus: text('settlement_status').notNull().default('settled'), // 'settled' | 'pending'
    origin: text('origin').notNull().default('manual'), // 'manual' | 'provider'
    status: text('status').notNull().default('active'), // 'active' | 'refunded'
    refundReason: text('refund_reason'),
    idempotencyKey: text('idempotency_key').unique(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    paidAt: timestamp('paid_at').notNull().defaultNow(),
  },
  (table) => [
    index('order_payments_order_idx').on(table.orderId),
    index('order_payments_shop_idx').on(table.barbershopId, table.paidAt),
  ],
);

export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').notNull().default('operational'), // 'operational' | 'cost_of_goods' | 'tax' | 'commission' | 'fee' | 'other'
    isDefault: boolean('is_default').notNull().default(false),
    color: text('color').notNull().default('#6842FF'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('expense_categories_shop_idx').on(table.barbershopId)],
);

export const financialEntries = pgTable(
  'financial_entries',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // 'payable' | 'receivable'
    categoryId: integer('category_id').references(() => expenseCategories.id, {
      onDelete: 'set null',
    }),
    description: text('description').notNull(),
    counterparty: text('counterparty').notNull().default(''),
    amountCents: integer('amount_cents').notNull(),
    paidAmountCents: integer('paid_amount_cents').notNull().default(0),
    interestCents: integer('interest_cents').notNull().default(0),
    fineCents: integer('fine_cents').notNull().default(0),
    discountCents: integer('discount_cents').notNull().default(0),
    competenceDate: text('competence_date').notNull(), // YYYY-MM-DD
    dueDate: text('due_date').notNull(), // YYYY-MM-DD
    paidDate: text('paid_date'),
    paymentMethod: text('payment_method'),
    recurrence: text('recurrence').notNull().default('once'),
    recurrenceGroupId: text('recurrence_group_id'),
    recurrenceSeq: integer('recurrence_seq').notNull().default(1),
    status: text('status').notNull().default('pending'), // 'pending' | 'partial' | 'paid' | 'overdue' | 'canceled'
    orderId: integer('order_id').references(() => orders.id, { onDelete: 'set null' }),
    appointmentId: integer('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
    cashRegisterId: integer('cash_register_id').references(() => cashRegisters.id, {
      onDelete: 'set null',
    }),
    receiptUrl: text('receipt_url'),
    notes: text('notes').notNull().default(''),
    isSystemGenerated: boolean('is_system_generated').notNull().default(false),
    idempotencyKey: text('idempotency_key').unique(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('financial_entries_shop_kind_idx').on(table.barbershopId, table.kind, table.dueDate),
    index('financial_entries_shop_comp_idx').on(table.barbershopId, table.competenceDate),
    uniqueIndex('financial_entries_recurrence_seq_idx')
      .on(table.barbershopId, table.recurrenceGroupId, table.recurrenceSeq)
      .where(sql`recurrence_group_id IS NOT NULL`),
  ],
);

export const commissionRules = pgTable(
  'commission_rules',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    professionalId: integer('professional_id').references(() => professionals.id, {
      onDelete: 'cascade',
    }),
    itemType: text('item_type').notNull().default('service'), // 'service' | 'product'
    serviceId: integer('service_id').references(() => services.id, { onDelete: 'cascade' }),
    productId: integer('product_id').references(() => products.id, { onDelete: 'cascade' }),
    ruleType: text('rule_type').notNull().default('percent'), // 'percent' | 'fixed'
    percentRate: integer('percent_rate').notNull().default(50),
    fixedCents: integer('fixed_cents').notNull().default(0),
    progressiveTiersJson: jsonb('progressive_tiers_json')
      .$type<ProgressiveTier[]>()
      .notNull()
      .default([]),
    dayKeysJson: jsonb('day_keys_json').$type<DayKey[]>().notNull().default([]),
    startHour: text('start_hour'),
    endHour: text('end_hour'),
    priority: integer('priority').notNull().default(100),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('commission_rules_shop_idx').on(table.barbershopId)],
);

export const commissionPayouts = pgTable(
  'commission_payouts',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionals.id, { onDelete: 'restrict' }),
    periodStart: text('period_start').notNull(),
    periodEnd: text('period_end').notNull(),
    grossCents: integer('gross_cents').notNull().default(0),
    cardFeeCents: integer('card_fee_cents').notNull().default(0),
    advanceCents: integer('advance_cents').notNull().default(0),
    commissionCents: integer('commission_cents').notNull().default(0),
    netPayoutCents: integer('net_payout_cents').notNull().default(0),
    servicesCount: integer('services_count').notNull().default(0),
    productsCount: integer('products_count').notNull().default(0),
    status: text('status').notNull().default('paid'), // 'pending' | 'paid' | 'canceled'
    financialEntryId: integer('financial_entry_id').references(() => financialEntries.id, {
      onDelete: 'set null',
    }),
    cashRegisterId: integer('cash_register_id').references(() => cashRegisters.id, {
      onDelete: 'set null',
    }),
    paymentMethod: text('payment_method'),
    notes: text('notes').notNull().default(''),
    itemIdsJson: jsonb('item_ids_json').$type<string[]>().notNull().default([]),
    paidAt: timestamp('paid_at'),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('commission_payouts_shop_prof_idx').on(table.barbershopId, table.professionalId),
  ],
);

export const financialGoals = pgTable(
  'financial_goals',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull().default('shop'), // 'shop' | 'professional'
    professionalId: integer('professional_id').references(() => professionals.id, {
      onDelete: 'cascade',
    }),
    metric: text('metric').notNull().default('revenue'), // 'revenue' | 'product_sales' | 'new_clients' | 'avg_ticket'
    periodType: text('period_type').notNull().default('monthly'), // 'daily' | 'weekly' | 'monthly' | 'annual'
    periodKey: text('period_key').notNull(), // YYYY-MM, YYYY, YYYY-MM-DD, YYYY-Wxx
    targetValue: integer('target_value').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('financial_goals_shop_idx').on(table.barbershopId, table.periodKey)],
);

export const giftCards = pgTable(
  'gift_cards',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    clientId: integer('client_id').references(() => clients.id, { onDelete: 'set null' }),
    initialCents: integer('initial_cents').notNull(),
    balanceCents: integer('balance_cents').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'used' | 'expired' | 'canceled'
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('gift_cards_shop_idx').on(table.barbershopId)],
);

export const clientCutPhotos = pgTable(
  'client_cut_photos',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    appointmentId: integer('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
    professionalId: integer('professional_id').references(() => professionals.id, {
      onDelete: 'set null',
    }),
    imageUrl: text('image_url'),
    imageData: text('image_data'), // base64 binary served strictly behind tenant auth
    imageMimeType: text('image_mime_type'),
    caption: text('caption').notNull().default(''),
    consentGranted: boolean('consent_granted').notNull().default(false),
    isPrivate: boolean('is_private').notNull().default(true),
    takenAt: text('taken_at').notNull(), // YYYY-MM-DD
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('client_cut_photos_client_idx').on(table.barbershopId, table.clientId)],
);

export const clientActivityNotes = pgTable(
  'client_activity_notes',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull().default('Equipe'),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('client_notes_client_idx').on(table.barbershopId, table.clientId)],
);

export const subscriptionPayments = pgTable(
  'subscription_payments',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    plan: text('plan').notNull(), // 'monthly' | 'annual'
    amountCents: integer('amount_cents').notNull(),
    status: text('status').notNull().default('pending'),
    paymentMethod: text('payment_method').notNull().default('mercadopago'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    mpPaymentId: text('mp_payment_id').unique(),
    mpPreferenceId: text('mp_preference_id'),
    checkoutUrl: text('checkout_url'),
    paidAt: timestamp('paid_at'),
    periodStart: timestamp('period_start'),
    periodEnd: timestamp('period_end'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('sub_payments_shop_idx').on(table.barbershopId)],
);

export const supportTickets = pgTable('support_tickets', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  subject: text('subject').notNull(),
  message: text('message').notNull(),
  status: text('status').notNull().default('open'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id').references(() => barbershops.id, {
      onDelete: 'set null',
    }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name').notNull().default('Sistema'),
    actorRole: text('actor_role').notNull().default('system'),
    module: text('module').notNull().default('geral'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    reason: text('reason'),
    beforeJson: jsonb('before_json').$type<Record<string, unknown> | null>(),
    afterJson: jsonb('after_json').$type<Record<string, unknown> | null>(),
    detailsJson: jsonb('details_json').$type<Record<string, unknown> | null>(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    isSandbox: boolean('is_sandbox').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_shop_idx').on(table.barbershopId),
    index('audit_logs_shop_created_idx').on(table.barbershopId, table.createdAt),
    index('audit_logs_shop_entity_idx').on(table.barbershopId, table.entityType),
  ],
);

export const integrityReports = pgTable(
  'integrity_reports',
  {
    id: serial('id').primaryKey(),
    barbershopId: integer('barbershop_id')
      .notNull()
      .references(() => barbershops.id, { onDelete: 'cascade' }),
    runByUserId: integer('run_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    runByName: text('run_by_name').notNull().default('Sistema'),
    overallStatus: text('overall_status').notNull().default('ok'), // 'ok' | 'warning' | 'critical'
    okCount: integer('ok_count').notNull().default(0),
    warningCount: integer('warning_count').notNull().default(0),
    criticalCount: integer('critical_count').notNull().default(0),
    checksJson: jsonb('checks_json').$type<IntegrityCheckResult[]>().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('integrity_reports_shop_idx').on(table.barbershopId, table.createdAt)],
);

export const clientErrorLogs = pgTable('client_error_logs', {
  id: serial('id').primaryKey(),
  barbershopId: integer('barbershop_id').references(() => barbershops.id, {
    onDelete: 'set null',
  }),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  severity: text('severity').notNull().default('error'), // 'warn' | 'error' | 'critical'
  correlationId: text('correlation_id').notNull().default(''),
  route: text('route').notNull().default(''),
  message: text('message').notNull(),
  stack: text('stack').notNull().default(''),
  userAgent: text('user_agent').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const platformConfig = pgTable('platform_config', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const adminAccounts = pgTable(
  'admin_accounts',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull().default('global_admin'), // 'global_admin' | 'support_ops'
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaSecretEnc: text('mfa_secret_enc'),
    mfaRecoveryHashesJson: jsonb('mfa_recovery_hashes_json').$type<string[]>().notNull().default([]),
    tokenVersion: integer('token_version').notNull().default(1),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until'),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('admin_accounts_email_idx').on(table.email)],
);

export const userSessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    jti: text('jti').notNull().unique(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    adminAccountId: integer('admin_account_id').references(() => adminAccounts.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind').notNull().default('user'), // 'user' | 'superadmin'
    tokenVersion: integer('token_version').notNull().default(1),
    userAgent: text('user_agent').notNull().default(''),
    ipAddress: text('ip_address').notNull().default(''),
    expiresAt: timestamp('expires_at').notNull(),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    revokedAt: timestamp('revoked_at'),
    revokeReason: text('revoke_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('user_sessions_user_idx').on(table.userId, table.revokedAt),
    index('user_sessions_admin_idx').on(table.adminAccountId, table.revokedAt),
  ],
);

export const authTokens = pgTable(
  'auth_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(), // 'verify_email' | 'reset_password' | 'change_email' | 'staff_invite'
    tokenHash: text('token_hash').notNull().unique(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown> | null>(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('auth_tokens_lookup_idx').on(table.email, table.purpose, table.expiresAt),
  ],
);

export const rateLimitBuckets = pgTable('rate_limit_buckets', {
  bucketKey: text('bucket_key').primaryKey(),
  hits: integer('hits').notNull().default(0),
  resetAt: timestamp('reset_at').notNull(),
  blockedUntil: timestamp('blocked_until'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const systemLogs = pgTable(
  'system_logs',
  {
    id: serial('id').primaryKey(),
    correlationId: text('correlation_id').notNull().default(''),
    level: text('level').notNull().default('info'), // 'info' | 'warn' | 'error' | 'critical'
    category: text('category').notNull().default('http'), // 'http' | 'auth' | 'integration' | 'database' | 'webhook' | 'email' | 'rate_limit'
    route: text('route').notNull().default(''),
    method: text('method').notNull().default(''),
    statusCode: integer('status_code'),
    durationMs: integer('duration_ms'),
    message: text('message').notNull(),
    detailsJson: jsonb('details_json').$type<Record<string, unknown> | null>(),
    barbershopId: integer('barbershop_id').references(() => barbershops.id, {
      onDelete: 'set null',
    }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('system_logs_level_created_idx').on(table.level, table.createdAt),
    index('system_logs_category_idx').on(table.category, table.createdAt),
  ],
);

export const barbershopsRelations = relations(barbershops, ({ one, many }) => ({
  owner: one(users, { fields: [barbershops.ownerId], references: [users.id] }),
  professionals: many(professionals),
  clients: many(clients),
  services: many(services),
  products: many(products),
  appointments: many(appointments),
  payments: many(subscriptionPayments),
  cashRegisters: many(cashRegisters),
  orders: many(orders),
  financialEntries: many(financialEntries),
  financialGoals: many(financialGoals),
}));

export const appointmentsRelations = relations(appointments, ({ one }) => ({
  barbershop: one(barbershops, {
    fields: [appointments.barbershopId],
    references: [barbershops.id],
  }),
  professional: one(professionals, {
    fields: [appointments.professionalId],
    references: [professionals.id],
  }),
  service: one(services, {
    fields: [appointments.serviceId],
    references: [services.id],
  }),
  client: one(clients, {
    fields: [appointments.clientId],
    references: [clients.id],
  }),
}));
