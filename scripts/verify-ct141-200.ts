import 'dotenv/config';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadEnvironmentConfig } from '../src/config/env.ts';
import {
  exportFirestoreBackup,
  verifyAndRestoreFirestoreBackup,
} from '../src/database/migrations/backupRestore.ts';
import {
  ALL_CANONICAL_COLLECTION_SPECS,
  BARBERSHOP_SUBCOLLECTION_SPECS,
  ROOT_FIRESTORE_COLLECTIONS,
} from '../src/database/providers/firestore/collections.ts';
import {
  AdminFirestoreDriver,
  QuotaTracker,
  TenantScopedCache,
  TransactionalFirestoreEngine,
  type FirestoreDriver,
} from '../src/database/providers/firestore/client.ts';
import {
  detectFirebasePlanModel,
  getNamedFirestoreInstance,
  getRecommendedFirebaseRegions,
  resolveNamedFirestoreTarget,
} from '../src/database/providers/firestore/connection.ts';
import {
  consumeFirestoreRateLimit,
  createFirestoreDatabaseContext,
} from '../src/database/providers/firestore/repositories.ts';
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
  assertIntegerCents,
  assertNonProductionFirestoreTarget,
  assertNoRawBase64Image,
  assertTenantOwnership,
} from '../src/database/validators/databaseValidators.ts';
import { DEFAULT_WEEKLY_SCHEDULE } from '../src/db/schema.ts';
import { hashPassword, verifyPassword } from '../src/middleware/auth.ts';
import {
  buildOtpAuthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateTotpSecret,
  verifyTotpCode,
} from '../src/utils/totp.ts';

type CaseOutcomeStatus =
  | 'PASSED_EMULATOR'
  | 'EXECUTED_LOCAL_ACID'
  | 'FAILED'
  | 'BLOCKED';

interface TestResult {
  id: string;
  domain: string;
  title: string;
  status: CaseOutcomeStatus;
  detail: string;
}

const emulatorHost = process.env['FIRESTORE_EMULATOR_HOST']?.trim() || '';
const authEmulatorHost = process.env['FIREBASE_AUTH_EMULATOR_HOST']?.trim() || '';
const requireEmulator = process.env['REQUIRE_EMULATOR'] === 'true';
const useEmulator = Boolean(emulatorHost);
const results: TestResult[] = [];

function makeDriver(): FirestoreDriver {
  if (useEmulator) {
    const projectId = process.env['FIREBASE_PROJECT_ID']?.trim() || 'demo-ibarbear';
    const dbId = process.env['FIRESTORE_DATABASE_ID']?.trim() || '(default)';
    const { db } = getNamedFirestoreInstance({
      requireOfficialMatch: false,
      allowDefaultDatabase: dbId === '(default)',
      forbidEmulator: false,
      overrideProjectId: projectId,
      overrideDatabaseId: dbId,
      appName: 'ibarbear-ct141-200-emulator',
    });
    return new AdminFirestoreDriver(db, true);
  }
  return new TransactionalFirestoreEngine();
}

async function seedTenant(
  driver: FirestoreDriver,
  suffix: string,
): Promise<{
  ownerId: number;
  shopId: number;
  profId: number;
  svcId: number;
  prodId: number;
  clientId: number;
}> {
  const ctx = createFirestoreDatabaseContext(driver);
  const owner = await ctx.users.create({
    uid: `uid_${suffix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    email: `owner_${suffix}_${Math.random().toString(36).slice(2, 6)}@ibarbear.test`,
    name: `Owner ${suffix}`,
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
    name: `Barbearia ${suffix}`,
    slug: `ct-${suffix}-${owner.id}-${Math.random().toString(36).slice(2, 5)}`.toLowerCase(),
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
    isSandbox: false,
    sandboxParentShopId: null,
    sandboxLastResetAt: null,
    isPublished: true,
    plan: 'trial',
    subscriptionStatus: 'trialing',
    subscriptionExpiresAt: new Date(Date.now() + 30 * 86_400_000),
    mpPreapprovalId: null,
  });
  const prof = await ctx.professionals.create({
    barbershopId: shop.id,
    name: `Barbeiro ${suffix}`,
    displayName: `Barbeiro ${suffix}`,
    specialty: 'Corte e barba',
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
    durationMinutes: 40,
    defaultCommissionRate: 50,
    isActive: true,
  });
  const prod = await ctx.products.create({
    barbershopId: shop.id,
    name: 'Pomada Modeladora',
    category: 'Finalização',
    description: '',
    photoUrl: null,
    barcode: null,
    costCents: 1500,
    priceCents: 4000,
    stockQuantity: 10,
    minStock: 2,
    isActive: true,
    showOnPublic: true,
  });
  const client = await ctx.clients.create({
    barbershopId: shop.id,
    name: `Cliente ${suffix}`,
    whatsapp: '11999990000',
    normalizedPhone: '11999990000',
    email: null,
    birthDate: null,
    photoUrl: null,
    notes: '',
    preferences: '',
    preferredProfessionalId: prof.id,
    appointmentRemindersConsent: true,
    promoConsent: true,
    promoConsentAt: null,
    promoConsentSource: null,
    promoConsentBy: null,
    photoConsent: true,
    photoConsentAt: null,
    photoConsentSource: null,
    photoConsentBy: null,
    creditBalanceCents: 0,
    status: 'active',
    tagsJson: [],
    sharedPhoneFlag: false,
  });
  return {
    ownerId: owner.id,
    shopId: shop.id,
    profId: prof.id,
    svcId: svc.id,
    prodId: prod.id,
    clientId: client.id,
  };
}

async function runCase(
  id: string,
  domain: string,
  title: string,
  fn: () => Promise<string>,
  opts?: { requiresEmulatorOrReal?: boolean },
): Promise<void> {
  if (opts?.requiresEmulatorOrReal && !useEmulator) {
    results.push({
      id,
      domain,
      title,
      status: 'BLOCKED',
      detail: 'Requer Firebase Emulator Suite (Java JDK) ou Firestore real autorizado.',
    });
    console.log(`[BLOCKED] ${id} (${domain}) - ${title}`);
    return;
  }
  try {
    const detail = await fn();
    const status: CaseOutcomeStatus = useEmulator ? 'PASSED_EMULATOR' : 'EXECUTED_LOCAL_ACID';
    results.push({ id, domain, title, status, detail });
    console.log(`[${status}] ${id} (${domain}) - ${title} :: ${detail}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ id, domain, title, status: 'FAILED', detail: msg });
    console.error(`[FAILED] ${id} (${domain}) - ${title} :: ${msg}`);
  }
}

async function main() {
  const driver = makeDriver();
  const ctx = createFirestoreDatabaseContext(driver);
  const tA = await seedTenant(driver, 'A');
  const tB = await seedTenant(driver, 'B');

  // -------------------------------------------------------------------------
  // CT-141 .. CT-146: AUTENTICAÇÃO, SESSÕES, MFA & RBAC
  // -------------------------------------------------------------------------
  await runCase('CT-141', 'Auth', 'Hash scrypt e verificação de senha válida/inválida', async () => {
    const h = await hashPassword('SenhaForte#2026');
    assert.equal(await verifyPassword('SenhaForte#2026', h), true);
    assert.equal(await verifyPassword('Errada#2026', h), false);
    return 'scrypt hash OK';
  });

  await runCase('CT-142', 'Auth', 'Criação, leitura e revogação de sessão persistida', async () => {
    const jti = `jti_ct142_${Date.now()}`;
    await ctx.sessions.create({
      jti,
      userId: tA.ownerId,
      adminAccountId: null,
      kind: 'user',
      tokenVersion: 1,
      expiresAt: new Date(Date.now() + 3600_000),
      ipAddress: '127.0.0.1',
      userAgent: 'ct142-test',
      revokedAt: null,
      revokeReason: null,
    });
    assert.ok(await ctx.sessions.findByJti(jti));
    await ctx.sessions.revokeByJti(jti, 'logout');
    const revoked = await ctx.sessions.findByJti(jti);
    assert.ok(revoked?.revokedAt);
    return 'sessão revogada com motivo';
  });

  await runCase('CT-143', 'Auth', 'MFA TOTP geração, cifragem AES-256-GCM e URI', async () => {
    const key = 'ct143-mfa-encryption-key-minimum-32-chars!!';
    const secret = generateTotpSecret();
    const enc = encryptMfaSecret(secret, key);
    assert.notEqual(enc, secret);
    assert.equal(decryptMfaSecret(enc, key), secret);
    assert.ok(buildOtpAuthUri('IBarbear', 'admin@ibarbear.test', secret).startsWith('otpauth://'));
    assert.equal(verifyTotpCode(secret, '000000'), false);
    return 'TOTP cifrado OK';
  });

  await runCase('CT-144', 'Auth', 'E-mail único em users bloqueia duplicidade', async () => {
    const email = `uniq_${Date.now()}@ibarbear.test`;
    await ctx.users.create({
      uid: `u1_${Date.now()}`,
      email,
      name: 'User 1',
      passwordHash: null,
      emailVerified: true,
      role: 'owner',
      avatarUrl: null,
      tokenVersion: 1,
      failedLoginAttempts: 0,
      lockedUntil: null,
      passwordChangedAt: null,
    });
    await assert.rejects(() =>
      ctx.users.create({
        uid: `u2_${Date.now()}`,
        email,
        name: 'User 2',
        passwordHash: null,
        emailVerified: true,
        role: 'owner',
        avatarUrl: null,
        tokenVersion: 1,
        failedLoginAttempts: 0,
        lockedUntil: null,
        passwordChangedAt: null,
      }),
    );
    return 'duplicidade de e-mail rejeitada';
  });

  await runCase('CT-145', 'Auth', 'RBAC membros da equipe com roles válidas', async () => {
    const member = await ctx.team.create({
      barbershopId: tA.shopId,
      userId: null,
      professionalId: tA.profId,
      name: 'Recepção A',
      email: `rec_${Date.now()}@ibarbear.test`,
      role: 'reception',
      permissionsJson: { viewFullFinance: false, createSales: true },
      isActive: true,
    });
    assert.equal(member.role, 'reception');
    return `teamMember #${member.id} criado`;
  });

  await runCase('CT-146', 'Auth', 'Rate limit distribuído no Firestore bloqueia excesso', async () => {
    const bucket = `rl_ct146_${Date.now()}`;
    const r1 = await consumeFirestoreRateLimit(driver, bucket, 2, 60, 120);
    const r2 = await consumeFirestoreRateLimit(driver, bucket, 2, 60, 120);
    const r3 = await consumeFirestoreRateLimit(driver, bucket, 2, 60, 120);
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
    return '3ª tentativa bloqueada';
  });

  // -------------------------------------------------------------------------
  // CT-147 .. CT-154: MULTI-TENANT & ISOLAMENTO DE DADOS
  // -------------------------------------------------------------------------
  await runCase('CT-147', 'Multi-Tenant', 'Cliente de A invisível em listagem de B', async () => {
    const listB = await ctx.clients.listByShop(tB.shopId);
    assert.equal(listB.items.some((c) => c.id === tA.clientId), false);
    return 'isolamento clients OK';
  });

  await runCase('CT-148', 'Multi-Tenant', 'Produto de A não pode ser lido por B', async () => {
    assert.equal(await ctx.products.findById(tB.shopId, tA.prodId), null);
    return 'findById cross-tenant = null';
  });

  await runCase('CT-149', 'Multi-Tenant', 'assertTenantOwnership bloqueia spoofing de barbershopId', async () => {
    assert.throws(() => assertTenantOwnership(tB.shopId, tA.shopId, 'pedido'));
    return 'spoofing rejeitado';
  });

  await runCase('CT-150', 'Multi-Tenant', 'Agendamento de B rejeita profissional pertencente a A', async () => {
    await assert.rejects(() =>
      bookAppointmentFirestoreAtomic(driver, {
        barbershopId: tB.shopId,
        professionalId: tA.profId,
        serviceId: tB.svcId,
        clientName: 'Cross',
        clientWhatsapp: '11988887777',
        date: '2027-03-10',
        startMinutes: 600,
      }),
    );
    return 'cross-tenant booking bloqueado';
  });

  await runCase('CT-151', 'Multi-Tenant', 'Venda PDV de B rejeita serviço de A', async () => {
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(driver, {
        barbershopId: tB.shopId,
        type: 'pos',
        items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      }),
    );
    return 'cross-tenant POS bloqueado';
  });

  await runCase('CT-152', 'Multi-Tenant', 'Slug de barbearia único globalmente', async () => {
    const existing = await ctx.barbershops.findById(tA.shopId);
    assert.ok(existing);
    await assert.rejects(() =>
      ctx.barbershops.create({
        ownerId: tB.ownerId,
        name: 'Clone',
        slug: existing.slug,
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
        onboardingStep: 1,
        onboardingCompleted: false,
        isDemo: false,
        isSandbox: false,
        sandboxParentShopId: null,
        sandboxLastResetAt: null,
        isPublished: false,
        plan: 'trial',
        subscriptionStatus: 'trialing',
        subscriptionExpiresAt: new Date(Date.now() + 86_400_000),
        mpPreapprovalId: null,
      }),
    );
    return 'slug duplicado rejeitado';
  });

  await runCase('CT-153', 'Multi-Tenant', 'Cache isolado por tenant impede vazamento entre lojas', async () => {
    const cache = new TenantScopedCache<string>();
    cache.set(tA.shopId, 'clients', 'top', 'Dados Loja A', 60_000);
    assert.equal(cache.get(tA.shopId, 'clients', 'top'), 'Dados Loja A');
    assert.equal(cache.get(tB.shopId, 'clients', 'top'), null);
    return 'cache multi-tenant OK';
  });

  await runCase('CT-154', 'Multi-Tenant', 'Isolamento lógico de barbearia Sandbox', async () => {
    const sb = await ctx.barbershops.create({
      ownerId: tA.ownerId,
      name: 'Sandbox A',
      slug: `sb-ct154-${Date.now()}`,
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
      sandboxParentShopId: tA.shopId,
      sandboxLastResetAt: null,
      isPublished: false,
      plan: 'trial',
      subscriptionStatus: 'trialing',
      subscriptionExpiresAt: new Date(Date.now() + 86_400_000),
      mpPreapprovalId: null,
    });
    assert.equal(sb.isSandbox, true);
    assert.notEqual(sb.id, tA.shopId);
    return `sandbox #${sb.id} isolado`;
  });

  // -------------------------------------------------------------------------
  // CT-155 .. CT-160: SEGURANÇA, REGRAS, HIGIENE & CONFORMIDADE
  // -------------------------------------------------------------------------
  await runCase('CT-155', 'Segurança', 'firestore.rules contém default-deny para todas as coleções canônicas', async () => {
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.ok(rules.includes('allow read, write: if false;'));
    for (const spec of ROOT_FIRESTORE_COLLECTIONS) {
      assert.ok(rules.includes(`match /${spec.canonicalName}/`), `faltando raiz ${spec.canonicalName}`);
    }
    for (const spec of BARBERSHOP_SUBCOLLECTION_SPECS) {
      assert.ok(rules.includes(`match /${spec.canonicalName}/`), `faltando subcoleção ${spec.canonicalName}`);
    }
    return `${ALL_CANONICAL_COLLECTION_SPECS.length} coleções cobertas`;
  });

  await runCase('CT-156', 'Segurança', 'Regras negam acesso direto SDK cliente (runtime emulador)', async () => {
    const { initializeTestEnvironment, assertFails } = await import('@firebase/rules-unit-testing');
    const [host, portStr] = emulatorHost.split(':');
    const port = Number(portStr || 8080);
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    const projectId = process.env['FIREBASE_PROJECT_ID']?.trim() || 'demo-ibarbear';
    const testEnv = await initializeTestEnvironment({
      projectId,
      firestore: {
        host: host || '127.0.0.1',
        port,
        rules,
      },
    });
    try {
      const unauthDb = testEnv.unauthenticatedContext().firestore();
      const authDb = testEnv.authenticatedContext('user_ct156', { email: 'user@ibarbear.test' }).firestore();
      const privatePaths = [
        'users/u1',
        'barbershops/1',
        'barbershops/1/clients/c1',
        'barbershops/1/orders/o1',
        'barbershops/1/payments/p1',
        'barbershops/1/financialEntries/f1',
        'barbershops/1/commissionPayouts/cp1',
        'barbershops/1/auditLogs/a1',
        'sessions/s1',
      ];
      for (const p of privatePaths) {
        await assertFails(unauthDb.doc(p).get());
        await assertFails(unauthDb.doc(p).set({ hacked: true }));
        await assertFails(authDb.doc(p).get());
        await assertFails(authDb.doc(p).set({ hacked: true }));
      }
      return `${privatePaths.length * 4} verificações assertFails aprovadas (auth=${authEmulatorHost ? 'ativo' : 'firestore-only'})`;
    } finally {
      await testEnv.cleanup();
    }
  }, { requiresEmulatorOrReal: true });

  await runCase('CT-157', 'Segurança', '.env.example livre de chaves privadas reais', async () => {
    const content = fs.readFileSync('.env.example', 'utf8');
    assert.equal(content.includes('BEGIN PRIVATE KEY'), false);
    assert.equal(content.includes('AIzaSy'), false);
    return 'higiene .env.example OK';
  });

  await runCase('CT-158', 'Segurança', 'Bloqueio de imagens Base64 brutas no Firestore', async () => {
    assert.throws(() => assertNoRawBase64Image('data:image/png;base64,iVBORw0KGgo='));
    return 'Base64 rejeitado';
  });

  await runCase('CT-159', 'Segurança', 'Bloqueio de Firestore em produção quando DATABASE_PROVIDER=firestore', async () => {
    const prevEnv = process.env['APP_ENV'];
    const prevProv = process.env['DATABASE_PROVIDER'];
    try {
      process.env['APP_ENV'] = 'production';
      process.env['DATABASE_PROVIDER'] = 'firestore';
      assert.throws(() => assertNonProductionFirestoreTarget());
      const cfg = loadEnvironmentConfig({ APP_ENV: 'production', DATABASE_PROVIDER: 'firestore' });
      assert.equal(cfg.isProduction, true);
      return 'produção Firestore bloqueada';
    } finally {
      if (prevEnv === undefined) delete process.env['APP_ENV'];
      else process.env['APP_ENV'] = prevEnv;
      if (prevProv === undefined) delete process.env['DATABASE_PROVIDER'];
      else process.env['DATABASE_PROVIDER'] = prevProv;
    }
  });

  await runCase('CT-160', 'Segurança', 'Validação estrita de valores monetários em centavos inteiros', async () => {
    assert.equal(assertIntegerCents(1990, 'priceCents'), 1990);
    assert.throws(() => assertIntegerCents(19.9, 'priceCents'));
    assert.throws(() => assertIntegerCents(-100, 'priceCents'));
    return 'centavos inteiros exigidos';
  });

  // -------------------------------------------------------------------------
  // CT-161 .. CT-166: AGENDAMENTOS SIMULTÂNEOS
  // -------------------------------------------------------------------------
  let appt1Id = 0;
  await runCase('CT-161', 'Agenda', 'Agendamento válido cria reserva atômica em slotReservations', async () => {
    const appt = await bookAppointmentFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      professionalId: tA.profId,
      serviceId: tA.svcId,
      clientId: tA.clientId,
      clientName: 'Agenda Um',
      clientWhatsapp: '11911110001',
      date: '2027-04-10',
      startMinutes: 600,
    });
    appt1Id = appt.id;
    assert.equal(appt.endMinutes, 640);
    return `appt #${appt.id} criado`;
  });

  await runCase('CT-162', 'Agenda', 'Corrida simultânea no mesmo slot aprova exatamente 1', async () => {
    const settled = await Promise.allSettled([
      bookAppointmentFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        professionalId: tA.profId,
        serviceId: tA.svcId,
        clientName: 'Race 1',
        clientWhatsapp: '11922220001',
        date: '2027-04-13',
        startMinutes: 600,
      }),
      bookAppointmentFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        professionalId: tA.profId,
        serviceId: tA.svcId,
        clientName: 'Race 2',
        clientWhatsapp: '11922220002',
        date: '2027-04-13',
        startMinutes: 600,
      }),
    ]);
    const ok = settled.filter((s) => s.status === 'fulfilled').length;
    const rej = settled.filter((s) => s.status === 'rejected').length;
    assert.equal(ok, 1);
    assert.equal(rej, 1);
    return '1 aprovado, 1 rejeitado';
  });

  await runCase('CT-163', 'Agenda', 'Sobreposição parcial (ex.: 10:20 com 10:00-10:40) é bloqueada', async () => {
    await assert.rejects(() =>
      bookAppointmentFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        professionalId: tA.profId,
        serviceId: tA.svcId,
        clientName: 'Overlap',
        clientWhatsapp: '11922220003',
        date: '2027-04-10',
        startMinutes: 620,
      }),
    );
    return 'overlap parcial bloqueado';
  });

  await runCase('CT-164', 'Agenda', 'Slot adjacente (10:40) após 10:00-10:40 é permitido', async () => {
    const adj = await bookAppointmentFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      professionalId: tA.profId,
      serviceId: tA.svcId,
      clientName: 'Adjacente',
      clientWhatsapp: '11922220004',
      date: '2027-04-10',
      startMinutes: 640,
    });
    assert.equal(adj.startMinutes, 640);
    return `slot adjacente #${adj.id} OK`;
  });

  await runCase('CT-165', 'Agenda', 'Remarcação libera slot antigo e trava o novo', async () => {
    const moved = await rescheduleAppointmentFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      appointmentId: appt1Id,
      targetProfessionalId: tA.profId,
      targetDate: '2027-04-10',
      targetStartMinutes: 720,
    });
    assert.equal(moved.startMinutes, 720);
    return 'remarcação atômica OK';
  });

  await runCase('CT-166', 'Agenda', 'Cancelamento libera slot para novo agendamento', async () => {
    await cancelAppointmentFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      appointmentId: appt1Id,
      reason: 'Cliente pediu cancelamento',
    });
    const rebooked = await bookAppointmentFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      professionalId: tA.profId,
      serviceId: tA.svcId,
      clientName: 'Novo Dono Slot',
      clientWhatsapp: '11922220005',
      date: '2027-04-10',
      startMinutes: 720,
    });
    assert.ok(rebooked.id > 0);
    return 'slot liberado após cancelamento';
  });

  // -------------------------------------------------------------------------
  // CT-167 .. CT-172: CONCORRÊNCIA DE ESTOQUE
  // -------------------------------------------------------------------------
  await runCase('CT-167', 'Estoque', 'Criação de produto com saldo inicial inteiro', async () => {
    const p = await ctx.products.create({
      barbershopId: tA.shopId,
      name: 'Óleo de Barba CT167',
      category: 'Barba',
      description: '',
      photoUrl: null,
      barcode: null,
      costCents: 2000,
      priceCents: 5000,
      stockQuantity: 3,
      minStock: 1,
      isActive: true,
      showOnPublic: true,
    });
    assert.equal(p.stockQuantity, 3);
    return `prod #${p.id} qty=3`;
  });

  await runCase('CT-168', 'Estoque', 'Corrida simultânea de baixa de estoque nunca fica negativa', async () => {
    const p = await ctx.products.create({
      barbershopId: tA.shopId,
      name: 'Cera Rara CT168',
      category: 'Finalização',
      description: '',
      photoUrl: null,
      barcode: null,
      costCents: 1000,
      priceCents: 3500,
      stockQuantity: 1,
      minStock: 1,
      isActive: true,
      showOnPublic: true,
    });
    const settled = await Promise.allSettled([
      createPosOrderFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        type: 'pos',
        items: [{ itemType: 'product', productId: p.id, quantity: 1 }],
      }),
      createPosOrderFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        type: 'pos',
        items: [{ itemType: 'product', productId: p.id, quantity: 1 }],
      }),
    ]);
    assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1);
    assert.equal((await ctx.products.findById(tA.shopId, p.id))?.stockQuantity, 0);
    return 'estoque nunca negativo';
  });

  await runCase('CT-169', 'Estoque', 'Venda acima do saldo faz rollback completo', async () => {
    const before = (await ctx.products.findById(tA.shopId, tA.prodId))?.stockQuantity ?? 0;
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        type: 'pos',
        items: [{ itemType: 'product', productId: tA.prodId, quantity: before + 50 }],
      }),
    );
    assert.equal((await ctx.products.findById(tA.shopId, tA.prodId))?.stockQuantity, before);
    return 'rollback preservou saldo';
  });

  await runCase('CT-170', 'Estoque', 'Ajuste manual de entrada incrementa saldo e grava movimento', async () => {
    const before = (await ctx.products.findById(tA.shopId, tA.prodId))?.stockQuantity ?? 0;
    await ctx.inventory.adjustStockAtomic({
      barbershopId: tA.shopId,
      productId: tA.prodId,
      type: 'in',
      quantity: 5,
      reason: 'Reposição CT170',
      createdBy: tA.ownerId,
    });
    assert.equal((await ctx.products.findById(tA.shopId, tA.prodId))?.stockQuantity, before + 5);
    return 'entrada +5 OK';
  });

  await runCase('CT-171', 'Estoque', 'Ajuste manual negativo abaixo de zero é rejeitado', async () => {
    await assert.rejects(() =>
      ctx.inventory.adjustStockAtomic({
        barbershopId: tA.shopId,
        productId: tA.prodId,
        type: 'out',
        quantity: 999,
        reason: 'Erro proposital',
        createdBy: tA.ownerId,
      }),
    );
    return 'saída excessiva bloqueada';
  });

  await runCase('CT-172', 'Estoque', 'Movimentações registradas em stockMovements', async () => {
    const movs = await ctx.inventory.listMovements(tA.shopId, tA.prodId);
    assert.ok(movs.length >= 1);
    return `${movs.length} movimento(s)`;
  });

  // -------------------------------------------------------------------------
  // CT-173 .. CT-178: PDV & COMANDAS
  // -------------------------------------------------------------------------
  const cashReg = await openCashRegisterFirestoreAtomic(driver, {
    barbershopId: tA.shopId,
    openingBalanceCents: 10000,
    actorName: 'Caixa CT',
  });

  await runCase('CT-173', 'PDV', 'Venda mista (serviço + produto) calcula total exato em centavos', async () => {
    const ord = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      professionalId: tA.profId,
      items: [
        { itemType: 'service', serviceId: tA.svcId, quantity: 1 },
        { itemType: 'product', productId: tA.prodId, quantity: 1 },
      ],
      payments: [{ method: 'pix', amountCents: 10000 }],
    });
    assert.equal(ord.totalCents, 10000);
    assert.equal(ord.status, 'paid');
    return `order #${ord.id} total=10000`;
  });

  await runCase('CT-174', 'PDV', 'Split payment (dinheiro com troco + cartão)', async () => {
    const ord = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      professionalId: tA.profId,
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      payments: [
        { method: 'cash', amountCents: 2000, tenderedCents: 5000 },
        { method: 'credit', amountCents: 4000, installments: 1 },
      ],
    });
    assert.equal(ord.paidCents, 6000);
    assert.equal(ord.balanceCents, 0);
    return 'split payment OK';
  });

  await runCase('CT-175', 'PDV', 'Desconto sem motivo é rejeitado', async () => {
    await assert.rejects(() =>
      createPosOrderFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        type: 'pos',
        discountCents: 500,
        discountReason: '',
        items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      }),
    );
    return 'motivo obrigatório OK';
  });

  await runCase('CT-176', 'PDV', 'Desconto com motivo válido reduz total exatamente', async () => {
    const ord = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      discountCents: 500,
      discountReason: 'Cupom fidelidade',
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 5500 }],
    });
    assert.equal(ord.totalCents, 5500);
    return 'desconto 500 aplicado';
  });

  await runCase('CT-177', 'PDV', 'Idempotency key impede cobrança duplicada no PDV', async () => {
    const key = `idem_ct177_${Date.now()}`;
    const o1 = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      idempotencyKey: key,
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    const o2 = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      idempotencyKey: key,
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    assert.equal(o1.id, o2.id);
    return `idempotente order #${o1.id}`;
  });

  await runCase('CT-178', 'PDV', 'Comanda aberta sem pagamento permanece com status awaiting_payment/open', async () => {
    const tab = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'tab',
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
    });
    assert.equal(tab.balanceCents, 6000);
    assert.notEqual(tab.status, 'paid');
    return `tab #${tab.id} status=${tab.status}`;
  });

  // -------------------------------------------------------------------------
  // CT-179 .. CT-183: CAIXA
  // -------------------------------------------------------------------------
  await runCase('CT-179', 'Caixa', 'Segundo caixa simultâneo na mesma barbearia é bloqueado', async () => {
    await assert.rejects(() =>
      openCashRegisterFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        openingBalanceCents: 5000,
      }),
    );
    return 'único caixa aberto OK';
  });

  await runCase('CT-180', 'Caixa', 'Suprimento aumenta saldo esperado com idempotência', async () => {
    await recordCashMovementFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      cashRegisterId: cashReg.id,
      type: 'supply',
      amountCents: 3000,
      reason: 'Troco',
      idempotencyKey: `sup_${Date.now()}`,
    });
    const list = await ctx.cashRegisters.listMovements(tA.shopId, cashReg.id);
    assert.ok(list.some((m) => m.type === 'supply' && m.amountCents === 3000));
    return 'suprimento +3000 OK';
  });

  await runCase('CT-181', 'Caixa', 'Sangria registrada e auditada', async () => {
    await recordCashMovementFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      cashRegisterId: cashReg.id,
      type: 'bleed',
      amountCents: 1000,
      reason: 'Retirada cofre',
      idempotencyKey: `wdr_${Date.now()}`,
    });
    const list = await ctx.cashRegisters.listMovements(tA.shopId, cashReg.id);
    assert.ok(list.some((m) => m.type === 'bleed' && m.amountCents === 1000));
    return 'sangria -1000 OK';
  });

  await runCase('CT-182', 'Caixa', 'Fechamento com divergência sem justificativa é bloqueado', async () => {
    await assert.rejects(() =>
      closeCashRegisterFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        cashRegisterId: cashReg.id,
        countedCashCents: 999999,
      }),
    );
    return 'divergência sem motivo bloqueada';
  });

  await runCase('CT-183', 'Caixa', 'Fechamento com justificativa trava turno como closed', async () => {
    const closed = await closeCashRegisterFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      cashRegisterId: cashReg.id,
      countedCashCents: 14000,
      divergenceReason: 'Conferência CT-183',
    });
    assert.equal(closed.status, 'closed');
    return 'caixa fechado OK';
  });

  // -------------------------------------------------------------------------
  // CT-184 .. CT-188: COMISSÕES
  // -------------------------------------------------------------------------
  await runCase('CT-184', 'Comissões', 'Criação de regra customizada de comissão', async () => {
    const rule = await ctx.commissions.createRule(tA.shopId, {
      professionalId: tA.profId,
      serviceId: tA.svcId,
      productId: null,
      itemType: 'service',
      ruleType: 'percent',
      percentRate: 55,
      fixedCents: 0,
      progressiveTiersJson: [],
      dayKeysJson: [],
      startHour: null,
      endHour: null,
      priority: 10,
      isActive: true,
    });
    assert.equal(rule.percentRate, 55);
    return `rule #${rule.id} 55%`;
  });

  await runCase('CT-185', 'Comissões', 'Repasse de comissão cria lançamentos atômicos', async () => {
    const payout = await closeCommissionPayoutFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      professionalId: tA.profId,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-27',
      grossCents: 20000,
      cardFeeCents: 0,
      advanceCents: 2000,
      commissionCents: 10000,
      servicesCount: 3,
      productsCount: 0,
      itemIds: ['ct185-item-1'],
      paymentMethod: 'pix',
    });
    assert.equal(payout.netPayoutCents, 8000);
    return `payout #${payout.id} líquido=8000`;
  });

  await runCase('CT-186', 'Comissões', 'Duplo pagamento do mesmo itemId é bloqueado', async () => {
    await assert.rejects(() =>
      closeCommissionPayoutFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        professionalId: tA.profId,
        periodStart: '2026-12-01',
        periodEnd: '2026-12-27',
        grossCents: 20000,
        cardFeeCents: 0,
        advanceCents: 0,
        commissionCents: 10000,
        servicesCount: 1,
        productsCount: 0,
        itemIds: ['ct185-item-1'],
        paymentMethod: 'pix',
      }),
    );
    return 'anti-duplicidade OK';
  });

  await runCase('CT-187', 'Comissões', 'Pagamento de comissão em dinheiro exige caixa aberto', async () => {
    await assert.rejects(() =>
      closeCommissionPayoutFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        professionalId: tA.profId,
        periodStart: '2026-12-01',
        periodEnd: '2026-12-27',
        grossCents: 5000,
        cardFeeCents: 0,
        advanceCents: 0,
        commissionCents: 2500,
        servicesCount: 1,
        productsCount: 0,
        itemIds: ['ct187-item-1'],
        paymentMethod: 'cash',
      }),
    );
    return 'caixa obrigatório para dinheiro OK';
  });

  await runCase('CT-188', 'Comissões', 'Consulta de repasses respeita isolamento por tenant', async () => {
    assert.equal((await ctx.commissions.listPayouts(tB.shopId)).length, 0);
    assert.ok((await ctx.commissions.listPayouts(tA.shopId)).length >= 1);
    return 'isolamento comissões OK';
  });

  // -------------------------------------------------------------------------
  // CT-189 .. CT-192: ESTORNOS
  // -------------------------------------------------------------------------
  await runCase('CT-189', 'Estornos', 'Estorno total restaura estoque integral', async () => {
    const prod = await ctx.products.create({
      barbershopId: tA.shopId,
      name: 'Shampoo CT189',
      category: 'Cabelo',
      description: '',
      photoUrl: null,
      barcode: null,
      costCents: 1200,
      priceCents: 3000,
      stockQuantity: 4,
      minStock: 1,
      isActive: true,
      showOnPublic: true,
    });
    const ord = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      items: [{ itemType: 'product', productId: prod.id, quantity: 2 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    assert.equal((await ctx.products.findById(tA.shopId, prod.id))?.stockQuantity, 2);
    const ref = await refundOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      orderId: ord.id,
      mode: 'full',
      reason: 'Estorno total CT189',
    });
    assert.equal(ref.restockedUnits, 2);
    assert.equal((await ctx.products.findById(tA.shopId, prod.id))?.stockQuantity, 4);
    return 'restock=2 OK';
  });

  await runCase('CT-190', 'Estornos', 'Estorno sem motivo é bloqueado', async () => {
    await assert.rejects(() =>
      refundOrderFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        orderId: 99999,
        mode: 'full',
        reason: '',
      }),
    );
    return 'motivo obrigatório OK';
  });

  await runCase('CT-191', 'Estornos', 'Estorno parcial reduz saldo sem ultrapassar o pago', async () => {
    const ord = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    const ref = await refundOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      orderId: ord.id,
      mode: 'partial',
      refundAmountCents: 2000,
      reason: 'Ajuste parcial CT191',
    });
    assert.equal(ref.refundedCents, 2000);
    return 'parcial 2000 OK';
  });

  await runCase('CT-192', 'Estornos', 'Estorno acima do valor pago é rejeitado', async () => {
    const ord = await createPosOrderFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      type: 'pos',
      items: [{ itemType: 'service', serviceId: tA.svcId, quantity: 1 }],
      payments: [{ method: 'pix', amountCents: 6000 }],
    });
    await assert.rejects(() =>
      refundOrderFirestoreAtomic(driver, {
        barbershopId: tA.shopId,
        orderId: ord.id,
        mode: 'partial',
        refundAmountCents: 99999,
        reason: 'Acima do pago',
      }),
    );
    return 'over-refund bloqueado';
  });

  // -------------------------------------------------------------------------
  // CT-193 .. CT-195: RELATÓRIOS FINANCEIROS & VALES-PRESENTE
  // -------------------------------------------------------------------------
  await runCase('CT-193', 'Financeiro', 'Contas a pagar e receber em centavos inteiros', async () => {
    const e1 = await ctx.financial.createEntry(tA.shopId, {
      kind: 'payable',
      categoryId: null,
      description: 'Aluguel CT193',
      counterparty: 'Imobiliária',
      amountCents: 150000,
      paidAmountCents: 0,
      interestCents: 0,
      fineCents: 0,
      discountCents: 0,
      competenceDate: '2026-12-01',
      dueDate: '2026-12-30',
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
    assert.equal(e1.amountCents, 150000);
    return `entry #${e1.id} OK`;
  });

  await runCase('CT-194', 'Financeiro', 'Metas financeiras mensais persistidas e isoladas', async () => {
    const g = await ctx.financial.createGoal(tA.shopId, {
      scope: 'shop',
      professionalId: null,
      metric: 'revenue',
      periodType: 'monthly',
      periodKey: '2026-12',
      targetValue: 500000,
      isActive: true,
    });
    assert.equal(g.targetValue, 500000);
    assert.equal((await ctx.financial.listGoals(tB.shopId)).length, 0);
    return `goal #${g.id} OK`;
  });

  await runCase('CT-195', 'Financeiro', 'Vale-presente mantém saldo inteiro e isola tenants', async () => {
    const card = await ctx.financial.createGiftCard(tA.shopId, {
      code: `GIFT-${Date.now()}`,
      initialCents: 10000,
      balanceCents: 10000,
      clientId: tA.clientId,
      status: 'active',
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
    });
    assert.equal(card.balanceCents, 10000);
    assert.equal((await ctx.financial.listGiftCards(tB.shopId)).length, 0);
    return `giftCard #${card.id} OK`;
  });

  // -------------------------------------------------------------------------
  // CT-196 .. CT-197: ASSINATURAS & MERCADO PAGO SIMULADO
  // -------------------------------------------------------------------------
  let subIntentId = 0;
  await runCase('CT-196', 'Assinaturas', 'Webhook MP simulado ativa plano e bloqueia replay idempotente', async () => {
    const intent = await ctx.subscriptions.createPaymentIntent({
      barbershopId: tA.shopId,
      plan: 'monthly',
      amountCents: 8900,
      status: 'pending',
      paymentMethod: 'pix',
      idempotencyKey: `mp_ct196_${Date.now()}`,
      mpPaymentId: null,
      mpPreferenceId: null,
      checkoutUrl: null,
      paidAt: null,
      periodStart: null,
      periodEnd: null,
    });
    subIntentId = intent.id;
    const mpId = `MP-CT196-${Date.now()}`;
    const first = await processMercadoPagoWebhookFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      subscriptionPaymentId: intent.id,
      mpPaymentId: mpId,
      providerStatus: 'approved',
    });
    const replay = await processMercadoPagoWebhookFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      subscriptionPaymentId: intent.id,
      mpPaymentId: mpId,
      providerStatus: 'approved',
    });
    assert.equal(first.applied, true);
    assert.equal(first.subscriptionStatus, 'active');
    assert.equal(replay.applied, false);
    return 'webhook idempotente OK';
  });

  await runCase('CT-197', 'Assinaturas', 'Evento fora de ordem pending nunca regride approved', async () => {
    const late = await processMercadoPagoWebhookFirestoreAtomic(driver, {
      barbershopId: tA.shopId,
      subscriptionPaymentId: subIntentId,
      mpPaymentId: `MP-CT197-${Date.now()}`,
      providerStatus: 'pending',
    });
    assert.equal(late.applied, false);
    assert.equal(late.reason, 'out_of_order_ignored');
    return 'guarda monotônica OK';
  });

  // -------------------------------------------------------------------------
  // CT-198 .. CT-200: BACKUP/RESTORE, MIGRAÇÃO/RECONCILIAÇÃO & COTAS/PERF
  // -------------------------------------------------------------------------
  await runCase('CT-198', 'Backup', 'Exportação SHA-256, restauração e rejeição de arquivo adulterado', async () => {
    const tmpFile = path.join(os.tmpdir(), `ibarbear-ct198-${Date.now()}.json`);
    try {
      const backup = await exportFirestoreBackup({
        driver,
        barbershopId: tA.shopId,
        outputFile: tmpFile,
      });
      assert.ok(backup.documentCount > 0);
      const restoreTarget = new TransactionalFirestoreEngine();
      const restored = await verifyAndRestoreFirestoreBackup({
        driver: restoreTarget,
        backup,
      });
      assert.equal(restored.integrityValid, true);
      // Tamper test
      const tampered = { ...backup, documents: { ...backup.documents, 'evil/tamper': { x: 1 } } };
      await assert.rejects(() =>
        verifyAndRestoreFirestoreBackup({
          driver: restoreTarget,
          backup: tampered,
        }),
      );
      return `${restored.restoredCount} docs restaurados + tamper rejeitado`;
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  await runCase('CT-199', 'Migração', 'Reconciliação PG ↔ Firestore real (requer banco PG + alvo isolado)', async () => {
    const testPgHost = process.env['SQL_HOST']?.trim() || process.env['TEST_POSTGRES_URL']?.trim();
    if (!testPgHost) {
      throw new Error('BLOCKED_NO_POSTGRES: Defina TEST_POSTGRES_URL ou SQL_HOST isolado para reconciliação real PG ↔ Firestore.');
    }
    const { reconcilePostgresAndFirestore } = await import('../src/database/migrations/reconciler.ts');
    const report = await reconcilePostgresAndFirestore(driver, tA.shopId);
    assert.ok(Array.isArray(report.metrics));
    return `reconciliado (${report.metrics.length} métricas, orphans=${report.orphansDetected}, zeroDiff=${report.allMatchedZeroDiff})`;
  }, { requiresEmulatorOrReal: true });

  await runCase('CT-200', 'Cotas & Perf', 'Detecção Spark/Blaze/AI Shared, alertas 50/70/85/95% e allowlist (default) ibarbear', async () => {
    const regions = getRecommendedFirebaseRegions();
    assert.equal(regions[0]?.region, 'southamerica-east1');
    const spark = detectFirebasePlanModel({
      projectId: 'ibarbear',
      databaseId: '(default)',
      planMode: 'spark',
      edition: 'standard',
    });
    assert.equal(spark.detectedPlan, 'spark');
    assert.equal(spark.edition, 'Standard');
    const blaze = detectFirebasePlanModel({
      projectId: 'ibarbear',
      databaseId: '(default)',
      planMode: 'blaze',
      edition: 'standard',
    });
    assert.equal(blaze.detectedPlan, 'blaze');
    const shared = detectFirebasePlanModel({
      projectId: 'continual-quill-37cdj',
      databaseId: 'ai-studio-korte-cf37b7b1-e44f-453a-bb35-e1de46622a07',
      planMode: 'auto',
      edition: 'auto',
    });
    assert.equal(shared.detectedPlan, 'ai_shared_quota');

    // Strict allowlist: "(default)" forbidden when allowDefaultDatabase=false or non-ibarbear outside emulator
    assert.throws(() =>
      resolveNamedFirestoreTarget({
        overrideProjectId: 'ibarbear',
        overrideDatabaseId: '(default)',
        allowDefaultDatabase: false,
      }),
    );
    if (!useEmulator) {
      assert.throws(() =>
        resolveNamedFirestoreTarget({
          overrideProjectId: 'outro-projeto-nao-autorizado',
          overrideDatabaseId: '(default)',
          allowDefaultDatabase: true,
        }),
      );
    }
    const resolvedDefault = resolveNamedFirestoreTarget({
      overrideProjectId: useEmulator ? 'demo-ibarbear' : 'ibarbear',
      overrideDatabaseId: '(default)',
      allowDefaultDatabase: true,
    });
    assert.equal(resolvedDefault.isDefaultDatabase, true);

    // Threshold alerts verification (50%, 70%, 85%, 95%)
    const qt = new QuotaTracker();
    qt.recordRead(25_000, 'test', 'shop:1');
    assert.equal(qt.getReport().highestAlertThresholdPct, 50);
    qt.recordRead(10_000, 'test', 'shop:1');
    assert.equal(qt.getReport().highestAlertThresholdPct, 70);
    qt.recordRead(8_000, 'test', 'shop:1');
    assert.equal(qt.getReport().highestAlertThresholdPct, 85);
    qt.recordRead(5_000, 'test', 'shop:1');
    assert.equal(qt.getReport().highestAlertThresholdPct, 95);
    assert.ok(qt.getReport().monthlyProjection.estimatedMonthlyReads > 0);
    return 'Spark/Blaze/AI Shared + allowlist ibarbear/(default) + alertas 50/70/85/95% OK';
  });

  const passedEmulator = results.filter((r) => r.status === 'PASSED_EMULATOR').length;
  const executedLocalAcid = results.filter((r) => r.status === 'EXECUTED_LOCAL_ACID').length;
  const failed = results.filter((r) => r.status === 'FAILED').length;
  const blocked = results.filter((r) => r.status === 'BLOCKED').length;

  console.log('\n==============================================================');
  console.log(
    `CT-141..CT-200 SUMMARY (mode=${useEmulator ? 'EMULATOR' : 'LOCAL_ACID_ONLY'}): TOTAL=${results.length} | PASSED_EMULATOR=${passedEmulator} | EXECUTED_LOCAL_ACID=${executedLocalAcid} | FAILED=${failed} | BLOCKED=${blocked}`,
  );
  console.log('==============================================================');

  if (requireEmulator && passedEmulator === 0) {
    console.error('[FATAL] REQUIRE_EMULATOR=true mas nenhum teste executou no emulador oficial.');
    process.exit(1);
  }
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
