import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDenominationTotalCents,
  DEFAULT_ROLE_PERMISSIONS,
  evaluateCashClosingAlerts,
  OWNER_PERMISSIONS,
  resolveEffectivePermissions,
  resolveFinanceConfig,
} from './erpFinance.ts';
import { runAll24IntegrityChecks, type IntegrityDataset } from './integrityChecks.ts';
import { computeVerifiableInsights } from './verifiableIntelligence.ts';

function buildCleanDataset(): IntegrityDataset {
  return {
    barbershopId: 1,
    todayKey: '2026-12-22',
    cashRegisters: [
      {
        id: 10,
        barbershopId: 1,
        code: 'CX-001',
        status: 'open',
        openingBalanceCents: 10000,
        expectedCashCents: 15000,
        countedCashCents: null,
        divergenceCents: null,
        divergenceReason: null,
      },
    ],
    cashMovements: [
      {
        id: 1,
        barbershopId: 1,
        cashRegisterId: 10,
        type: 'opening',
        method: 'cash',
        amountCents: 10000,
        netAmountCents: 10000,
        feeCents: 0,
        settled: true,
      },
      {
        id: 2,
        barbershopId: 1,
        cashRegisterId: 10,
        type: 'sale_in',
        method: 'cash',
        amountCents: 5000,
        netAmountCents: 5000,
        feeCents: 0,
        settled: true,
      },
    ],
    orders: [
      {
        id: 100,
        barbershopId: 1,
        code: 'CMD-100',
        status: 'paid',
        subtotalCents: 5000,
        discountCents: 0,
        tipCents: 0,
        taxCents: 0,
        totalCents: 5000,
        paidCents: 5000,
        balanceCents: 0,
      },
    ],
    orderItems: [
      {
        id: 200,
        barbershopId: 1,
        orderId: 100,
        itemType: 'service',
        productId: null,
        quantity: 1,
        unitPriceCents: 5000,
        costCentsSnapshot: 0,
        discountCents: 0,
        totalCents: 5000,
        commissionCents: 2500,
      },
    ],
    orderPayments: [
      {
        id: 300,
        barbershopId: 1,
        orderId: 100,
        cashRegisterId: 10,
        method: 'cash',
        amountCents: 5000,
        feeCents: 0,
        netAmountCents: 5000,
        expectedSettlementDate: '2026-12-22',
        status: 'active',
        refundReason: null,
        idempotencyKey: 'pay-300',
      },
    ],
    products: [{ id: 5, barbershopId: 1, name: 'Pomada', costCents: 1500, stockQuantity: 10 }],
    financialEntries: [],
    commissionPayouts: [],
    appointments: [
      { id: 1, barbershopId: 1, code: 'AG-1', date: '2026-12-22', status: 'completed', anticipationReason: null },
    ],
    clients: [
      { id: 1, barbershopId: 1, name: 'João', promoConsent: true, promoConsentAt: '2026-12-01T10:00:00Z' },
    ],
  };
}

test('BRL denomination calculator sums bills and coins in integer cents', () => {
  const total = calculateDenominationTotalCents({ '100': 2, '50': 1, '0.50': 3, '0.05': 2 });
  assert.equal(total, 20000 + 5000 + 150 + 10);
});

test('Smart cash closing alerts flag open orders, divergence, and unusual bleed', () => {
  const alerts = evaluateCashClosingAlerts({
    expectedCashCents: 20000,
    countedCashCents: 14000,
    openingBalanceCents: 10000,
    openOrdersCount: 2,
    openOrdersTotalCents: 9000,
    movements: [
      { type: 'sale_in', method: 'cash', amountCents: 10000, settled: true },
      { type: 'bleed', method: 'cash', amountCents: 8000, settled: true },
    ],
    pendingSettlementCents: 15000,
  });
  const codes = alerts.map((a) => a.code);
  assert.ok(codes.includes('OPEN_ORDERS'));
  assert.ok(codes.includes('UNUSUAL_BLEED'));
  assert.ok(codes.includes('PENDING_SETTLEMENT'));
  assert.ok(codes.includes('CASH_SHORTAGE'));
  assert.equal(alerts.find((a) => a.code === 'CASH_SHORTAGE')?.severity, 'critical');
});

test('24 integrity checks return all OK for a clean tenant dataset', () => {
  const res = runAll24IntegrityChecks(buildCleanDataset());
  assert.equal(res.checks.length, 24);
  assert.equal(res.overallStatus, 'ok');
  assert.equal(res.okCount, 24);
  assert.equal(res.warningCount, 0);
  assert.equal(res.criticalCount, 0);
});

test('24 integrity checks detect cross-tenant, double payout, negative stock, and paid mismatch', () => {
  const ds = buildCleanDataset();
  ds.products[0].stockQuantity = -2;
  ds.orders[0].paidCents = 4000;
  ds.orders[0].balanceCents = 1000;
  ds.commissionPayouts.push(
    {
      id: 1,
      barbershopId: 1,
      code: 'COM-1',
      status: 'paid',
      grossCents: 5000,
      cardFeeCents: 0,
      advanceCents: 0,
      commissionCents: 2500,
      netPayoutCents: 2500,
      financialEntryId: null,
      itemIdsJson: ['200'],
    },
    {
      id: 2,
      barbershopId: 1,
      code: 'COM-2',
      status: 'paid',
      grossCents: 5000,
      cardFeeCents: 0,
      advanceCents: 0,
      commissionCents: 2500,
      netPayoutCents: 2500,
      financialEntryId: null,
      itemIdsJson: ['200'],
    },
  );
  ds.financialEntries.push({
    id: 99,
    barbershopId: 999,
    kind: 'payable',
    description: 'Cross',
    amountCents: 1000,
    paidAmountCents: 0,
    interestCents: 0,
    fineCents: 0,
    discountCents: 0,
    dueDate: '2026-12-20',
    status: 'pending',
    recurrenceGroupId: null,
    recurrenceSeq: 1,
  });

  const res = runAll24IntegrityChecks(ds);
  const byId = new Map(res.checks.map((c) => [c.id, c]));
  assert.equal(byId.get('INT-06')?.severity, 'critical');
  assert.equal(byId.get('INT-08')?.severity, 'critical');
  assert.equal(byId.get('INT-14')?.severity, 'warning');
  assert.equal(byId.get('INT-20')?.severity, 'critical');
  assert.equal(byId.get('INT-24')?.severity, 'critical');
  assert.equal(res.overallStatus, 'critical');
});

test('Verifiable AI refuses projection when history is insufficient', () => {
  const result = computeVerifiableInsights({
    todayKey: '2026-12-22',
    orders: [],
    entries: [],
    appointments: [],
    products: [],
    cashRegisters: [],
  });
  const proj = result.insights.find((i) => i.id === 'VER-01-PROJECTION');
  assert.ok(proj);
  assert.equal(proj.confidence, 'insufficient');
  assert.equal(proj.sourceRecordCount, 0);
});

test('Granular RBAC defaults distinguish auditor, financial, reception, barber, and owner', () => {
  const cfg = resolveFinanceConfig(null);
  const auditor = resolveEffectivePermissions('auditor', cfg);
  assert.equal(auditor.viewAuditCenter, true);
  assert.equal(auditor.runIntegrityChecks, true);
  assert.equal(auditor.createSales, false);
  assert.equal(auditor.registerExpenses, false);
  assert.equal(auditor.manageSandbox, false);

  const financial = resolveEffectivePermissions('financial', cfg);
  assert.equal(financial.closeCommissions, true);
  assert.equal(financial.manageTeamPermissions, false);

  assert.equal(DEFAULT_ROLE_PERMISSIONS.barber.viewAuditCenter, false);
  assert.equal(OWNER_PERMISSIONS.manageSandbox, true);
});

import { runAll40IntegrityChecks } from './integrityChecks.ts';
import { buildFriendlyAuditSummary, getAuditActionLabel, isRejectedAuditAction } from './auditLabels.ts';
import type { AuditLogEntry } from '../types/index.ts';

test('40 integrity checks return 40 checks and mark insufficient history as unverifiable instead of false ok', () => {
  const emptyDs: IntegrityDataset = {
    barbershopId: 1,
    todayKey: '2026-12-22',
    cashRegisters: [],
    cashMovements: [],
    orders: [],
    orderItems: [],
    orderPayments: [],
    products: [],
    financialEntries: [],
    commissionPayouts: [],
    appointments: [],
    clients: [],
    auditLogs: [],
  };
  const res = runAll40IntegrityChecks(emptyDs);
  assert.equal(res.checks.length, 40);
  assert.ok(res.unverifiableCount > 0);
  const int07 = res.checks.find((c) => c.id === 'INT-07');
  assert.equal(int07?.severity, 'unverifiable');
  assert.equal(res.checks.find((c) => c.id === 'INT-040')?.severity, 'unverifiable');
});

test('DEF-012: INT-07 catches refunded orders with residual paidCents or active payments and passes clean full_return', () => {
  const ds = buildCleanDataset();
  ds.orders.push({
    id: 101,
    barbershopId: 1,
    code: 'CMD-101-BAD',
    status: 'refunded',
    subtotalCents: 8000,
    discountCents: 0,
    tipCents: 0,
    taxCents: 0,
    totalCents: 8000,
    paidCents: 8000, // inconsistent residual paidCents on refunded order!
    refundedCents: 0,
    balanceCents: 0,
  });
  const badRes = runAll40IntegrityChecks(ds);
  const int07Bad = badRes.checks.find((c) => c.id === 'INT-07');
  assert.equal(int07Bad?.severity, 'critical');
  assert.ok((int07Bad?.evidences || []).some((e) => e.includes('CMD-101-BAD')));

  // Clean refunded order passes INT-07
  ds.orders[1].paidCents = 0;
  ds.orders[1].refundedCents = 8000;
  const goodRes = runAll40IntegrityChecks(ds);
  const int07Good = goodRes.checks.find((c) => c.id === 'INT-07');
  assert.equal(int07Good?.severity, 'ok');
});

test('Audit Center translates technical action keys to PT-BR and formats friendly summaries', () => {
  assert.equal(getAuditActionLabel('order.payment_rejected'), 'Pagamento insuficiente / recusado');
  assert.equal(getAuditActionLabel('order.discount_approved'), 'Desconto excepcional autorizado');
  assert.equal(isRejectedAuditAction('order.payment_rejected'), true);
  assert.equal(isRejectedAuditAction('order.payment_recorded'), false);

  const entry: AuditLogEntry = {
    id: 1,
    barbershopId: 1,
    userId: 1,
    isSandbox: true,
    actorName: 'Lucas',
    actorRole: 'owner',
    action: 'order.payment_rejected',
    entityType: 'order',
    entityId: '99',
    beforeJson: null,
    afterJson: {
      code: 'PDV-TEST1',
      method: 'cash',
      totalCents: 9600,
      tenderedCents: 1000,
      differenceCents: 8600,
      status: 'Pagamento recusado',
    },
    detailsJson: null,
    reason: 'Pagamento insuficiente em dinheiro',
    ipAddress: null,
    createdAt: '2026-12-22T15:00:00Z',
  };
  const summary = buildFriendlyAuditSummary(entry);
  assert.ok(summary.headline.includes('Pagamento insuficiente / recusado'));
  assert.ok(summary.lines.some((l) => l.label === 'Dinheiro entregue' && l.value.includes('10,00')));
  assert.ok(summary.lines.some((l) => l.label === 'Diferença' && l.value.includes('86,00')));
});

