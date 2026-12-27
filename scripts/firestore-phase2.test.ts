import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { Express } from 'express';

// Force pure Firestore mode before any server/config modules are imported.
process.env['APP_ENV'] = 'test';
process.env['DATABASE_PROVIDER'] = 'firestore';
process.env['ALLOW_IN_MEMORY_FIRESTORE_TEST'] = 'true';
process.env['RATE_LIMIT_STORE'] = 'firestore';
process.env['SESSION_SIGNING_SECRET'] = 'phase2-test-signing-secret-must-be-at-least-32-chars!!';
process.env['ADMIN_MFA_ENCRYPTION_KEY'] = 'phase2-test-mfa-encryption-key-at-least-32-chars!!';
process.env['SUPERADMIN_PASSCODE'] = 'SuperAdminPass#2026';

import { getSharedTransactionalFirestoreEngine } from '../src/database/providers/firestore/client.ts';
import { getDatabaseContext } from '../src/database/repositories/factory.ts';
import { hashPassword } from '../src/middleware/auth.ts';
import { closeCashRegisterFirestoreAtomic, openCashRegisterFirestoreAtomic, recordCashMovementFirestoreAtomic } from '../src/database/transactions/cashRegisterTransaction.ts';
import { closeCommissionPayoutFirestoreAtomic, processMercadoPagoWebhookFirestoreAtomic } from '../src/database/transactions/commissionAndWebhookTransaction.ts';
import { createPosOrderFirestoreAtomic } from '../src/database/transactions/posFinancialTransaction.ts';
import { refundOrderFirestoreAtomic } from '../src/database/transactions/refundTransaction.ts';

let server: http.Server;
let baseUrl = '';
let demoToken = '';
let demoShopId = 0;
let demoSlug = '';
let firstServiceId = 0;
let firstProfId = 0;
let adminToken = '';

async function api<T = Record<string, unknown>>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<{ status: number; data: T; rawText: string }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (options.token) {
    headers['authorization'] = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
  });
  const rawText = await res.text();
  let data: unknown = rawText;
  try {
    data = JSON.parse(rawText);
  } catch {
    // non-JSON response
  }
  return { status: res.status, data: data as T, rawText };
}

async function rawFetch(path: string, options: RequestInit & { token?: string } = {}) {
  const headers: Record<string, string> = { ...((options.headers as Record<string, string>) || {}) };
  if (options.token) headers['authorization'] = `Bearer ${options.token}`;
  return fetch(`${baseUrl}${path}`, { ...options, headers });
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
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('IBarbear Studio 4.0.0-beta.9 — Firestore HTTP Integration', () => {
  it('1. health endpoints report firestore provider and version 4.0.0-beta.9 without leaking secrets', async () => {
    const live = await api<{ status: string; version: string }>('/api/health/live');
    assert.equal(live.status, 200);
    assert.equal(live.data.status, 'ok');
    assert.equal(live.data.version, '4.0.0-beta.9');

    const ready = await api<{ status: string; version: string; databaseProvider: string }>('/api/health/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.data.version, '4.0.0-beta.9');
    assert.equal(ready.data.databaseProvider, 'firestore');
    assert.equal(ready.rawText.includes('SESSION_SIGNING_SECRET'), false);
    assert.equal(ready.rawText.includes('FIREBASE_PRIVATE_KEY'), false);
  });

  it('2. auth demo flow creates persisted Firestore session, works on /api/clients, and logout revokes it', async () => {
    const demo = await api<{
      token: string;
      workspace: {
        barbershop: { id: number; slug: string };
        services: Array<{ id: number }>;
        professionals: Array<{ id: number }>;
      };
    }>('/api/auth/demo', { method: 'POST' });
    assert.equal(demo.status, 200);
    assert.ok(demo.data.token.startsWith('kt.'));
    demoToken = demo.data.token;
    demoShopId = demo.data.workspace.barbershop.id;
    demoSlug = demo.data.workspace.barbershop.slug;
    firstServiceId = demo.data.workspace.services[0]?.id ?? 0;
    firstProfId = demo.data.workspace.professionals[0]?.id ?? 0;
    assert.ok(demoShopId > 0);
    assert.ok(firstServiceId > 0);
    assert.ok(firstProfId > 0);

    // Create a second disposable session and verify logout revokes it
    const temp = await api<{ token: string }>('/api/auth/demo', { method: 'POST' });
    assert.equal(temp.status, 200);
    const beforeLogout = await api('/api/auth/sessions', { token: temp.data.token });
    assert.equal(beforeLogout.status, 200);
    const logout = await api('/api/auth/logout', { method: 'POST', token: temp.data.token });
    assert.equal(logout.status, 200);
    const afterLogout = await api('/api/auth/sessions', { token: temp.data.token });
    assert.equal(afterLogout.status, 401);
  });

  it('3. clients CRUD sets sharedPhoneFlag=true automatically for family members sharing a WhatsApp number', async () => {
    const first = await api<{ id: number; name: string; sharedPhoneFlag: boolean }>('/api/clients', {
      method: 'POST',
      token: demoToken,
      body: JSON.stringify({
        name: 'Carlos Família',
        whatsapp: '11999887766',
      }),
    });
    assert.equal(first.status, 201);
    assert.equal(first.data.sharedPhoneFlag, false);

    // Family member sharing the same phone is permitted and flagged with sharedPhoneFlag: true
    const family = await api<{ id: number; sharedPhoneFlag: boolean }>('/api/clients', {
      method: 'POST',
      token: demoToken,
      body: JSON.stringify({
        name: 'Lucas Filho',
        whatsapp: '11999887766',
      }),
    });
    assert.equal(family.status, 201);
    assert.equal(family.data.sharedPhoneFlag, true);
    assert.notEqual(family.data.id, first.data.id);
  });

  it('4. cut photo upload offloads binary to StorageProvider, keeps imageData=null, serves bytes, and deletes cleanly', async () => {
    const client = await api<{ id: number }>('/api/clients', {
      method: 'POST',
      token: demoToken,
      body: JSON.stringify({
        name: 'Cliente Foto Teste',
        whatsapp: '11977665544',
        photoConsent: true,
      }),
    });
    assert.equal(client.status, 201);

    const png1x1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8X8AAAAASUVORK5CYII=';

    const upload = await api<{ id: number; imageUrl: string; hasBinaryData: boolean }>(
      `/api/clients/${client.data.id}/photos`,
      {
        method: 'POST',
        token: demoToken,
        body: JSON.stringify({
          imageBase64: png1x1,
          imageMimeType: 'image/png',
          caption: 'Fade lateral',
          consentGranted: true,
          isPrivate: true,
        }),
      },
    );
    assert.equal(upload.status, 201);
    assert.equal(upload.data.hasBinaryData, true);
    assert.ok(upload.data.imageUrl.startsWith('/api/storage/'));

    // Verify Firestore document stored imageData=null (no raw base64 bloat)
    const ctx = getDatabaseContext();
    const storedPhotos = await ctx.crm.listCutPhotos(demoShopId, client.data.id);
    const saved = storedPhotos.find((p) => p.id === upload.data.id);
    assert.ok(saved);
    assert.equal(saved.imageData, null);

    // Fetch offloaded file with tenant auth
    const fileRes = await rawFetch(`/api/clients/${client.data.id}/photos/${upload.data.id}/file`, {
      token: demoToken,
    });
    assert.equal(fileRes.status, 200);
    assert.ok((fileRes.headers.get('content-type') || '').includes('image/png'));
    const bytes = new Uint8Array(await fileRes.arrayBuffer());
    assert.ok(bytes.length > 0);

    // Delete photo cleanly
    const del = await api(`/api/clients/${client.data.id}/photos/${upload.data.id}`, {
      method: 'DELETE',
      token: demoToken,
    });
    assert.equal(del.status, 200);
  });

  it('5. public booking prevents concurrent double-booking on identical slot', async () => {
    const publicInfo = await api<{ barbershop: { slug: string } }>(`/api/public/${demoSlug}`);
    assert.equal(publicInfo.status, 200);

    const payload = (name: string, phone: string) => ({
      professionalId: firstProfId,
      serviceId: firstServiceId,
      date: '2027-02-10',
      startMinutes: 600,
      clientName: name,
      clientWhatsapp: phone,
    });

    const [r1, r2] = await Promise.all([
      api(`/api/public/${demoSlug}/appointments`, {
        method: 'POST',
        body: JSON.stringify(payload('Booking Um', '11955443322')),
      }),
      api(`/api/public/${demoSlug}/appointments`, {
        method: 'POST',
        body: JSON.stringify(payload('Booking Dois', '11955443311')),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);
  });

  it('6. sandbox enter, seed across presets, reset, and isolation work under Firestore', async () => {
    const entered = await api<{
      token: string;
      sandboxShopId: number;
      workspace: { barbershop: { id: number; isSandbox: boolean } };
    }>('/api/sandbox/enter', { method: 'POST', token: demoToken });
    assert.equal(entered.status, 200);
    assert.equal(entered.data.workspace.barbershop.isSandbox, true);
    const sbId = entered.data.sandboxShopId;
    const sbToken = entered.data.token;
    assert.notEqual(sbId, demoShopId);

    // Seed with critical_stock preset
    const seed1 = await api<{ ok: boolean; preset: string }>('/api/sandbox/seed', {
      method: 'POST',
      token: sbToken,
      body: JSON.stringify({ preset: 'critical_stock' }),
    });
    assert.equal(seed1.status, 201);
    assert.equal(seed1.data.preset, 'critical_stock');

    // Reset sandbox and re-seed with full preset
    const resetRes = await api<{ ok: boolean }>('/api/sandbox/reset', {
      method: 'POST',
      token: sbToken,
    });
    assert.equal(resetRes.status, 200);

    const seed2 = await api<{ ok: boolean }>('/api/sandbox/seed', {
      method: 'POST',
      token: sbToken,
      body: JSON.stringify({ preset: 'full' }),
    });
    assert.equal(seed2.status, 201);

    // Exit sandbox returns to production shop
    const exited = await api<{ workspace: { barbershop: { id: number; isSandbox: boolean } } }>(
      '/api/sandbox/exit',
      {
        method: 'POST',
        token: sbToken,
      },
    );
    assert.equal(exited.status, 200);
    assert.equal(exited.data.workspace.barbershop.isSandbox, false);
    assert.equal(exited.data.workspace.barbershop.id, demoShopId);
  });

  it('7. transactional invariants: cash register, POS split/discount/stock/refund, commission double-pay guard, MP webhook', async () => {
    const engine = getSharedTransactionalFirestoreEngine();
    const ctx = getDatabaseContext();

    const shop = await ctx.barbershops.findById(demoShopId);
    assert.ok(shop);

    const svc = await ctx.services.create({
      barbershopId: demoShopId,
      name: 'Serviço Integração',
      description: '',
      category: 'Cabelo',
      priceCents: 6000,
      durationMinutes: 40,
      defaultCommissionRate: 50,
      isActive: true,
    });
    const prod = await ctx.products.create({
      barbershopId: demoShopId,
      name: 'Pomada Integração',
      category: 'Finalização',
      description: '',
      photoUrl: null,
      barcode: null,
      costCents: 1500,
      priceCents: 4000,
      stockQuantity: 2,
      minStock: 1,
      isActive: true,
      showOnPublic: true,
    });

    // Cash register lifecycle
    const reg = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      openingBalanceCents: 10000,
    });
    await assert.rejects(() =>
      openCashRegisterFirestoreAtomic(engine, {
        barbershopId: demoShopId,
        openingBalanceCents: 5000,
      }),
    );
    await recordCashMovementFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      cashRegisterId: reg.id,
      type: 'supply',
      amountCents: 2000,
      reason: 'Troco inicial extra',
      idempotencyKey: 'p2-sup-1',
    });

    // POS split payment + discount reason enforcement + stock decrement
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: demoShopId,
        type: 'pos',
        discountCents: 500,
        discountReason: '',
        items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      }),
    );
    const order = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      type: 'pos',
      professionalId: firstProfId,
      items: [
        { itemType: 'service', serviceId: svc.id, quantity: 1 },
        { itemType: 'product', productId: prod.id, quantity: 2 },
      ],
      payments: [
        { method: 'cash', amountCents: 4000, tenderedCents: 5000 },
        { method: 'pix', amountCents: 10000 },
      ],
    });
    assert.equal(order.totalCents, 14000);
    assert.equal((await ctx.products.findById(demoShopId, prod.id))?.stockQuantity, 0);

    // Full refund restores stock
    const refRes = await refundOrderFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      orderId: order.id,
      mode: 'full',
      reason: 'Teste de estorno atômico',
    });
    assert.equal(refRes.restockedUnits, 2);
    assert.equal((await ctx.products.findById(demoShopId, prod.id))?.stockQuantity, 2);

    // Close cash register requiring justification if divergent
    await assert.rejects(() =>
      closeCashRegisterFirestoreAtomic(engine, {
        barbershopId: demoShopId,
        cashRegisterId: reg.id,
        countedCashCents: 999999,
      }),
    );
    const closed = await closeCashRegisterFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      cashRegisterId: reg.id,
      countedCashCents: 12000,
      divergenceReason: 'Conferência final OK',
    });
    assert.equal(closed.status, 'closed');

    // Commission payout double-pay guard (overlapping itemIds blocked)
    await closeCommissionPayoutFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      professionalId: firstProfId,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-26',
      grossCents: 20000,
      cardFeeCents: 0,
      advanceCents: 0,
      commissionCents: 10000,
      servicesCount: 2,
      productsCount: 0,
      itemIds: ['p2-item-1'],
      paymentMethod: 'pix',
    });
    await assert.rejects(() =>
      closeCommissionPayoutFirestoreAtomic(engine, {
        barbershopId: demoShopId,
        professionalId: firstProfId,
        periodStart: '2026-12-01',
        periodEnd: '2026-12-26',
        grossCents: 20000,
        cardFeeCents: 0,
        advanceCents: 0,
        commissionCents: 10000,
        servicesCount: 2,
        productsCount: 0,
        itemIds: ['p2-item-1'],
        paymentMethod: 'pix',
      }),
    );

    // MP webhook idempotency & out-of-order protection
    const intent = await ctx.subscriptions.createPaymentIntent({
      barbershopId: demoShopId,
      plan: 'monthly',
      amountCents: 8900,
      status: 'pending',
      paymentMethod: 'pix',
      idempotencyKey: 'p2-mp-idem',
      mpPaymentId: null,
      mpPreferenceId: null,
      checkoutUrl: null,
      paidAt: null,
      periodStart: null,
      periodEnd: null,
    });
    const w1 = await processMercadoPagoWebhookFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      subscriptionPaymentId: intent.id,
      mpPaymentId: 'MP-P2-100',
      providerStatus: 'approved',
    });
    assert.equal(w1.applied, true);
    const w2 = await processMercadoPagoWebhookFirestoreAtomic(engine, {
      barbershopId: demoShopId,
      subscriptionPaymentId: intent.id,
      mpPaymentId: 'MP-P2-100',
      providerStatus: 'approved',
    });
    assert.equal(w2.applied, false);
  });

  it('8. superadmin Firestore quota endpoint returns live metrics and supports reset', async () => {
    const ctx = getDatabaseContext();
    const adminPassHash = await hashPassword('Phase2Admin#2026');
    const adminAccount = await ctx.superadmin.createAccount({
      email: 'phase2-admin@ibarbear.test',
      name: 'Phase 2 Admin',
      passwordHash: adminPassHash,
      role: 'global_admin',
      mfaEnabled: false,
      mfaSecretEnc: null,
      mfaRecoveryHashesJson: [],
      tokenVersion: 1,
      failedAttempts: 0,
      lockedUntil: null,
      isActive: true,
      lastLoginAt: null,
    });
    assert.ok(adminAccount.id > 0);

    // Create a persisted superadmin session directly via auth service
    const { createPersistedSession } = await import('../src/middleware/auth.ts');
    const saSession = await createPersistedSession({
      userId: 0,
      uid: `superadmin:${adminAccount.id}`,
      adminAccountId: adminAccount.id,
      kind: 'superadmin',
      tokenVersion: 1,
      ttlSeconds: 3600,
    });
    adminToken = saSession.token;

    // Unauthenticated access must fail
    const unauth = await api('/api/superadmin/firestore/quota');
    assert.equal(unauth.status, 401);

    const quotaRes = await api<{
      provider: string;
      mode: string;
      quota: { reads: number; writes: number; sparkDailyLimits: { reads: number } };
      projections: Array<{ shopCount: number }>;
    }>('/api/superadmin/firestore/quota', { token: adminToken });
    assert.equal(quotaRes.status, 200);
    assert.equal(quotaRes.data.provider, 'firestore');
    assert.ok(quotaRes.data.quota.reads > 0);
    assert.ok(quotaRes.data.quota.writes > 0);
    assert.ok(quotaRes.data.projections.length >= 5);

    const resetRes = await api<{ ok: boolean; quota: { reads: number; writes: number } }>(
      '/api/superadmin/firestore/quota/reset',
      { method: 'POST', token: adminToken },
    );
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.data.ok, true);
    // Audit log append right after reset reads sequence doc (1 read) and writes audit entry + sequence (<= 2 writes)
    assert.ok(resetRes.data.quota.reads <= 2);
    assert.ok(resetRes.data.quota.writes <= 2);
  });
});
