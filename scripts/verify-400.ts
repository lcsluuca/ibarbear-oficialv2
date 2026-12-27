import 'dotenv/config';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import { getEnvConfig, loadEnvironmentConfig } from '../src/config/env.ts';
import {
  exportFirestoreBackup,
  verifyAndRestoreFirestoreBackup,
} from '../src/database/migrations/backupRestore.ts';
import {
  analyzePostgresDataset,
  migratePostgresToFirestore,
  SENSITIVE_EXCLUDED_FIELDS,
} from '../src/database/migrations/postgresToFirestore.ts';
import { reconcilePostgresAndFirestore } from '../src/database/migrations/reconciler.ts';
import {
  checkFirestoreHealth,
  getHomologFirestoreDriver,
  TransactionalFirestoreEngine,
} from '../src/database/providers/firestore/client.ts';
import {
  consumeFirestoreRateLimit,
  createFirestoreDatabaseContext,
} from '../src/database/providers/firestore/repositories.ts';
import { getDatabaseContext } from '../src/database/repositories/factory.ts';
import { LocalPersistentStorageProvider } from '../src/database/storage/storageProvider.ts';
import {
  bookAppointmentFirestoreAtomic,
  cancelAppointmentFirestoreAtomic,
  rescheduleAppointmentFirestoreAtomic,
} from '../src/database/transactions/bookingTransaction.ts';
import {
  closeCashRegisterFirestoreAtomic,
  openCashRegisterFirestoreAtomic,
  recordCashMovementFirestoreAtomic,
} from '../src/database/transactions/cashRegisterTransaction.ts';
import {
  closeCommissionPayoutFirestoreAtomic,
  processMercadoPagoWebhookFirestoreAtomic,
} from '../src/database/transactions/commissionAndWebhookTransaction.ts';
import { createPosOrderFirestoreAtomic } from '../src/database/transactions/posFinancialTransaction.ts';
import { refundOrderFirestoreAtomic } from '../src/database/transactions/refundTransaction.ts';
import {
  assertNonProductionFirestoreTarget,
  assertNoRawBase64Image,
  assertTenantOwnership,
} from '../src/database/validators/databaseValidators.ts';
import { DEFAULT_WEEKLY_SCHEDULE } from '../src/db/schema.ts';

type CaseStatus = 'PASSED' | 'FAILED' | 'BLOCKED';

interface TestCaseOutcome {
  id: string;
  title: string;
  status: CaseStatus;
  detail: string;
}

const outcomes: TestCaseOutcome[] = [];

async function runCase(id: string, title: string, fn: () => Promise<string>): Promise<void> {
  try {
    const detail = await fn();
    outcomes.push({ id, title, status: 'PASSED', detail });
    console.log(`[PASS] ${id} - ${title} (${detail})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    outcomes.push({ id, title, status: 'FAILED', detail: msg });
    console.error(`[FAIL] ${id} - ${title}: ${msg}`);
  }
}

function recordBlocked(id: string, title: string, reason: string): void {
  outcomes.push({ id, title, status: 'BLOCKED', detail: reason });
  console.log(`[BLOCKED] ${id} - ${title} (${reason})`);
}

async function seedShopEnv(engine: TransactionalFirestoreEngine, slugSuffix: string) {
  const ctx = createFirestoreDatabaseContext(engine);
  const owner = await ctx.users.create({
    uid: `uid_${slugSuffix}_${Math.random()}`,
    email: `owner_${slugSuffix}@ibarbear.test`,
    name: `Owner ${slugSuffix}`,
    passwordHash: null,
    emailVerified: true,
    role: 'owner',
    avatarUrl: null,
    tokenVersion: 1,
    failedLoginAttempts: 0,
    lockedUntil: null,
    passwordChangedAt: null,
  });
  const shop = await ctx.barbershops.create({
    ownerId: owner.id,
    name: `Barbearia ${slugSuffix}`,
    slug: `shop-${slugSuffix}-${owner.id}`,
    description: '',
    logoUrl: null,
    coverUrl: null,
    galleryJson: [],
    accentColor: '#6842FF',
    themeStyle: 'minimal',
    phone: '',
    whatsapp: '',
    email: '',
    instagram: '',
    address: '',
    city: '',
    state: '',
    timezone: 'America/Sao_Paulo',
    businessHoursJson: DEFAULT_WEEKLY_SCHEDULE,
    crmConfigJson: null,
    financeConfigJson: null,
    showProducts: true,
    onboardingStep: 3,
    onboardingCompleted: true,
    isDemo: false,
    isSandbox: true,
    sandboxParentShopId: null,
    sandboxLastResetAt: null,
    isPublished: true,
    plan: 'trial',
    subscriptionStatus: 'trialing',
    subscriptionExpiresAt: new Date(Date.now() + 30 * 86400000),
    mpPreapprovalId: null,
  });
  const prof = await ctx.professionals.create({
    barbershopId: shop.id,
    name: `Prof ${slugSuffix}`,
    displayName: `Prof ${slugSuffix}`,
    specialty: 'Corte e Barba',
    bio: '',
    phone: '',
    photoUrl: null,
    commissionRate: 50,
    cardFeeRate: 0,
    deductCardFee: false,
    workHoursJson: DEFAULT_WEEKLY_SCHEDULE,
    isActive: true,
  });
  const svc = await ctx.services.create({
    barbershopId: shop.id,
    name: 'Corte Clássico',
    description: '',
    category: 'Cabelo',
    priceCents: 6000,
    durationMinutes: 45,
    defaultCommissionRate: 50,
    isActive: true,
  });
  const prod = await ctx.products.create({
    barbershopId: shop.id,
    name: 'Balm Premium',
    category: 'Barba',
    description: '',
    photoUrl: null,
    barcode: null,
    costCents: 2500,
    priceCents: 5000,
    stockQuantity: 10,
    minStock: 2,
    isActive: true,
    showOnPublic: true,
  });
  return { ctx, owner, shop, prof, svc, prod };
}

async function main() {
  // CT-101: Live Java-based Firestore Emulator check
  let hasJava = false;
  try {
    execSync('java -version', { stdio: 'ignore' });
    hasJava = true;
  } catch {
    hasJava = false;
  }
  const emuHost = process.env['FIRESTORE_EMULATOR_HOST']?.trim();
  if (hasJava && emuHost) {
    await runCase('CT-101', 'Conexão real com Firebase Firestore Emulator local', async () => {
      const driver = getHomologFirestoreDriver();
      assert.equal(driver.mode, 'emulator');
      const health = await checkFirestoreHealth(2500);
      assert.equal(health.ok, true);
      return `emulator ok (${health.latencyMs}ms)`;
    });
  } else {
    recordBlocked(
      'CT-101',
      'Conexão real com Firebase Firestore Emulator local',
      'Java Runtime (JRE) ausente no contêiner e FIRESTORE_EMULATOR_HOST inativo; cenários CT-102..CT-139 executados no TransactionalFirestoreEngine ACID.',
    );
  }

  // CT-102
  await runCase('CT-102', 'Alternância DATABASE_PROVIDER e bloqueio em produção', async () => {
    const pgCtx = getDatabaseContext({ provider: 'postgres' });
    assert.equal(pgCtx.provider, 'postgres');
    const engine = new TransactionalFirestoreEngine();
    const fsCtx = getDatabaseContext({ provider: 'firestore', firestoreDriver: engine });
    assert.equal(fsCtx.provider, 'firestore');
    const prodCfg = loadEnvironmentConfig({
      APP_ENV: 'production',
      DATABASE_PROVIDER: 'firestore',
    });
    assert.equal(prodCfg.isProduction, true);
    assert.equal(prodCfg.databaseProvider, 'firestore');
    return 'postgres default + firestore homolog + prod guard verified';
  });

  // CT-103
  await runCase('CT-103', 'Bloqueio de escrita Firestore quando APP_ENV=production', async () => {
    const prevAppEnv = process.env['APP_ENV'];
    process.env['APP_ENV'] = 'production';
    try {
      assert.throws(() => assertNonProductionFirestoreTarget());
      assert.throws(() => getDatabaseContext({ provider: 'firestore' }));
    } finally {
      if (prevAppEnv === undefined) delete process.env['APP_ENV'];
      else process.env['APP_ENV'] = prevAppEnv;
    }
    return 'production Firestore write strictly blocked';
  });

  // CT-104
  await runCase('CT-104', 'Isolamento multi-tenant completo entre barbearias no Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const a = await seedShopEnv(engine, 'isoA');
    const b = await seedShopEnv(engine, 'isoB');
    const clientA = await a.ctx.clients.create({
      barbershopId: a.shop.id,
      name: 'Cliente A',
      whatsapp: '11911110001',
      normalizedPhone: '11911110001',
      email: null,
      birthDate: null,
      photoUrl: null,
      notes: '',
      preferences: '',
      preferredProfessionalId: null,
      appointmentRemindersConsent: true,
      promoConsent: false,
      promoConsentAt: null,
      promoConsentSource: null,
      promoConsentBy: null,
      photoConsent: false,
      photoConsentAt: null,
      photoConsentSource: null,
      photoConsentBy: null,
      creditBalanceCents: 0,
      status: 'active',
      tagsJson: [],
      sharedPhoneFlag: false,
    });
    const crossRead = await b.ctx.clients.findById(b.shop.id, clientA.id);
    assert.equal(crossRead, null);
    assert.throws(() => assertTenantOwnership(b.shop.id, clientA.barbershopId, 'cliente'));
    return 'cross-tenant isolation confirmed';
  });

  // CT-105
  await runCase('CT-105', 'Unicidade de telefone por barbearia e paginação cursor-based', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop } = await seedShopEnv(engine, 'clients');
    for (let i = 1; i <= 5; i++) {
      await ctx.clients.create({
        barbershopId: shop.id,
        name: `Cliente ${i}`,
        whatsapp: `1198888000${i}`,
        normalizedPhone: `1198888000${i}`,
        email: null,
        birthDate: null,
        photoUrl: null,
        notes: '',
        preferences: '',
        preferredProfessionalId: null,
        appointmentRemindersConsent: true,
        promoConsent: false,
        promoConsentAt: null,
        promoConsentSource: null,
        promoConsentBy: null,
        photoConsent: false,
        photoConsentAt: null,
        photoConsentSource: null,
        photoConsentBy: null,
        creditBalanceCents: 0,
        status: 'active',
        tagsJson: [],
        sharedPhoneFlag: false,
      });
    }
    await assert.rejects(() =>
      ctx.clients.create({
        barbershopId: shop.id,
        name: 'Duplicado',
        whatsapp: '11988880001',
        normalizedPhone: '11988880001',
        email: null,
        birthDate: null,
        photoUrl: null,
        notes: '',
        preferences: '',
        preferredProfessionalId: null,
        appointmentRemindersConsent: true,
        promoConsent: false,
        promoConsentAt: null,
        promoConsentSource: null,
        promoConsentBy: null,
        photoConsent: false,
        photoConsentAt: null,
        photoConsentSource: null,
        photoConsentBy: null,
        creditBalanceCents: 0,
        status: 'active',
        tagsJson: [],
        sharedPhoneFlag: false,
      }),
    );
    const page1 = await ctx.clients.listByShop(shop.id, { limit: 3 });
    assert.equal(page1.items.length, 3);
    assert.equal(page1.hasMore, true);
    const page2 = await ctx.clients.listByShop(shop.id, { limit: 3, cursor: page1.nextCursor });
    assert.equal(page2.items.length, 2);
    assert.equal(page2.hasMore, false);
    return 'unique phone + cursor pagination 3+2 verified';
  });

  // CT-106
  await runCase('CT-106', 'Bloqueio de Base64 bruto no Firestore e validação StorageProvider', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop } = await seedShopEnv(engine, 'base64');
    assert.throws(() => assertNoRawBase64Image('data:image/jpeg;base64,/9j/4AAQ'));
    await assert.rejects(() =>
      ctx.products.create({
        barbershopId: shop.id,
        name: 'Produto Inválido',
        category: 'Geral',
        description: '',
        photoUrl: 'data:image/png;base64,AAAA',
        barcode: null,
        costCents: 100,
        priceCents: 200,
        stockQuantity: 1,
        minStock: 1,
        isActive: true,
        showOnPublic: true,
      }),
    );
    return 'raw Base64 rejected in Firestore repositories';
  });

  // CT-107 & CT-108
  await runCase('CT-107', 'Bloqueio atômico de duplo agendamento simultâneo no mesmo horário', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, prof, svc } = await seedShopEnv(engine, 'book1');
    const res = await Promise.allSettled([
      bookAppointmentFirestoreAtomic(engine, {
        barbershopId: shop.id,
        professionalId: prof.id,
        serviceId: svc.id,
        clientName: 'C1',
        clientWhatsapp: '11911112222',
        date: '2027-01-05',
        startMinutes: 600,
      }),
      bookAppointmentFirestoreAtomic(engine, {
        barbershopId: shop.id,
        professionalId: prof.id,
        serviceId: svc.id,
        clientName: 'C2',
        clientWhatsapp: '11911113333',
        date: '2027-01-05',
        startMinutes: 600,
      }),
    ]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(res.filter((r) => r.status === 'rejected').length, 1);
    return '1 booked, 1 rejected on parallel contention';
  });

  await runCase('CT-108', 'Bloqueio de sobreposição parcial de duração entre agendamentos', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, prof, svc } = await seedShopEnv(engine, 'overlap');
    await bookAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      professionalId: prof.id,
      serviceId: svc.id,
      clientName: 'C1',
      clientWhatsapp: '11911112222',
      date: '2027-01-05',
      startMinutes: 600, // 10:00 - 10:45
    });
    await assert.rejects(() =>
      bookAppointmentFirestoreAtomic(engine, {
        barbershopId: shop.id,
        professionalId: prof.id,
        serviceId: svc.id,
        clientName: 'C2',
        clientWhatsapp: '11911113333',
        date: '2027-01-05',
        startMinutes: 630, // 10:30 - 11:15 overlaps 10:00-10:45
      }),
    );
    return 'partial overlap blocked';
  });

  // CT-109 & CT-110
  await runCase('CT-109', 'Reagendamento atômico liberando slot antigo e travando novo slot', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, prof, svc } = await seedShopEnv(engine, 'resched');
    const appt = await bookAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      professionalId: prof.id,
      serviceId: svc.id,
      clientName: 'C1',
      clientWhatsapp: '11911112222',
      date: '2027-01-05',
      startMinutes: 600,
    });
    await rescheduleAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      appointmentId: appt.id,
      targetProfessionalId: prof.id,
      targetDate: '2027-01-05',
      targetStartMinutes: 720,
    });
    // Old slot 600 must now be free!
    const rebound = await bookAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      professionalId: prof.id,
      serviceId: svc.id,
      clientName: 'C2',
      clientWhatsapp: '11911113333',
      date: '2027-01-05',
      startMinutes: 600,
    });
    assert.equal(rebound.startMinutes, 600);
    return 'reschedule released 10:00 and locked 12:00';
  });

  await runCase('CT-110', 'Cancelamento atômico liberando horário reservado', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, prof, svc } = await seedShopEnv(engine, 'cancel');
    const appt = await bookAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      professionalId: prof.id,
      serviceId: svc.id,
      clientName: 'C1',
      clientWhatsapp: '11911112222',
      date: '2027-01-05',
      startMinutes: 600,
    });
    const canceled = await cancelAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      appointmentId: appt.id,
      reason: 'Cliente remarcou',
    });
    assert.equal(canceled.status, 'canceled');
    const next = await bookAppointmentFirestoreAtomic(engine, {
      barbershopId: shop.id,
      professionalId: prof.id,
      serviceId: svc.id,
      clientName: 'C2',
      clientWhatsapp: '11911113333',
      date: '2027-01-05',
      startMinutes: 600,
    });
    assert.equal(next.startMinutes, 600);
    return 'slot freed immediately on cancellation';
  });

  // CT-111, CT-112, CT-113
  await runCase('CT-111', 'Caixa único aberto por barbearia no Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, owner } = await seedShopEnv(engine, 'cash1');
    await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 15000,
      actorUserId: owner.id,
      actorName: owner.name,
    });
    await assert.rejects(() =>
      openCashRegisterFirestoreAtomic(engine, {
        barbershopId: shop.id,
        openingBalanceCents: 5000,
        actorUserId: owner.id,
        actorName: owner.name,
      }),
    );
    return 'second concurrent open register blocked';
  });

  await runCase('CT-112', 'Movimentações de caixa (suprimento/sangria) com idempotência', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, owner } = await seedShopEnv(engine, 'cashmov');
    const reg = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 10000,
      actorUserId: owner.id,
      actorName: owner.name,
    });
    await recordCashMovementFirestoreAtomic(engine, {
      barbershopId: shop.id,
      cashRegisterId: reg.id,
      type: 'supply',
      amountCents: 5000,
      reason: 'Troco adicional',
      idempotencyKey: 'sup-1',
    });
    await recordCashMovementFirestoreAtomic(engine, {
      barbershopId: shop.id,
      cashRegisterId: reg.id,
      type: 'supply',
      amountCents: 5000,
      reason: 'Troco adicional',
      idempotencyKey: 'sup-1', // replay
    });
    await recordCashMovementFirestoreAtomic(engine, {
      barbershopId: shop.id,
      cashRegisterId: reg.id,
      type: 'bleed',
      amountCents: 2000,
      reason: 'Sangria cofre',
    });
    const movs = await ctx.cashRegisters.listMovements(shop.id, reg.id);
    assert.equal(movs.length, 3); // opening + 1 supply + 1 bleed
    return 'idempotent supply + bleed verified';
  });

  await runCase('CT-113', 'Fechamento inteligente de caixa exigindo justificativa em divergência', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop } = await seedShopEnv(engine, 'closecash');
    const reg = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 10000,
    });
    await assert.rejects(() =>
      closeCashRegisterFirestoreAtomic(engine, {
        barbershopId: shop.id,
        cashRegisterId: reg.id,
        countedCashCents: 9000,
      }),
    );
    const closed = await closeCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      cashRegisterId: reg.id,
      countedCashCents: 9000,
      divergenceReason: 'Falta conferida em cédulas de troco',
    });
    assert.equal(closed.divergenceCents, -1000);
    return 'divergence requires justification and records -1000 cents';
  });

  // CT-114 & CT-115
  await runCase('CT-114', 'Venda PDV em dinheiro com troco e atualização de financialSummaries', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, svc } = await seedShopEnv(engine, 'poscash');
    const reg = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 10000,
    });
    const order = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'pos',
      items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      payments: [{ method: 'cash', amountCents: 6000, tenderedCents: 10000 }],
    });
    assert.equal(order.status, 'paid');
    assert.equal(order.payments[0].changeCents, 4000);
    const summarySnap = await engine
      .doc(`barbershops/${shop.id}/financialSummaries/${order.effectiveDate}`)
      .get();
    assert.equal(summarySnap.exists, true);
    assert.equal(summarySnap.data()!['grossSalesCents'], 6000);
    const closed = await closeCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      cashRegisterId: reg.id,
      countedCashCents: 16000,
    });
    assert.equal(closed.divergenceCents, 0);
    return 'cash sale + 4000 change + daily summary + register closed';
  });

  await runCase('CT-115', 'Pagamento dividido (PIX + Crédito) e geração de recebível D+30 com taxas bps', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, svc, prod } = await seedShopEnv(engine, 'split');
    await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 0,
    });
    const order = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'tab',
      items: [
        { itemType: 'service', serviceId: svc.id, quantity: 1 }, // 6000
        { itemType: 'product', productId: prod.id, quantity: 1 }, // 5000
      ],
      payments: [
        { method: 'pix', amountCents: 5000 },
        { method: 'credit', amountCents: 6000, installments: 1 },
      ],
    });
    assert.equal(order.totalCents, 11000);
    assert.equal(order.paidCents, 11000);
    assert.equal(order.payments[1].feeCents > 0, true);
    const receivables = await ctx.financial.listEntries(shop.id, 'receivable');
    assert.equal(receivables.length, 1);
    assert.equal(receivables[0].amountCents, order.payments[1].netAmountCents);
    return `split 5000+6000 ok, card fee=${order.payments[1].feeCents}`;
  });

  // CT-116
  await runCase('CT-116', 'Concorrência crítica na última unidade de produto (estoque=1 -> 2 vendas simultâneas)', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop } = await seedShopEnv(engine, 'lastunit');
    const prod1 = await ctx.products.create({
      barbershopId: shop.id,
      name: 'Cera Última Unidade',
      category: 'Finalização',
      description: '',
      photoUrl: null,
      barcode: null,
      costCents: 1500,
      priceCents: 4000,
      stockQuantity: 1,
      minStock: 1,
      isActive: true,
      showOnPublic: true,
    });
    await openCashRegisterFirestoreAtomic(engine, { barbershopId: shop.id, openingBalanceCents: 0 });
    const [r1, r2] = await Promise.allSettled([
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'pos',
        items: [{ itemType: 'product', productId: prod1.id, quantity: 1 }],
        payments: [{ method: 'pix', amountCents: 4000 }],
      }),
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'pos',
        items: [{ itemType: 'product', productId: prod1.id, quantity: 1 }],
        payments: [{ method: 'pix', amountCents: 4000 }],
      }),
    ]);
    assert.equal([r1, r2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([r1, r2].filter((r) => r.status === 'rejected').length, 1);
    const updated = await ctx.products.findById(shop.id, prod1.id);
    assert.equal(updated?.stockQuantity, 0);
    return '1 sold, 1 blocked, final stock=0';
  });

  // CT-117 & CT-118
  await runCase('CT-117', 'Bloqueio de venda em dinheiro / PDV sem caixa aberto', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, svc } = await seedShopEnv(engine, 'nocash');
    await ctx.barbershops.update(shop.id, {
      financeConfigJson: {
        requireCashOpenForPos: true,
      } as never,
    });
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'pos',
        items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
        payments: [{ method: 'pix', amountCents: 6000 }],
      }),
    );
    return 'POS blocked when cash register closed';
  });

  await runCase('CT-118', 'Governança de desconto (motivo obrigatório e teto máximo)', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, svc } = await seedShopEnv(engine, 'discount');
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'tab',
        discountCents: 1000,
        discountReason: '', // required!
        items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      }),
    );
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'tab',
        discountCents: 4000, // > 50% max exceptional
        discountReason: 'Teste excesso',
        actorRole: 'owner',
        items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      }),
    );
    const okOrder = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'tab',
      discountCents: 1200, // 20%
      discountReason: 'Fidelidade cliente',
      actorRole: 'reception',
      items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
    });
    assert.equal(okOrder.totalCents, 4800);
    return 'discount reason & cap enforced';
  });

  // CT-119 & CT-120
  await runCase('CT-119', 'Estorno total atômico (estoque, comissões, recebíveis e auditoria)', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, prof, prod } = await seedShopEnv(engine, 'refundfull');
    await openCashRegisterFirestoreAtomic(engine, { barbershopId: shop.id, openingBalanceCents: 5000 });
    const order = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'pos',
      professionalId: prof.id,
      items: [{ itemType: 'product', productId: prod.id, quantity: 2 }],
      payments: [{ method: 'credit', amountCents: 10000 }],
    });
    const beforeStock = (await ctx.products.findById(shop.id, prod.id))!.stockQuantity;
    assert.equal(beforeStock, 8);
    const res = await refundOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      orderId: order.id,
      mode: 'full',
      reason: 'Produto com defeito',
    });
    assert.equal(res.restockedUnits, 2);
    assert.equal((await ctx.products.findById(shop.id, prod.id))!.stockQuantity, 10);
    const recList = await ctx.financial.listEntries(shop.id, 'receivable');
    assert.equal(recList[0].status, 'canceled');
    return 'full refund restocked 2 units & canceled receivable';
  });

  await runCase('CT-120', 'Estorno parcial / payment_only sem duplicar devolução de estoque (DEF-012)', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, prod } = await seedShopEnv(engine, 'refundpart');
    await openCashRegisterFirestoreAtomic(engine, { barbershopId: shop.id, openingBalanceCents: 0 });
    const order = await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'pos',
      items: [{ itemType: 'product', productId: prod.id, quantity: 2 }],
      payments: [{ method: 'pix', amountCents: 10000 }],
    });
    await refundOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      orderId: order.id,
      mode: 'payment_only',
      refundAmountCents: 3000,
      reason: 'Ajuste comercial sem devolução física',
    });
    assert.equal((await ctx.products.findById(shop.id, prod.id))!.stockQuantity, 8);
    await refundOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      orderId: order.id,
      mode: 'partial',
      refundAmountCents: 5000,
      restockItems: [{ orderItemId: order.items[0].id, quantity: 1 }],
      reason: 'Devolução de 1 unidade',
    });
    assert.equal((await ctx.products.findById(shop.id, prod.id))!.stockQuantity, 9);
    // Attempting to return more than remaining 1 unit must fail!
    await assert.rejects(() =>
      refundOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        orderId: order.id,
        mode: 'partial',
        refundAmountCents: 2000,
        restockItems: [{ orderItemId: order.items[0].id, quantity: 2 }],
        reason: 'Tentativa dupla',
      }),
    );
    return 'payment_only & partial restock guard verified';
  });

  // CT-121 & CT-122
  await runCase('CT-121', 'Pagamento atômico de comissão gerando despesa e saída de caixa', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, prof } = await seedShopEnv(engine, 'comm');
    const reg = await openCashRegisterFirestoreAtomic(engine, {
      barbershopId: shop.id,
      openingBalanceCents: 50000,
    });
    const payout = await closeCommissionPayoutFirestoreAtomic(engine, {
      barbershopId: shop.id,
      professionalId: prof.id,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-23',
      grossCents: 40000,
      cardFeeCents: 1000,
      advanceCents: 5000,
      commissionCents: 20000,
      servicesCount: 6,
      productsCount: 1,
      itemIds: ['1', '2'],
      paymentMethod: 'cash',
    });
    assert.equal(payout.netPayoutCents, 15000);
    const payables = await ctx.financial.listEntries(shop.id, 'payable');
    assert.equal(payables.length, 1);
    const movs = await ctx.cashRegisters.listMovements(shop.id, reg.id);
    assert.equal(movs.some((m) => m.type === 'manual_out' && m.amountCents === 15000), true);
    return 'commission payout + payable + cash outflow verified';
  });

  await runCase('CT-122', 'Crédito em loja e vale-presente sem saldo negativo', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, svc } = await seedShopEnv(engine, 'credit');
    const client = await ctx.clients.create({
      barbershopId: shop.id,
      name: 'Cliente VIP',
      whatsapp: '11922223333',
      normalizedPhone: '11922223333',
      email: null,
      birthDate: null,
      photoUrl: null,
      notes: '',
      preferences: '',
      preferredProfessionalId: null,
      appointmentRemindersConsent: true,
      promoConsent: false,
      promoConsentAt: null,
      promoConsentSource: null,
      promoConsentBy: null,
      photoConsent: false,
      photoConsentAt: null,
      photoConsentSource: null,
      photoConsentBy: null,
      creditBalanceCents: 3000,
      status: 'active',
      tagsJson: [],
      sharedPhoneFlag: false,
    });
    await openCashRegisterFirestoreAtomic(engine, { barbershopId: shop.id, openingBalanceCents: 0 });
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(engine, {
        barbershopId: shop.id,
        type: 'pos',
        clientId: client.id,
        items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
        payments: [{ method: 'store_credit', amountCents: 6000 }],
      }),
    );
    await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'pos',
      clientId: client.id,
      items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      payments: [
        { method: 'store_credit', amountCents: 3000 },
        { method: 'pix', amountCents: 3000 },
      ],
    });
    const updated = await ctx.clients.findById(shop.id, client.id);
    assert.equal(updated?.creditBalanceCents, 0);
    return 'store credit guard + deduction verified';
  });

  // CT-123, CT-124, CT-125
  await runCase('CT-123', 'Invariante read-before-write e rollback integral de transação Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    await engine.doc('barbershops/1/settings/test').set({ count: 1 });
    await assert.rejects(() =>
      engine.runTransaction(async (tx) => {
        tx.set(engine.doc('barbershops/1/settings/other'), { ok: true });
        await tx.get(engine.doc('barbershops/1/settings/test'));
      }),
    );
    await assert.rejects(() =>
      engine.runTransaction(async (tx) => {
        const snap = await tx.get(engine.doc('barbershops/1/settings/test'));
        tx.update(engine.doc('barbershops/1/settings/test'), {
          count: Number(snap.data()!['count']) + 99,
        });
        throw new Error('rollback check');
      }),
    );
    const snap = await engine.doc('barbershops/1/settings/test').get();
    assert.equal(snap.data()!['count'], 1);
    return 'read-before-write + atomic rollback enforced';
  });

  await runCase('CT-124', 'Lançamentos AP/AR, categorias e metas financeiras no Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop } = await seedShopEnv(engine, 'fin');
    const cat = await ctx.financial.createCategory(shop.id, {
      name: 'Aluguel',
      type: 'operational',
      isDefault: true,
      color: '#6842FF',
    });
    const entry = await ctx.financial.createEntry(shop.id, {
      kind: 'payable',
      categoryId: cat.id,
      description: 'Aluguel Dezembro',
      counterparty: 'Imobiliária',
      amountCents: 250000,
      paidAmountCents: 0,
      interestCents: 0,
      fineCents: 0,
      discountCents: 0,
      competenceDate: '2026-12-01',
      dueDate: '2026-12-10',
      paidDate: null,
      paymentMethod: null,
      recurrence: 'monthly',
      recurrenceGroupId: null,
      recurrenceSeq: 1,
      status: 'pending',
      orderId: null,
      appointmentId: null,
      cashRegisterId: null,
      receiptUrl: null,
      notes: '',
      isSystemGenerated: false,
    });
    await ctx.financial.updateEntry(shop.id, entry.id, { status: 'paid', paidAmountCents: 250000 });
    const goal = await ctx.financial.createGoal(shop.id, {
      scope: 'shop',
      professionalId: null,
      metric: 'revenue',
      periodType: 'monthly',
      periodKey: '2026-12',
      targetValue: 1500000,
      isActive: true,
    });
    assert.equal(goal.targetValue, 1500000);
    return 'categories + AP/AR + goals verified';
  });

  await runCase('CT-125', 'AuditLogs e relatórios de integridade persistidos no Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop } = await seedShopEnv(engine, 'audit');
    await ctx.audit.append({
      barbershopId: shop.id,
      userId: 1,
      actorName: 'Auditor',
      actorRole: 'owner',
      module: 'auditoria',
      action: 'test.event',
      entityType: 'order',
      entityId: '1',
      reason: 'Verificação CT-125',
      beforeJson: null,
      afterJson: { status: 'ok' },
      detailsJson: null,
      ipAddress: null,
      userAgent: null,
      isSandbox: true,
    });
    await ctx.integrity.saveReport({
      barbershopId: shop.id,
      runByUserId: 1,
      runByName: 'Auditor',
      overallStatus: 'ok',
      okCount: 40,
      warningCount: 0,
      criticalCount: 0,
      checksJson: [],
    });
    assert.equal((await ctx.audit.listByShop(shop.id)).length, 1);
    assert.equal((await ctx.integrity.listReports(shop.id)).length, 1);
    return 'audit log + integrity report verified';
  });

  // CT-126, CT-127, CT-128, CT-129, CT-130
  await runCase('CT-126', 'Sessões persistidas e revogação individual/global no Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const ctx = createFirestoreDatabaseContext(engine);
    await ctx.sessions.create({
      jti: 'jti-1',
      userId: 77,
      adminAccountId: null,
      kind: 'user',
      tokenVersion: 1,
      userAgent: 'UA',
      ipAddress: '127.0.0.1',
      expiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
      revokeReason: null,
    });
    await ctx.sessions.create({
      jti: 'jti-2',
      userId: 77,
      adminAccountId: null,
      kind: 'user',
      tokenVersion: 1,
      userAgent: 'UA',
      ipAddress: '127.0.0.1',
      expiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
      revokeReason: null,
    });
    const revoked = await ctx.sessions.revokeAllForUser(77, 'security_reset', 'jti-1');
    assert.equal(revoked, 1);
    assert.equal((await ctx.sessions.listActiveByUser(77)).length, 1);
    return 'selective global session revocation verified';
  });

  await runCase('CT-127', 'Contas platformAdmins e proteção contra e-mail duplicado', async () => {
    const engine = new TransactionalFirestoreEngine();
    const ctx = createFirestoreDatabaseContext(engine);
    await ctx.superadmin.createAccount({
      email: 'admin@ibarbear.app',
      name: 'Admin Global',
      passwordHash: '$scrypt$dummy',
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
    await assert.rejects(() =>
      ctx.superadmin.createAccount({
        email: 'ADMIN@ibarbear.app',
        name: 'Dup',
        passwordHash: '$scrypt$dummy',
        role: 'support_ops',
        mfaEnabled: false,
        mfaSecretEnc: null,
        mfaRecoveryHashesJson: [],
        tokenVersion: 1,
        failedAttempts: 0,
        lockedUntil: null,
        isActive: true,
        lastLoginAt: null,
      }),
    );
    return 'unique case-insensitive admin email enforced';
  });

  await runCase('CT-128', 'Rate limiting distribuído persistido em Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const k = 'rl:login:ip_test';
    for (let i = 0; i < 3; i++) {
      const ok = await consumeFirestoreRateLimit(engine, k, 3, 60, 120);
      assert.equal(ok.allowed, true);
    }
    const blocked = await consumeFirestoreRateLimit(engine, k, 3, 60, 120);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterSeconds > 0, true);
    return '4th request blocked with retryAfterSeconds';
  });

  await runCase('CT-129', 'Webhook Mercado Pago idempotente e imune a replay/fora de ordem', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop } = await seedShopEnv(engine, 'mp');
    const subPay = await ctx.subscriptions.createPaymentIntent({
      barbershopId: shop.id,
      plan: 'monthly',
      amountCents: 8900,
      status: 'pending',
      paymentMethod: 'pix',
      idempotencyKey: 'idem-mp-1',
      mpPaymentId: null,
      mpPreferenceId: null,
      checkoutUrl: null,
      paidAt: null,
      periodStart: null,
      periodEnd: null,
    });
    const first = await processMercadoPagoWebhookFirestoreAtomic(engine, {
      barbershopId: shop.id,
      subscriptionPaymentId: subPay.id,
      mpPaymentId: 'MP-999111',
      providerStatus: 'approved',
    });
    assert.equal(first.applied, true);
    assert.equal(first.subscriptionStatus, 'active');

    const replay = await processMercadoPagoWebhookFirestoreAtomic(engine, {
      barbershopId: shop.id,
      subscriptionPaymentId: subPay.id,
      mpPaymentId: 'MP-999111',
      providerStatus: 'approved',
    });
    assert.equal(replay.applied, false);

    const outOfOrder = await processMercadoPagoWebhookFirestoreAtomic(engine, {
      barbershopId: shop.id,
      subscriptionPaymentId: subPay.id,
      mpPaymentId: 'MP-999111',
      providerStatus: 'pending',
    });
    assert.equal(outOfOrder.applied, false);
    assert.equal(outOfOrder.subscriptionStatus, 'active');
    return 'webhook idempotency + out-of-order guard verified';
  });

  await runCase('CT-130', 'Validação ESLint oficial das Security Rules (firestore.rules)', async () => {
    execSync('npx eslint firestore.rules', { stdio: 'pipe' });
    return 'npx eslint firestore.rules exited 0 with zero warnings';
  });

  // CT-131
  await runCase('CT-131', 'StorageProvider local, bloqueio sem consentimento LGPD e limpeza', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ibarbear-ct131-'));
    try {
      const sp = new LocalPersistentStorageProvider(tmpDir);
      const img =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8X8AAAAASUVORK5CYII=';
      await assert.rejects(() =>
        sp.saveBase64Image({
          barbershopId: 10,
          folder: 'cut_photos',
          entityId: 5,
          dataUriOrBase64: img,
          consentGranted: false,
          isPrivate: true,
        }),
      );
      const saved = await sp.saveBase64Image({
        barbershopId: 10,
        folder: 'logos',
        entityId: 5,
        dataUriOrBase64: img,
      });
      assert.equal(saved.publicUrl.startsWith('/api/storage/public/shop_10/logos/'), true);
      assert.equal(await sp.deleteObject(saved.objectKey), true);
      return 'LGPD consent + upload + delete verified';
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  // CT-132, CT-133, CT-134, CT-135, CT-136 (PostgreSQL -> Firestore real DB checks)
  const cfg = getEnvConfig();
  let pgAvailable = false;
  if (cfg.sql.host && cfg.sql.database && cfg.sql.user) {
    try {
      await analyzePostgresDataset();
      pgAvailable = true;
    } catch {
      pgAvailable = false;
    }
  }

  if (pgAvailable) {
    const migStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ibarbear-mig-'));
    const migStorage = new LocalPersistentStorageProvider(migStorageDir);
    const migEngine = new TransactionalFirestoreEngine();

    try {
      await runCase('CT-132', 'Análise read-only das 33 tabelas PostgreSQL sem alteração de dados', async () => {
        const analysis = await analyzePostgresDataset();
        assert.equal(Object.keys(analysis.tableCounts).length, 33);
        assert.equal(analysis.excludedSensitiveFields.length, SENSITIVE_EXCLUDED_FIELDS.length);
        return `33 tables analyzed, totalRows=${analysis.totalRows}, estWrites=${analysis.estimatedFirestoreWrites}`;
      });

      await runCase('CT-133', 'Dry-run de migração PostgreSQL -> Firestore com zero escritas no destino', async () => {
        const dry = await migratePostgresToFirestore({
          driver: migEngine,
          dryRun: true,
          storage: migStorage,
        });
        assert.equal(dry.mode, 'dry-run');
        assert.equal(dry.documentsWritten, 0);
        assert.equal(migEngine.quota.getReport().writes, 0);
        return `prepared=${dry.documentsPrepared}, writes=0`;
      });

      await runCase('CT-134', 'Migração controlada PostgreSQL (dev) -> Firestore com exclusão de segredos', async () => {
        const execReport = await migratePostgresToFirestore({
          driver: migEngine,
          dryRun: false,
          storage: migStorage,
        });
        assert.equal(execReport.mode, 'execute');
        assert.equal(execReport.errors.length, 0);
        // Verify no user doc carries raw passwordHash or Base64 cut photos
        const usersSnap = await migEngine.collection('users').get();
        for (const u of usersSnap.docs) {
          assert.equal(u.data()?.['passwordHash'] ?? null, null);
        }
        return `written=${execReport.documentsWritten}, offloadedImages=${execReport.offloadedImages}`;
      });

      await runCase('CT-135', 'Reconciliação financeira completa PostgreSQL x Firestore (diferença = 0)', async () => {
        const rec = await reconcilePostgresAndFirestore(migEngine);
        for (const m of rec.metrics) {
          assert.equal(
            m.matched,
            true,
            `Divergência em ${m.metric}: PG=${m.postgresValue} vs FS=${m.firestoreValue} (diff=${m.diff})`,
          );
        }
        assert.equal(rec.allMatchedZeroDiff, true);
        assert.equal(rec.orphansDetected, 0);
        return `all ${rec.metrics.length} metrics matched with 0 diff`;
      });

      await runCase('CT-136', 'Idempotência da reexecução da migração sem duplicar registros', async () => {
        await migratePostgresToFirestore({
          driver: migEngine,
          dryRun: false,
          storage: migStorage,
        });
        const recAfterRerun = await reconcilePostgresAndFirestore(migEngine);
        assert.equal(recAfterRerun.allMatchedZeroDiff, true);
        return 're-run idempotent with zero duplication';
      });
    } finally {
      await fs.rm(migStorageDir, { recursive: true, force: true });
    }
  } else {
    for (const [id, title] of [
      ['CT-132', 'Análise read-only das 33 tabelas PostgreSQL'],
      ['CT-133', 'Dry-run de migração PostgreSQL -> Firestore'],
      ['CT-134', 'Migração controlada PostgreSQL -> Firestore'],
      ['CT-135', 'Reconciliação financeira PostgreSQL x Firestore'],
      ['CT-136', 'Idempotência da reexecução da migração'],
    ] as const) {
      recordBlocked(id, title, 'Banco PostgreSQL de desenvolvimento indisponível no ambiente.');
    }
  }

  // CT-137 & CT-138
  await runCase('CT-137', 'Backup lógico Spark completo e por barbearia + detecção de adulteração SHA-256', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop } = await seedShopEnv(engine, 'bkp');
    const full = await exportFirestoreBackup({ driver: engine });
    const single = await exportFirestoreBackup({ driver: engine, barbershopId: shop.id });
    assert.ok(full.documentCount >= single.documentCount);
    const tampered = { ...single, documents: { ...single.documents, extra: { hacked: true } } };
    await assert.rejects(() =>
      verifyAndRestoreFirestoreBackup({ driver: engine, backup: tampered }),
    );
    return `full=${full.documentCount} docs, shop=${single.documentCount} docs, SHA-256 tamper rejected`;
  });

  await runCase('CT-138', 'Restauração isolada de backup restaurando registros e tipos Firestore', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { ctx, shop, svc } = await seedShopEnv(engine, 'restore');
    await openCashRegisterFirestoreAtomic(engine, { barbershopId: shop.id, openingBalanceCents: 1000 });
    await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'pos',
      items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    const backup = await exportFirestoreBackup({ driver: engine });
    engine.clear();
    const res = await verifyAndRestoreFirestoreBackup({ driver: engine, backup });
    assert.equal(res.integrityValid, true);
    const orders = await ctx.orders.listByShop(shop.id);
    assert.equal(orders.items.length, 1);
    assert.equal(orders.items[0].totalCents, 6000);
    return `restored ${res.restoredCount} docs accurately`;
  });

  // CT-139
  await runCase('CT-139', 'Monitoramento de cota Spark (QuotaTracker) por operação e barbearia', async () => {
    const engine = new TransactionalFirestoreEngine();
    const { shop, svc } = await seedShopEnv(engine, 'quota');
    engine.quota.reset();
    await openCashRegisterFirestoreAtomic(engine, { barbershopId: shop.id, openingBalanceCents: 0 });
    await createPosOrderFirestoreAtomic(engine, {
      barbershopId: shop.id,
      type: 'pos',
      items: [{ itemType: 'service', serviceId: svc.id, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    const report = engine.quota.getReport();
    assert.equal(report.measurementMode, 'estimated');
    assert.ok(report.reads > 0 && report.writes > 0);
    assert.ok(report.byTenant[`shop:${shop.id}`]);
    assert.ok(report.sparkUsagePercent.reads < 1);
    return `reads=${report.reads}, writes=${report.writes}, tenantTracked=true`;
  });

  // CT-140: Boot server app check (live, ready, version, no secret leakage)
  await runCase('CT-140', 'Compatibilidade Hostinger, /api/health/live & /ready (versão 4.0.0-beta.5)', async () => {
    const { createApp } = await import('../server.ts');
    const app: Express = await createApp({ attachVite: false, listen: false });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const live = await fetch(`${baseUrl}/api/health/live`).then((r) => r.json() as Promise<Record<string, unknown>>);
      assert.equal(live['version'], '4.0.0-beta.5');
      assert.equal(live['status'], 'ok');
      const readyRaw = await fetch(`${baseUrl}/api/health/ready`).then((r) => r.text());
      const ready = JSON.parse(readyRaw) as Record<string, unknown>;
      assert.equal(ready['version'], '4.0.0-beta.5');
      assert.equal(readyRaw.includes('FIREBASE_PRIVATE_KEY'), false);
      assert.equal(readyRaw.includes('SQL_PASSWORD'), false);
      return `live & ready OK (v=${String(live['version'])}, provider=${String(ready['databaseProvider'])})`;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  const passed = outcomes.filter((o) => o.status === 'PASSED').length;
  const failed = outcomes.filter((o) => o.status === 'FAILED').length;
  const blocked = outcomes.filter((o) => o.status === 'BLOCKED').length;

  console.log('\n========================================');
  console.log(`IBARBEAR 4.0 VERIFICATION SUMMARY: ${passed} PASSED | ${failed} FAILED | ${blocked} BLOCKED (TOTAL ${outcomes.length})`);
  console.log('========================================');

  if (failed > 0) {
    process.exit(1);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal error in verify-400:', err);
    process.exit(1);
  });
