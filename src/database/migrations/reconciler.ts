import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  appointments,
  barbershops,
  cashMovements,
  cashRegisters,
  clients,
  commissionPayouts,
  financialEntries,
  orderItems,
  orderPayments,
  orders,
  products,
  professionals,
  services,
  subscriptionPayments,
} from '../../db/schema.ts';
import type { FirestoreDriver } from '../providers/firestore/client.ts';

export interface ReconciliationMetricDiff {
  metric: string;
  postgresValue: number;
  firestoreValue: number;
  diff: number;
  matched: boolean;
}

export interface ReconciliationReport {
  checkedAt: string;
  barbershopId: number | null;
  allMatchedZeroDiff: boolean;
  metrics: ReconciliationMetricDiff[];
  orphansDetected: number;
}

export async function reconcilePostgresAndFirestore(
  driver: FirestoreDriver,
  barbershopId?: number,
): Promise<ReconciliationReport> {
  const shops = barbershopId
    ? await db.select().from(barbershops).where(eq(barbershops.id, barbershopId))
    : await db.select().from(barbershops);

  let pgClients = 0;
  let fsClients = 0;
  let pgProfessionals = 0;
  let fsProfessionals = 0;
  let pgServices = 0;
  let fsServices = 0;
  let pgAppointments = 0;
  let fsAppointments = 0;
  let pgProducts = 0;
  let fsProducts = 0;
  let pgStockQty = 0;
  let fsStockQty = 0;
  let pgOrdersCount = 0;
  let fsOrdersCount = 0;
  let pgGrossRevenueCents = 0;
  let fsGrossRevenueCents = 0;
  let pgNetRevenueCents = 0;
  let fsNetRevenueCents = 0;
  let pgPendingPayablesCents = 0;
  let fsPendingPayablesCents = 0;
  let pgPendingReceivablesCents = 0;
  let fsPendingReceivablesCents = 0;
  let pgCommissionsCents = 0;
  let fsCommissionsCents = 0;
  let pgCashFlowNetCents = 0;
  let fsCashFlowNetCents = 0;
  let pgRefundsCents = 0;
  let fsRefundsCents = 0;
  let pgSubsCents = 0;
  let fsSubsCents = 0;
  let orphansDetected = 0;

  for (const shop of shops) {
    const [
      cPg,
      pPg,
      sPg,
      aPg,
      prPg,
      oPg,
      oiPg,
      opPg,
      fePg,
      cpPg,
      crPg,
      cmPg,
      subPg,
    ] = await Promise.all([
      db.select().from(clients).where(eq(clients.barbershopId, shop.id)),
      db.select().from(professionals).where(eq(professionals.barbershopId, shop.id)),
      db.select().from(services).where(eq(services.barbershopId, shop.id)),
      db.select().from(appointments).where(eq(appointments.barbershopId, shop.id)),
      db.select().from(products).where(eq(products.barbershopId, shop.id)),
      db.select().from(orders).where(eq(orders.barbershopId, shop.id)),
      db.select().from(orderItems).where(eq(orderItems.barbershopId, shop.id)),
      db.select().from(orderPayments).where(eq(orderPayments.barbershopId, shop.id)),
      db.select().from(financialEntries).where(eq(financialEntries.barbershopId, shop.id)),
      db.select().from(commissionPayouts).where(eq(commissionPayouts.barbershopId, shop.id)),
      db.select().from(cashRegisters).where(eq(cashRegisters.barbershopId, shop.id)),
      db.select().from(cashMovements).where(eq(cashMovements.barbershopId, shop.id)),
      db.select().from(subscriptionPayments).where(eq(subscriptionPayments.barbershopId, shop.id)),
    ]);

    const [
      cFs,
      pFs,
      sFs,
      aFs,
      prFs,
      oFs,
      feFs,
      cpFs,
      cmFs,
    ] = await Promise.all([
      driver.collection(`barbershops/${shop.id}/clients`).get(),
      driver.collection(`barbershops/${shop.id}/professionals`).get(),
      driver.collection(`barbershops/${shop.id}/services`).get(),
      driver.collection(`barbershops/${shop.id}/appointments`).get(),
      driver.collection(`barbershops/${shop.id}/products`).get(),
      driver.collection(`barbershops/${shop.id}/orders`).get(),
      driver.collection(`barbershops/${shop.id}/financialEntries`).get(),
      driver.collection(`barbershops/${shop.id}/commissions`).get(),
      driver.collection(`barbershops/${shop.id}/cashMovements`).get(),
    ]);

    pgClients += cPg.length;
    fsClients += cFs.size;
    pgProfessionals += pPg.length;
    fsProfessionals += pFs.size;
    pgServices += sPg.length;
    fsServices += sFs.size;
    pgAppointments += aPg.length;
    fsAppointments += aFs.size;
    pgProducts += prPg.length;
    fsProducts += prFs.size;
    pgStockQty += prPg.reduce((acc, r) => acc + r.stockQuantity, 0);
    fsStockQty += prFs.docs.reduce((acc, d) => acc + Number(d.data()?.['stockQuantity'] ?? 0), 0);

    const activePgOrders = oPg.filter((o) => o.status !== 'canceled');
    const activeFsOrders = oFs.docs
      .map((d) => d.data()!)
      .filter((o) => o['status'] !== 'canceled');

    pgOrdersCount += oPg.length;
    fsOrdersCount += oFs.size;
    pgGrossRevenueCents += activePgOrders.reduce((acc, o) => acc + o.totalCents, 0);
    fsGrossRevenueCents += activeFsOrders.reduce((acc, o) => acc + Number(o['totalCents'] ?? 0), 0);

    pgRefundsCents += oPg.reduce((acc, o) => acc + o.refundedCents, 0);
    fsRefundsCents += oFs.docs.reduce((acc, d) => acc + Number(d.data()?.['refundedCents'] ?? 0), 0);

    const pgFees = opPg
      .filter((p) => p.status !== 'refunded')
      .reduce((acc, p) => acc + p.feeCents, 0);
    const fsFees = oFs.docs.reduce((acc, d) => {
      const pays = Array.isArray(d.data()?.['payments'])
        ? (d.data()!['payments'] as Array<Record<string, unknown>>)
        : [];
      return (
        acc +
        pays
          .filter((p) => p['status'] !== 'refunded')
          .reduce((s, p) => s + Number(p['feeCents'] ?? 0), 0)
      );
    }, 0);

    pgNetRevenueCents +=
      activePgOrders.reduce((acc, o) => acc + o.totalCents, 0) -
      pgFees -
      oPg.reduce((acc, o) => acc + o.refundedCents, 0);
    fsNetRevenueCents +=
      activeFsOrders.reduce((acc, o) => acc + Number(o['totalCents'] ?? 0), 0) -
      fsFees -
      oFs.docs.reduce((acc, d) => acc + Number(d.data()?.['refundedCents'] ?? 0), 0);

    for (const fe of fePg) {
      if (fe.status === 'pending' || fe.status === 'partial' || fe.status === 'overdue') {
        const rem = Math.max(0, fe.amountCents - fe.paidAmountCents);
        if (fe.kind === 'payable') pgPendingPayablesCents += rem;
        else pgPendingReceivablesCents += rem;
      }
    }
    for (const d of feFs.docs) {
      const fe = d.data()!;
      const st = String(fe['status']);
      if (st === 'pending' || st === 'partial' || st === 'overdue') {
        const rem = Math.max(0, Number(fe['amountCents'] ?? 0) - Number(fe['paidAmountCents'] ?? 0));
        if (fe['kind'] === 'payable') fsPendingPayablesCents += rem;
        else fsPendingReceivablesCents += rem;
      }
    }

    pgCommissionsCents += cpPg
      .filter((c) => c.status !== 'canceled')
      .reduce((acc, c) => acc + c.netPayoutCents, 0);
    fsCommissionsCents += cpFs.docs
      .map((d) => d.data()!)
      .filter((c) => c['status'] !== 'canceled')
      .reduce((acc, c) => acc + Number(c['netPayoutCents'] ?? 0), 0);

    const calcCashDelta = (mType: string, method: string, amt: number): number => {
      if (method !== 'cash') return 0;
      if (mType === 'opening' || mType === 'sale_in' || mType === 'supply' || mType === 'manual_in') {
        return amt;
      }
      if (mType === 'bleed' || mType === 'manual_out' || mType === 'refund') return -Math.abs(amt);
      if (mType === 'adjustment') return amt;
      return 0;
    };

    pgCashFlowNetCents += cmPg.reduce(
      (acc, m) => acc + calcCashDelta(m.type, m.method, m.amountCents),
      0,
    );
    fsCashFlowNetCents += cmFs.docs.reduce((acc, d) => {
      const m = d.data()!;
      return acc + calcCashDelta(String(m['type']), String(m['method']), Number(m['amountCents'] ?? 0));
    }, 0);

    // Check orphans on order items vs orders, cash movements vs cash registers
    const pgOrderIdSet = new Set(oPg.map((o) => o.id));
    for (const oi of oiPg) {
      if (!pgOrderIdSet.has(oi.orderId)) orphansDetected++;
    }
    const pgRegIdSet = new Set(crPg.map((r) => r.id));
    for (const cm of cmPg) {
      if (!pgRegIdSet.has(cm.cashRegisterId)) orphansDetected++;
    }

    pgSubsCents += subPg
      .filter((s) => s.status === 'approved')
      .reduce((acc, s) => acc + s.amountCents, 0);
  }

  const subFsSnap = await driver.collection('subscriptionPayments').get();
  const shopIdSet = new Set(shops.map((s) => s.id));
  fsSubsCents = subFsSnap.docs
    .map((d) => d.data()!)
    .filter((s) => shopIdSet.has(Number(s['barbershopId'])) && s['status'] === 'approved')
    .reduce((acc, s) => acc + Number(s['amountCents'] ?? 0), 0);

  const rawPairs: Array<[string, number, number]> = [
    ['clients_count', pgClients, fsClients],
    ['professionals_count', pgProfessionals, fsProfessionals],
    ['services_count', pgServices, fsServices],
    ['appointments_count', pgAppointments, fsAppointments],
    ['products_count', pgProducts, fsProducts],
    ['stock_total_quantity', pgStockQty, fsStockQty],
    ['orders_count', pgOrdersCount, fsOrdersCount],
    ['gross_revenue_cents', pgGrossRevenueCents, fsGrossRevenueCents],
    ['net_revenue_cents', pgNetRevenueCents, fsNetRevenueCents],
    ['pending_payables_cents', pgPendingPayablesCents, fsPendingPayablesCents],
    ['pending_receivables_cents', pgPendingReceivablesCents, fsPendingReceivablesCents],
    ['commissions_net_cents', pgCommissionsCents, fsCommissionsCents],
    ['cash_flow_net_cents', pgCashFlowNetCents, fsCashFlowNetCents],
    ['refunds_total_cents', pgRefundsCents, fsRefundsCents],
    ['subscriptions_approved_cents', pgSubsCents, fsSubsCents],
  ];

  const metrics: ReconciliationMetricDiff[] = rawPairs.map(([metric, pgVal, fsVal]) => ({
    metric,
    postgresValue: pgVal,
    firestoreValue: fsVal,
    diff: pgVal - fsVal,
    matched: pgVal === fsVal,
  }));

  return {
    checkedAt: new Date().toISOString(),
    barbershopId: barbershopId ?? null,
    allMatchedZeroDiff: metrics.every((m) => m.matched) && orphansDetected === 0,
    metrics,
    orphansDetected,
  };
}
