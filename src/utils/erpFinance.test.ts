import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNextRecurrenceDates,
  calculateCardFeeCents,
  calculateCashRegisterTotals,
  calculateChangeCents,
  calculatePaymentSettlement,
  computeDRE,
  computeGoalProgress,
  computeOnboardingChecklist,
  DEFAULT_FINANCE_CONFIG,
  formatDeltaLabel,
  isFutureAppointmentDate,
  resolveCommissionForItem,
  summarizeSplitPayments,
} from './erpFinance.ts';
import type {
  Appointment,
  Barbershop,
  CashMovement,
  CommissionRule,
  FinancialEntry,
  OrderRecord,
  WeeklySchedule,
} from '../types/index.ts';

const schedule: WeeklySchedule = {
  '0': { enabled: false, open: '09:00', close: '14:00' },
  '1': { enabled: false, open: '09:00', close: '20:00' },
  '2': { enabled: true, open: '09:00', close: '20:00' },
  '3': { enabled: true, open: '09:00', close: '20:00' },
  '4': { enabled: true, open: '09:00', close: '20:00' },
  '5': { enabled: true, open: '09:00', close: '20:00' },
  '6': { enabled: true, open: '09:00', close: '18:00' },
};

test('formatDeltaLabel returns "Sem base de comparação" when previous is zero and current > 0', () => {
  assert.deepEqual(formatDeltaLabel(15000, 0), { percent: null, label: 'Sem base de comparação' });
  assert.deepEqual(formatDeltaLabel(0, 0), { percent: 0, label: '0%' });
  assert.deepEqual(formatDeltaLabel(12000, 10000), { percent: 20, label: '+20%' });
  assert.deepEqual(formatDeltaLabel(8000, 10000), { percent: -20, label: '-20%' });
});

test('isFutureAppointmentDate compares strictly against establishment timezone', () => {
  // 2026-12-22T01:30Z is 2026-12-21T22:30 in America/Sao_Paulo
  const now = new Date('2026-12-22T01:30:00.000Z');
  assert.equal(isFutureAppointmentDate('2026-12-21', 'America/Sao_Paulo', now), false);
  assert.equal(isFutureAppointmentDate('2026-12-22', 'America/Sao_Paulo', now), true);
  assert.equal(isFutureAppointmentDate('2026-12-22', 'UTC', now), false);
});

test('card fee and split payment calculations stay integer-cent exact', () => {
  const { feeCents, netAmountCents } = calculateCardFeeCents(10000, 299, 0);
  assert.equal(feeCents, 299);
  assert.equal(netAmountCents, 9701);

  const creditSettle = calculatePaymentSettlement({
    method: 'credit',
    amountCents: 10000,
    installments: 1,
    config: DEFAULT_FINANCE_CONFIG,
    paidDate: '2026-12-01',
  });
  assert.equal(creditSettle.feeCents, 299);
  assert.equal(creditSettle.netAmountCents, 9701);
  assert.equal(creditSettle.expectedSettlementDate, '2026-12-31');
  assert.equal(creditSettle.settlementStatus, 'pending');

  assert.equal(calculateChangeCents(7500, 10000), 2500);
  assert.deepEqual(
    summarizeSplitPayments([{ amountCents: 4000 }, { amountCents: 3500 }], 10000),
    { paidCents: 7500, balanceCents: 2500, status: 'partial' },
  );
  assert.deepEqual(
    summarizeSplitPayments([{ amountCents: 4000 }, { amountCents: 6000 }], 10000),
    { paidCents: 10000, balanceCents: 0, status: 'paid' },
  );
});

test('cash register totals strictly separate physical cash, settled electronic, and unsettled', () => {
  const movements: CashMovement[] = [
    {
      id: 1, barbershopId: 1, cashRegisterId: 1, type: 'opening', method: 'cash',
      amountCents: 10000, netAmountCents: 10000, feeCents: 0, settled: true,
      reason: 'Abertura', originOrDest: '', referenceType: null, referenceId: null,
      createdByUserId: 1, createdByName: 'Admin', createdAt: '2026-12-21T09:00:00Z',
    },
    {
      id: 2, barbershopId: 1, cashRegisterId: 1, type: 'sale_in', method: 'cash',
      amountCents: 6500, netAmountCents: 6500, feeCents: 0, settled: true,
      reason: 'CMD-001', originOrDest: '', referenceType: 'order', referenceId: '1',
      createdByUserId: 1, createdByName: 'Admin', createdAt: '2026-12-21T10:00:00Z',
    },
    {
      id: 3, barbershopId: 1, cashRegisterId: 1, type: 'sale_in', method: 'pix',
      amountCents: 5000, netAmountCents: 5000, feeCents: 0, settled: true,
      reason: 'CMD-002', originOrDest: '', referenceType: 'order', referenceId: '2',
      createdByUserId: 1, createdByName: 'Admin', createdAt: '2026-12-21T11:00:00Z',
    },
    {
      id: 4, barbershopId: 1, cashRegisterId: 1, type: 'sale_in', method: 'credit',
      amountCents: 10000, netAmountCents: 9701, feeCents: 299, settled: false,
      reason: 'CMD-003', originOrDest: '', referenceType: 'order', referenceId: '3',
      createdByUserId: 1, createdByName: 'Admin', createdAt: '2026-12-21T12:00:00Z',
    },
    {
      id: 5, barbershopId: 1, cashRegisterId: 1, type: 'supply', method: 'cash',
      amountCents: 2000, netAmountCents: 2000, feeCents: 0, settled: true,
      reason: 'Troco', originOrDest: 'Cofre', referenceType: null, referenceId: null,
      createdByUserId: 1, createdByName: 'Admin', createdAt: '2026-12-21T13:00:00Z',
    },
    {
      id: 6, barbershopId: 1, cashRegisterId: 1, type: 'bleed', method: 'cash',
      amountCents: 3000, netAmountCents: 3000, feeCents: 0, settled: true,
      reason: 'Retirada', originOrDest: 'Cofre', referenceType: null, referenceId: null,
      createdByUserId: 1, createdByName: 'Admin', createdAt: '2026-12-21T14:00:00Z',
    },
  ];

  const totals = calculateCashRegisterTotals(movements, 10000);
  // 10000 + 6500 + 2000 - 3000 = 15500
  assert.equal(totals.expectedPhysicalCashCents, 15500);
  assert.equal(totals.electronicSettledCents, 5000);
  assert.equal(totals.unsettledPendingCents, 9701);
  assert.equal(totals.totalFeesCents, 299);
});

test('resolveCommissionForItem respects priority order and progressive tiers', () => {
  const rules: CommissionRule[] = [
    {
      id: 1, barbershopId: 1, professionalId: 10, itemType: 'service', serviceId: 5, productId: null,
      ruleType: 'percent', percentRate: 60, fixedCents: 0, progressiveTiersJson: [],
      dayKeysJson: [], startHour: null, endHour: null, priority: 10, isActive: true, createdAt: '',
    },
    {
      id: 2, barbershopId: 1, professionalId: null, itemType: 'service', serviceId: 5, productId: null,
      ruleType: 'fixed', percentRate: 0, fixedCents: 3000, progressiveTiersJson: [],
      dayKeysJson: [], startHour: null, endHour: null, priority: 20, isActive: true, createdAt: '',
    },
    {
      id: 3, barbershopId: 1, professionalId: 10, itemType: 'product', serviceId: null, productId: null,
      ruleType: 'percent', percentRate: 10, fixedCents: 0,
      progressiveTiersJson: [
        { minRevenueCents: 0, ratePercent: 10 },
        { minRevenueCents: 100000, ratePercent: 20 },
      ],
      dayKeysJson: [], startHour: null, endHour: null, priority: 50, isActive: true, createdAt: '',
    },
  ];

  const prof10Hit = resolveCommissionForItem({
    itemType: 'service', itemTotalCents: 10000, quantity: 1,
    professional: { id: 10, commissionRate: 50 },
    service: { id: 5, defaultCommissionRate: 45 },
    rules, defaultProductCommissionRate: 15,
  });
  assert.equal(prof10Hit.source, 'prof_item_rule');
  assert.equal(prof10Hit.commissionCents, 6000);

  const otherProfItemHit = resolveCommissionForItem({
    itemType: 'service', itemTotalCents: 10000, quantity: 2,
    professional: { id: 20, commissionRate: 50 },
    service: { id: 5, defaultCommissionRate: 45 },
    rules, defaultProductCommissionRate: 15,
  });
  assert.equal(otherProfItemHit.source, 'item_rule');
  assert.equal(otherProfItemHit.commissionCents, 6000);

  const progressiveProduct = resolveCommissionForItem({
    itemType: 'product', itemTotalCents: 5000, quantity: 1,
    professional: { id: 10, commissionRate: 50 },
    product: { id: 9 },
    rules, defaultProductCommissionRate: 15,
    profAccumulatedRevenueCents: 150000,
  });
  assert.equal(progressiveProduct.ratePercent, 20);
  assert.equal(progressiveProduct.commissionCents, 1000);
});

test('buildNextRecurrenceDates clamps month end properly', () => {
  assert.deepEqual(buildNextRecurrenceDates('2026-01-31', 'monthly', 3), [
    '2026-01-31',
    '2026-02-28',
    '2026-03-31',
  ]);
  assert.deepEqual(buildNextRecurrenceDates('2026-12-01', 'weekly', 3), [
    '2026-12-01',
    '2026-12-08',
    '2026-12-15',
  ]);
});

test('computeDRE avoids double-counting inventory purchases vs COGS sold in accrual mode', () => {
  const orders: OrderRecord[] = [
    {
      id: 1, barbershopId: 1, code: 'PDV-000001', type: 'pos', status: 'paid',
      clientId: null, clientName: 'Cliente avulso', appointmentId: null, professionalId: 1,
      professionalName: 'Rafael', subtotalCents: 10000, discountCents: 1000, discountReason: '',
      tipCents: 0, taxCents: 0, totalCents: 9000, paidCents: 9000, balanceCents: 0,
      notes: '', cancelReason: null, effectiveDate: '2026-12-10', paidAt: '2026-12-10T12:00:00Z',
      createdAt: '2026-12-10T12:00:00Z', updatedAt: '2026-12-10T12:00:00Z',
      items: [
        {
          id: 1, orderId: 1, itemType: 'product', serviceId: null, productId: 1, professionalId: 1,
          descriptionSnapshot: 'Pomada', quantity: 2, unitPriceCents: 5000, costCentsSnapshot: 2000,
          discountCents: 0, totalCents: 10000, commissionRateSnapshot: 10, commissionFixedCents: 0,
          commissionCents: 1000, commissionRuleSource: 'product_default', returnedQuantity: 0, restockedQuantity: 0,
        },
      ],
      payments: [
        {
          id: 1, orderId: 1, cashRegisterId: 1, method: 'credit', amountCents: 9000,
          tenderedCents: 0, changeCents: 0, cardBrand: null, cardAcquirer: null, installments: 1,
          feeRateBps: 300, anticipationFeeBps: 0, feeCents: 270, netAmountCents: 8730,
          settlementDays: 30, expectedSettlementDate: '2027-01-09', settlementStatus: 'pending',
          origin: 'manual', status: 'active', refundReason: null, paidAt: '2026-12-10T12:00:00Z',
        },
      ],
    },
  ];
  const entries: FinancialEntry[] = [
    {
      id: 1, barbershopId: 1, kind: 'payable', categoryId: 1, categoryName: 'Produtos e insumos',
      categoryType: 'cost_of_goods', description: 'Compra estoque pomadas', counterparty: 'Fornecedor X',
      amountCents: 20000, paidAmountCents: 20000, interestCents: 0, fineCents: 0, discountCents: 0,
      competenceDate: '2026-12-05', dueDate: '2026-12-05', paidDate: '2026-12-05', paymentMethod: 'pix',
      recurrence: 'once', recurrenceGroupId: null, recurrenceSeq: 1, status: 'paid',
      orderId: null, appointmentId: null, cashRegisterId: null, receiptUrl: null, notes: '',
      isSystemGenerated: false, createdAt: '2026-12-05T10:00:00Z',
    },
  ];
  const dreAccrual = computeDRE({
    regime: 'accrual', startDate: '2026-12-01', endDate: '2026-12-31',
    orders, legacyAppointments: [] as Appointment[], entries, salesTaxRateBps: 0,
  });
  assert.equal(dreAccrual.grossRevenueCents, 10000);
  assert.equal(dreAccrual.netRevenueCents, 9000);
  // COGS should be 2 * 2000 = 4000 (NOT 20000 + 4000!)
  assert.equal(dreAccrual.cogsSoldCents, 4000);
  assert.equal(dreAccrual.grossProfitCents, 5000);
  assert.equal(dreAccrual.cardFeesCents, 270);
  assert.equal(dreAccrual.commissionsCents, 1000);
  assert.equal(dreAccrual.netResultCents, 3730);

  const dreCash = computeDRE({
    regime: 'cash', startDate: '2026-12-01', endDate: '2026-12-31',
    orders, legacyAppointments: [] as Appointment[], entries, salesTaxRateBps: 0,
  });
  // Unsettled card from Dec 10 settles Jan 9, so cash revenue in Dec is 0; cash purchase outlay is 20000
  assert.equal(dreCash.grossRevenueCents, 0);
  assert.equal(dreCash.cogsSoldCents, 20000);
});

test('computeGoalProgress handles insufficient history and projections accurately', () => {
  const goal = {
    id: 1, barbershopId: 1, scope: 'shop' as const, professionalId: null,
    metric: 'revenue' as const, periodType: 'monthly' as const, periodKey: '2026-12',
    targetValue: 300000, isActive: true, createdAt: '',
  };
  const early = computeGoalProgress(goal, 15000, 1, 26);
  assert.equal(early.insufficientHistory, true);
  assert.equal(early.remainingValue, 285000);
  assert.equal(early.businessDaysLeft, 25);

  const mid = computeGoalProgress(goal, 150000, 13, 26);
  assert.equal(mid.insufficientHistory, false);
  assert.equal(mid.projectedEndValue, 300000);
  assert.equal(mid.onTrack, true);
});

test('computeOnboardingChecklist computes percentage and identifies pending items', () => {
  const shop = {
    name: 'Nova Barbearia',
    slug: 'nova-barbearia',
    description: '',
    coverUrl: null,
    logoUrl: null,
    galleryJson: [],
    businessHoursJson: schedule,
  } as unknown as Barbershop;
  const result = computeOnboardingChecklist({
    barbershop: shop,
    professionals: [],
    services: [],
    financeConfig: DEFAULT_FINANCE_CONFIG,
  });
  assert.equal(result.totalCount, 7);
  assert.equal(result.completedCount, 2); // shop + hours
  assert.equal(result.isComplete, false);
  assert.equal(result.percent, 29);
});

import {
  classifyProductStockAlert,
  comparePeriodMetrics,
  computeUnifiedKpis,
  validateCashTender,
  validateDiscountRule,
} from './erpFinance.ts';

test('DEF-007: validateCashTender enforces Scenarios A-E without inflating tendered cash', () => {
  // Scenario A: insufficient cash without partial auth
  const scenA = validateCashTender({ totalDueCents: 9600, tenderedCents: 1000, allowPartial: false });
  assert.equal(scenA.ok, false);
  assert.equal(scenA.errorCode, 'INSUFFICIENT_CASH');
  assert.equal(scenA.errorMessage, 'Pagamento insuficiente. Ainda faltam R$ 86,00 para concluir esta venda.');
  assert.equal(scenA.appliedPaymentCents, 1000);
  assert.equal(scenA.remainingBalanceCents, 8600);
  assert.equal(scenA.changeCents, 0);

  // Scenario B: overpay returns exact change and caps appliedPaymentCents at totalDue
  const scenB = validateCashTender({ totalDueCents: 9600, tenderedCents: 10000 });
  assert.equal(scenB.ok, true);
  assert.equal(scenB.appliedPaymentCents, 9600);
  assert.equal(scenB.changeCents, 400);
  assert.equal(scenB.remainingBalanceCents, 0);

  // Scenario C: exact cash
  const scenC = validateCashTender({ totalDueCents: 9600, tenderedCents: 9600 });
  assert.equal(scenC.ok, true);
  assert.equal(scenC.appliedPaymentCents, 9600);
  assert.equal(scenC.changeCents, 0);

  // Scenario D: zero tendered blocked
  const scenD = validateCashTender({ totalDueCents: 9600, tenderedCents: 0 });
  assert.equal(scenD.ok, false);
  assert.equal(scenD.errorCode, 'ZERO_TENDERED');

  // Scenario E: partial payment requires identified client and due date
  const scenENoClient = validateCashTender({
    totalDueCents: 9600, tenderedCents: 5000, allowPartial: true, clientId: null, dueDate: '2026-12-30',
  });
  assert.equal(scenENoClient.ok, false);
  assert.equal(scenENoClient.errorCode, 'PARTIAL_MISSING_CLIENT');

  const scenEOk = validateCashTender({
    totalDueCents: 9600, tenderedCents: 5000, allowPartial: true, clientId: 12, dueDate: '2026-12-30',
  });
  assert.equal(scenEOk.ok, true);
  assert.equal(scenEOk.isPartial, true);
  assert.equal(scenEOk.appliedPaymentCents, 5000);
  assert.equal(scenEOk.remainingBalanceCents, 4600);
});

test('DEF-006: validateDiscountRule caps standard limit with Math.floor and gates exceptional approval by role', () => {
  const cfg = {
    ...DEFAULT_FINANCE_CONFIG,
    maxDiscountPercent: 20,
    maxExceptionalDiscountPercent: 50,
    allowExceptionalDiscounts: true,
    requireDiscountReason: true,
    allowOwnerDiscountOverride: true,
    discountApproverRoles: ['owner', 'manager'] as ('owner' | 'manager')[],
  };

  // 20% of R$ 55,00 = R$ 11,00 max
  const exactCap = validateDiscountRule({
    subtotalCents: 5500, orderDiscountCents: 1100, config: cfg, callerRole: 'reception',
  });
  assert.equal(exactCap.ok, true);
  assert.equal(exactCap.maxAllowedCents, 1100);
  assert.equal(exactCap.helperText, 'Limite permitido: 20% — R$ 11,00');

  // R$ 15,00 on R$ 55,00 (27.27%) blocked for reception even if flagged
  const blockedReception = validateDiscountRule({
    subtotalCents: 5500,
    orderDiscountCents: 1500,
    config: cfg,
    callerRole: 'reception',
    exceptionalApproved: true,
    exceptionalReason: 'Cliente antigo',
  });
  assert.equal(blockedReception.ok, false);
  assert.equal(blockedReception.requiresException, true);

  // R$ 15,00 allowed for owner with explicit flag & >=5 char reason
  const approvedOwner = validateDiscountRule({
    subtotalCents: 5500,
    orderDiscountCents: 1500,
    config: cfg,
    callerRole: 'owner',
    exceptionalApproved: true,
    exceptionalReason: 'Cortesia fidelidade aprovada',
  });
  assert.equal(approvedOwner.ok, true);
  assert.equal(approvedOwner.requiresException, true);

  // Over 50% (R$ 30,00 on R$ 55,00) blocked even for owner
  const overExceptional = validateDiscountRule({
    subtotalCents: 5500,
    orderDiscountCents: 3000,
    config: cfg,
    callerRole: 'owner',
    exceptionalApproved: true,
    exceptionalReason: 'Motivo qualquer',
  });
  assert.equal(overExceptional.ok, false);
  assert.equal(overExceptional.exceedsExceptionalLimit, true);
});

test('DEF-009: comparePeriodMetrics never invents +100% when previous period is zero', () => {
  const zeroBoth = comparePeriodMetrics(0, 0);
  assert.equal(zeroBoth.status, 'no_movement');
  assert.equal(zeroBoth.percent, null);
  assert.equal(zeroBoth.label, 'Sem movimentação');

  const prevZeroCurrPos = comparePeriodMetrics(32000, 0);
  assert.equal(prevZeroCurrPos.status, 'no_base');
  assert.equal(prevZeroCurrPos.percent, null);
  assert.equal(prevZeroCurrPos.label, 'Sem base percentual de comparação');

  const drop100 = comparePeriodMetrics(0, 32000);
  assert.equal(drop100.status, 'drop_100');
  assert.equal(drop100.percent, -100);
  assert.equal(drop100.label, 'Queda de 100%');

  const normalGrowth = comparePeriodMetrics(15000, 10000);
  assert.equal(normalGrowth.status, 'comparable');
  assert.equal(normalGrowth.percent, 50);
  assert.equal(normalGrowth.label, '+50% vs. período anterior');
});

test('DEF-010: classifyProductStockAlert blocks storefront alerts for hidden or inactive products', () => {
  const hiddenZero = classifyProductStockAlert({
    name: 'Tônico Interno', isActive: true, showOnPublic: false, stockQuantity: 0, minStock: 3,
  });
  assert.equal(hiddenZero.shouldAlert, true);
  assert.equal(hiddenZero.scope, 'internal');

  const inactiveZero = classifyProductStockAlert({
    name: 'Gel Antigo', isActive: false, showOnPublic: true, stockQuantity: 0, minStock: 2,
  });
  assert.equal(inactiveZero.shouldAlert, false);
  assert.equal(inactiveZero.scope, 'none');

  const visibleZero = classifyProductStockAlert({
    name: 'Pomada Matte', isActive: true, showOnPublic: true, stockQuantity: 0, minStock: 2,
  });
  assert.equal(visibleZero.shouldAlert, true);
  assert.equal(visibleZero.scope, 'storefront');
  assert.equal(visibleZero.severity, 'critical');
});

test('DEF-008 & DEF-012: computeUnifiedKpis excludes open/refunded orders and summarizeSplitPayments handles refunds', () => {
  const emptyKpis = computeUnifiedKpis({
    orders: [], appointments: [], entries: [], startDate: '2026-12-01', endDate: '2026-12-31',
  });
  assert.equal(emptyKpis.emptySalesMessage, 'Sem vendas concluídas no período.');
  assert.equal(emptyKpis.avgSaleTicketCents, 0);

  const orders: OrderRecord[] = [
    {
      id: 1, barbershopId: 1, code: 'PDV-1', type: 'pos', status: 'paid',
      clientId: 7, clientName: 'Carlos', appointmentId: 11, professionalId: 1, professionalName: 'Lucas',
      subtotalCents: 6000, discountCents: 0, discountReason: '', tipCents: 0, taxCents: 0, totalCents: 6000, paidCents: 6000, balanceCents: 0,
      notes: '', cancelReason: null, effectiveDate: '2026-12-10', paidAt: '2026-12-10T10:00:00Z',
      createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z',
      items: [{
        id: 1, orderId: 1, itemType: 'service', serviceId: 1, productId: null, professionalId: 1,
        descriptionSnapshot: 'Corte', quantity: 1, unitPriceCents: 6000, costCentsSnapshot: 0, discountCents: 0,
        totalCents: 6000, commissionRateSnapshot: 50, commissionFixedCents: 0, commissionCents: 3000,
        commissionRuleSource: 'prof_default', returnedQuantity: 0, restockedQuantity: 0,
      }],
      payments: [{
        id: 1, orderId: 1, cashRegisterId: 1, method: 'pix', amountCents: 6000, appliedPaymentCents: 6000,
        tenderedCents: 0, changeCents: 0, cardBrand: null, cardAcquirer: null, installments: 1,
        feeRateBps: 0, anticipationFeeBps: 0, feeCents: 0, netAmountCents: 6000, settlementDays: 0,
        expectedSettlementDate: '2026-12-10', settlementStatus: 'settled', origin: 'manual', status: 'active',
        refundReason: null, refundedCents: 0, paidAt: '2026-12-10T10:00:00Z',
      }],
    },
    {
      id: 2, barbershopId: 1, code: 'PDV-2-REFUNDED', type: 'pos', status: 'refunded',
      clientId: 8, clientName: 'Bruno', appointmentId: null, professionalId: 1, professionalName: 'Lucas',
      subtotalCents: 5000, discountCents: 0, discountReason: '', tipCents: 0, taxCents: 0, totalCents: 5000, paidCents: 0, balanceCents: 0,
      notes: '', cancelReason: null, effectiveDate: '2026-12-11', paidAt: '2026-12-11T10:00:00Z',
      createdAt: '2026-12-11T10:00:00Z', updatedAt: '2026-12-11T11:00:00Z',
      items: [{
        id: 2, orderId: 2, itemType: 'service', serviceId: 1, productId: null, professionalId: 1,
        descriptionSnapshot: 'Barba', quantity: 1, unitPriceCents: 5000, costCentsSnapshot: 0, discountCents: 0,
        totalCents: 5000, commissionRateSnapshot: 50, commissionFixedCents: 0, commissionCents: 0,
        commissionRuleSource: 'prof_default', returnedQuantity: 1, restockedQuantity: 0,
      }],
      payments: [{
        id: 2, orderId: 2, cashRegisterId: 1, method: 'cash', amountCents: 5000, appliedPaymentCents: 5000,
        tenderedCents: 5000, changeCents: 0, cardBrand: null, cardAcquirer: null, installments: 1,
        feeRateBps: 0, anticipationFeeBps: 0, feeCents: 0, netAmountCents: 5000, settlementDays: 0,
        expectedSettlementDate: '2026-12-11', settlementStatus: 'settled', origin: 'manual', status: 'refunded',
        refundReason: 'Devolução', refundedCents: 5000, paidAt: '2026-12-11T10:00:00Z',
      }],
    },
  ];

  // Linked completed appointment #11 must NOT be double counted with order #1
  const appts = [{
    id: 11, barbershopId: 1, code: 'AG-11', professionalId: 1, professionalName: 'Lucas',
    serviceId: 1, serviceNameSnapshot: 'Corte', priceCentsSnapshot: 6000, durationMinutesSnapshot: 30,
    commissionRateSnapshot: 50, clientId: 7, clientName: 'Carlos', clientWhatsapp: '11999990000',
    date: '2026-12-10', effectiveDate: '2026-12-10', startMinutes: 600, endMinutes: 630,
    status: 'completed' as const, paymentMethod: 'pix' as const, paymentStatus: 'paid' as const,
    source: 'admin' as const, createdAt: '2026-12-10T10:00:00Z',
  }] as Appointment[];

  const kpis = computeUnifiedKpis({
    orders, appointments: appts, entries: [], startDate: '2026-12-01', endDate: '2026-12-31',
  });
  assert.equal(kpis.completedSalesCount, 1);
  assert.equal(kpis.grossRevenueCents, 6000);
  assert.equal(kpis.avgSaleTicketCents, 6000);

  // Split payments summarize correctly after partial payment refund
  const splitRefunded = summarizeSplitPayments(
    [
      { amountCents: 6000, appliedPaymentCents: 6000, status: 'active' },
      { amountCents: 4000, appliedPaymentCents: 4000, status: 'refunded', refundedCents: 4000 },
    ],
    10000,
  );
  assert.deepEqual(splitRefunded, { paidCents: 6000, balanceCents: 4000, status: 'partial' });
});

