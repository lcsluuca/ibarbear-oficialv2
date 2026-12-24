import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCommissions,
  calculateSaaSMetrics,
  isSubscriptionBlocked,
  percentDelta,
} from './finance';

test('calculateCommissions counts ONLY completed appointments and handles card fee deduction', () => {
  const rows = calculateCommissions(
    [
      // Prompt example: R$ 5.000,00 @ 50% -> R$ 2.500,00 payout / R$ 2.500,00 shop
      {
        professionalId: 1,
        status: 'completed',
        priceCentsSnapshot: 500000,
        commissionRateSnapshot: 50,
        cardFeeRateSnapshot: 0,
        deductCardFeeSnapshot: false,
        paymentMethod: 'pix',
      },
      // Pending must NOT count toward commission
      {
        professionalId: 1,
        status: 'pending',
        priceCentsSnapshot: 20000,
        commissionRateSnapshot: 50,
        cardFeeRateSnapshot: 0,
        deductCardFeeSnapshot: false,
        paymentMethod: 'pix',
      },
      // Canceled must NOT count
      {
        professionalId: 1,
        status: 'canceled',
        priceCentsSnapshot: 10000,
        commissionRateSnapshot: 50,
        cardFeeRateSnapshot: 0,
        deductCardFeeSnapshot: false,
        paymentMethod: 'cash',
      },
      // Barber 2: R$ 100,00 credit card with 3.00% fee deducted, 50% commission -> fee R$ 3, net R$ 97, payout R$ 48,50
      {
        professionalId: 2,
        status: 'completed',
        priceCentsSnapshot: 10000,
        commissionRateSnapshot: 50,
        cardFeeRateSnapshot: 300,
        deductCardFeeSnapshot: true,
        paymentMethod: 'credit',
      },
    ],
    [
      { id: 1, name: 'Lucas', photoUrl: null, commissionRate: 50 },
      { id: 2, name: 'Rafael', photoUrl: null, commissionRate: 50 },
    ],
  );

  const lucas = rows.find((r) => r.professionalId === 1)!;
  assert.equal(lucas.grossCents, 500000);
  assert.equal(lucas.payoutCents, 250000);
  assert.equal(lucas.shopShareCents, 250000);
  assert.equal(lucas.completedCount, 1);

  const rafael = rows.find((r) => r.professionalId === 2)!;
  assert.equal(rafael.cardFeeCents, 300);
  assert.equal(rafael.netBaseCents, 9700);
  assert.equal(rafael.payoutCents, 4850);
  assert.equal(rafael.shopShareCents, 4850);
});

test('isSubscriptionBlocked blocks expired non-demo tenants and allows active or demo', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  assert.equal(
    isSubscriptionBlocked(
      { isDemo: false, subscriptionStatus: 'active', subscriptionExpiresAt: '2026-12-25T00:00:00Z' },
      now,
    ),
    false,
  );
  assert.equal(
    isSubscriptionBlocked(
      { isDemo: false, subscriptionStatus: 'active', subscriptionExpiresAt: '2026-12-10T00:00:00Z' },
      now,
    ),
    true,
  );
  assert.equal(
    isSubscriptionBlocked(
      { isDemo: true, subscriptionStatus: 'expired', subscriptionExpiresAt: '2025-01-01T00:00:00Z' },
      now,
    ),
    false,
  );
});

test('calculateSaaSMetrics computes MRR, ARR, and status counts', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const metrics = calculateSaaSMetrics(
    [
      {
        id: 1,
        name: 'A',
        slug: 'a',
        ownerName: 'O1',
        ownerEmail: 'o1@x.com',
        city: 'SP',
        state: 'SP',
        plan: 'monthly',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: '2027-01-10T00:00:00Z',
        createdAt: '2026-10-01T00:00:00Z',
        isDemo: false,
        isPublished: true,
        appointmentCount: 40,
        professionalCount: 3,
        completedRevenueCents: 300000,
      },
      {
        id: 2,
        name: 'B',
        slug: 'b',
        ownerName: 'O2',
        ownerEmail: 'o2@x.com',
        city: 'RJ',
        state: 'RJ',
        plan: 'annual',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: '2026-12-21T00:00:00Z',
        createdAt: '2026-11-01T00:00:00Z',
        isDemo: false,
        isPublished: true,
        appointmentCount: 25,
        professionalCount: 2,
        completedRevenueCents: 200000,
      },
      {
        id: 3,
        name: 'C',
        slug: 'c',
        ownerName: 'O3',
        ownerEmail: 'o3@x.com',
        city: 'BH',
        state: 'MG',
        plan: 'monthly',
        subscriptionStatus: 'expired',
        subscriptionExpiresAt: '2026-12-01T00:00:00Z',
        createdAt: '2026-09-01T00:00:00Z',
        isDemo: false,
        isPublished: false,
        appointmentCount: 10,
        professionalCount: 1,
        completedRevenueCents: 50000,
      },
    ],
    now,
  );
  assert.equal(metrics.totalBarbershops, 3);
  assert.equal(metrics.active, 2);
  assert.equal(metrics.expired, 1);
  assert.equal(metrics.expiringSoon, 1);
  assert.equal(metrics.totalAppointments, 75);
  assert.equal(metrics.mrrCents, 8900 + Math.round(89000 / 12));
  assert.equal(percentDelta(150, 100), 50);
});
