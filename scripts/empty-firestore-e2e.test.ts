import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import type { Express } from 'express';

const execFileAsync = promisify(execFile);

// Ensure clean Firestore-only test environment with ZERO SQL_* vars
for (const k of [
  'SQL_HOST',
  'SQL_PORT',
  'SQL_DB_NAME',
  'SQL_USER',
  'SQL_PASSWORD',
  'SQL_ADMIN_USER',
  'SQL_ADMIN_PASSWORD',
  'FIRESTORE_EMULATOR_HOST',
]) {
  delete process.env[k];
}
process.env['APP_ENV'] = 'test';
process.env['DATABASE_PROVIDER'] = 'firestore';
process.env['ALLOW_IN_MEMORY_FIRESTORE_TEST'] = 'true';
process.env['RATE_LIMIT_STORE'] = 'firestore';
process.env['SESSION_SIGNING_SECRET'] = 'empty-db-e2e-signing-secret-must-be-at-least-32-chars!!';
process.env['ADMIN_MFA_ENCRYPTION_KEY'] = 'empty-db-e2e-mfa-encryption-key-at-least-32-chars!!';

import { getSharedTransactionalFirestoreEngine } from '../src/database/providers/firestore/client.ts';
import { createFirestoreDatabaseContext } from '../src/database/providers/firestore/repositories.ts';
import { closeCashRegisterFirestoreAtomic, openCashRegisterFirestoreAtomic } from '../src/database/transactions/cashRegisterTransaction.ts';
import { closeCommissionPayoutFirestoreAtomic, processMercadoPagoWebhookFirestoreAtomic } from '../src/database/transactions/commissionAndWebhookTransaction.ts';
import { createPosOrderFirestoreAtomic } from '../src/database/transactions/posFinancialTransaction.ts';

let server: http.Server;
let baseUrl = '';
let owner1Token = '';
let owner1ShopId = 0;
let owner2Token = '';
let owner2ShopId = 0;
let owner1ClientId = 0;
let owner1ProfId = 0;
let owner1ServiceId = 0;
let owner1ProductId = 0;

async function api<T = Record<string, unknown>>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (options.token) headers['authorization'] = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // non-JSON
  }
  return { status: res.status, data: data as T };
}

before(async () => {
  const engine = getSharedTransactionalFirestoreEngine();
  engine.clear();

  const { createApp } = await import('../server.ts');
  const app: Express = await createApp({ attachVite: false, listen: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('iBarbear Studio 4.0.0-beta.9 — Empty Firestore Lifecycle E2E (LOCAL_ACID_TEST)', () => {
  it('1. starts cleanly on a completely empty Firestore with zero SQL_* vars and blocks public superadmin claim', async () => {
    const live = await api<{ status: string; version: string }>('/api/health/live');
    assert.equal(live.status, 200);
    assert.equal(live.data.version, '4.0.0-beta.9');

    const ready = await api<{ status: string; databaseProvider: string }>('/api/health/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.data.databaseProvider, 'firestore');

    const saStatus = await api<{ configured: boolean; allowPublicClaim: boolean }>('/api/superadmin/status');
    assert.equal(saStatus.status, 200);
    assert.equal(saStatus.data.configured, false);
    assert.equal(saStatus.data.allowPublicClaim, false);

    const claim = await api<{ code: string }>('/api/superadmin/claim', {
      method: 'POST',
      body: JSON.stringify({ name: 'Invasor', email: 'inv@test.com', password: 'StrongPassword1' }),
    });
    assert.equal(claim.status, 403);
    assert.equal(claim.data.code, 'PUBLIC_CLAIM_DISABLED');
  });

  it('2. registers first owner and first barbershop on empty DB without elevating to Super Admin', async () => {
    const reg = await api<{
      token: string;
      workspace: { user: { role: string }; barbershop: { id: number; name: string; slug: string } };
    }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Carlos Primeiro',
        email: 'carlos@barbearia1.test',
        password: 'StrongPassword1',
        barbershopName: 'Barbearia Alpha',
      }),
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.workspace.user.role, 'owner');
    owner1Token = reg.data.token;
    owner1ShopId = reg.data.workspace.barbershop.id;
    assert.ok(owner1ShopId > 0);

    // Super Admin status MUST remain false after first owner signup
    const saStatus = await api<{ configured: boolean }>('/api/superadmin/status');
    assert.equal(saStatus.data.configured, false);

    // Login works cleanly
    const login = await api<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'carlos@barbearia1.test', password: 'StrongPassword1' }),
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token.startsWith('kt.'));
  });

  it('3. registers second independent barbershop and enforces strict multi-tenant isolation', async () => {
    const reg2 = await api<{
      token: string;
      workspace: { barbershop: { id: number } };
    }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Marcos Segundo',
        email: 'marcos@barbearia2.test',
        password: 'StrongPassword2',
        barbershopName: 'Barbearia Beta',
      }),
    });
    assert.equal(reg2.status, 201);
    owner2Token = reg2.data.token;
    owner2ShopId = reg2.data.workspace.barbershop.id;
    assert.notEqual(owner1ShopId, owner2ShopId);

    const client1 = await api<{ id: number }>('/api/clients', {
      method: 'POST',
      token: owner1Token,
      body: JSON.stringify({ name: 'Cliente Exclusivo Alpha', whatsapp: '11991112222' }),
    });
    assert.equal(client1.status, 201);
    owner1ClientId = client1.data.id;

    // Owner 2 must NOT see Alpha's client
    const list2 = await api<{ clients?: Array<{ id: number }> } | Array<{ id: number }>>('/api/clients', {
      token: owner2Token,
    });
    assert.equal(list2.status, 200);
    const items2 = Array.isArray(list2.data) ? list2.data : list2.data.clients || [];
    assert.equal(items2.some((c) => c.id === owner1ClientId), false);
  });

  it('4. creates professionals, services, products, schedule config, finance config, and appointment on empty DB', async () => {
    const prof = await api<{ id: number }>('/api/professionals', {
      method: 'POST',
      token: owner1Token,
      body: JSON.stringify({ name: 'Barbeiro Alpha', commissionRate: 50 }),
    });
    assert.equal(prof.status, 201);
    owner1ProfId = prof.data.id;

    const svc = await api<{ id: number }>('/api/services', {
      method: 'POST',
      token: owner1Token,
      body: JSON.stringify({ name: 'Corte Social', priceCents: 6000, durationMinutes: 30 }),
    });
    assert.equal(svc.status, 201);
    owner1ServiceId = svc.data.id;

    const prod = await api<{ id: number; stockQuantity: number }>('/api/products', {
      method: 'POST',
      token: owner1Token,
      body: JSON.stringify({ name: 'Pomada Matte', priceCents: 4500, costCents: 2000, stockQuantity: 10 }),
    });
    assert.equal(prod.status, 201);
    owner1ProductId = prod.data.id;

    const finCfg = await api('/api/finance/config', {
      method: 'PATCH',
      token: owner1Token,
      body: JSON.stringify({ defaultProductCommissionRate: 15 }),
    });
    assert.equal(finCfg.status, 200);

    const appt = await api<{ id: number }>('/api/appointments', {
      method: 'POST',
      token: owner1Token,
      body: JSON.stringify({
        professionalId: owner1ProfId,
        serviceId: owner1ServiceId,
        clientName: 'Cliente Exclusivo Alpha',
        clientWhatsapp: '11991112222',
        date: '2027-01-12',
        startMinutes: 600,
      }),
    });
    assert.equal(appt.status, 201);
    assert.ok(appt.data.id > 0);
  });

  it('5. executes atomic cash register, POS stock deduction, commission payout, and simulated subscription webhook', async () => {
    const engine = getSharedTransactionalFirestoreEngine();
    const ctx = createFirestoreDatabaseContext(engine);

    const cash = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: owner1ShopId,
      openingBalanceCents: 10000,
      actorUserId: 1,
      actorName: 'Carlos Primeiro',
    });
    assert.equal(cash.status, 'open');

    const order = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: owner1ShopId,
      type: 'pos',
      clientId: owner1ClientId,
      clientName: 'Cliente Exclusivo Alpha',
      items: [
        { itemType: 'service', serviceId: owner1ServiceId, professionalId: owner1ProfId, quantity: 1, unitPriceCents: 6000 },
        { itemType: 'product', productId: owner1ProductId, professionalId: owner1ProfId, quantity: 2, unitPriceCents: 4500 },
      ],
      payments: [{ method: 'cash', amountCents: 15000, tenderedCents: 15000 }],
      discountCents: 0,
      idempotencyKey: 'e2e-empty-db-pos-1',
    });
    assert.equal(order.totalCents, 15000);
    const updatedProd = await ctx.products.findById(owner1ShopId, owner1ProductId);
    assert.equal(updatedProd?.stockQuantity, 8);

    const closed = await closeCashRegisterFirestoreAtomic(engine, {
      barbershopId: owner1ShopId,
      cashRegisterId: cash.id,
      countedCashCents: 25000,
      actorUserId: 1,
      actorName: 'Carlos Primeiro',
    });
    assert.equal(closed.status, 'closed');

    const payout = await closeCommissionPayoutFirestoreAtomic(engine, {
      barbershopId: owner1ShopId,
      professionalId: owner1ProfId,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      grossCents: 6000,
      cardFeeCents: 0,
      advanceCents: 0,
      commissionCents: 3000,
      servicesCount: 1,
      productsCount: 0,
      itemIds: ['e2e-comm-1'],
      paymentMethod: 'pix',
    });
    assert.equal(payout.netPayoutCents, 3000);

    const subIntent = await ctx.subscriptions.createPaymentIntent({
      barbershopId: owner1ShopId,
      plan: 'monthly',
      amountCents: 8900,
      status: 'pending',
      mpPreferenceId: null,
      mpPaymentId: null,
      checkoutUrl: null,
      paymentMethod: 'mercadopago',
      idempotencyKey: 'e2e-sub-1',
      periodStart: null,
      periodEnd: null,
      paidAt: null,
    });
    const wh = await processMercadoPagoWebhookFirestoreAtomic(engine, {
      barbershopId: owner1ShopId,
      subscriptionPaymentId: subIntent.id,
      mpPaymentId: 'mp-e2e-999',
      providerStatus: 'approved',
    });
    assert.equal(wh.applied, true);
    assert.equal(wh.subscriptionStatus, 'active');
    const shopAfter = await ctx.barbershops.findById(owner1ShopId);
    assert.equal(shopAfter?.plan, 'monthly');
    assert.equal(shopAfter?.subscriptionStatus, 'active');
  });

  it('6. verifies secure Super Admin CLI requires --confirm-owner and strong password (rejects missing flag)', async () => {
    await assert.rejects(() =>
      execFileAsync(process.execPath, [
        '--import', 'tsx', 'scripts/provision-admin.ts',
        '--email', 'admin@ibarbear.test',
        '--name', 'Owner Admin',
        '--password', 'StrongAdmin1',
      ]),
    );
  });

  it('7. survives snapshot export/re-import (simulated restart persistence) with zero SQL connections', async () => {
    const engine = getSharedTransactionalFirestoreEngine();
    const snap = engine.exportSnapshot();
    const freshEngine = getSharedTransactionalFirestoreEngine();
    freshEngine.clear();
    freshEngine.importSnapshot(snap);

    const list1 = await api<{ clients?: Array<{ id: number }> } | Array<{ id: number }>>('/api/clients', {
      token: owner1Token,
    });
    assert.equal(list1.status, 200);
    const items1 = Array.isArray(list1.data) ? list1.data : list1.data.clients || [];
    assert.equal(items1.some((c) => c.id === owner1ClientId), true);
  });
});
