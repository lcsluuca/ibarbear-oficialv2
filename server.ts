import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import express, { type Express, type Response } from 'express';
import { z } from 'zod';
import { DEFAULT_WEEKLY_SCHEDULE } from './src/database/shared/constants.ts';
import { DEMO_SLUG, ensureDemoTenant } from './src/db/demo-seed.ts';
import {
  requireAuth,
  requireSuperadmin,
  type AuthRequest,
} from './src/middleware/auth.ts';
import { createHomologationGateMiddleware } from './src/middleware/homologationGate.ts';
import {
  assertStartupEnvironment,
  getEnvConfig,
  isImplicitCloudRunHomologation,
} from './src/config/env.ts';
import {
  logStructured,
  redactStringSecrets,
  requestCorrelationMiddleware,
  type CorrelatedRequest,
} from './src/lib/logger.ts';
import {
  createRateLimitMiddleware,
  RATE_LIMIT_POLICIES,
} from './src/middleware/rateLimit.ts';
import { verifyMercadoPagoSignature } from './src/utils/mercadopago.ts';
import { registerAuthSecurityRoutes } from './src/server/authSecurityRoutes.ts';
import { registerHealthAndSuperadminRoutes } from './src/server/superadminHealthRoutes.ts';
import {
  DEFAULT_TIMEZONE,
  getTodayKeyInZone,
  slugify,
  toDateKey,
} from './src/utils/scheduling.ts';
import { isSubscriptionBlocked } from './src/utils/finance.ts';
import { DEFAULT_CRM_CONFIG, normalizePhone, resolveCrmConfig } from './src/utils/crm.ts';
import { OWNER_PERMISSIONS, resolveFinanceConfig } from './src/utils/erpFinance.ts';
import { registerFinanceRoutes } from './src/server/financeRoutes.ts';
import { registerStudio32Routes } from './src/server/studio32Routes.ts';
import { getDatabaseContext } from './src/database/repositories/factory.ts';
import type { BarbershopEntity, ClientEntity } from './src/database/interfaces/repositories.ts';
import {
  backfillClientsForBarbershopOp,
  bookAppointmentOp,
  getAvailabilityOp,
  getNextAvailableOp,
  removeAppointmentOp,
  updateAppointmentOp,
} from './src/database/services/bookingOperations.ts';
import {
  createSubscriptionCheckoutOp,
  processMercadoPagoWebhookOp,
} from './src/database/services/subscriptionOperations.ts';
import { getCurrentCashRegisterOp } from './src/database/services/erpOperations.ts';
import { resolveStorageProvider } from './src/database/storage/storageProvider.ts';
import { ConflictError, ValidationError } from './src/database/validators/databaseValidators.ts';
import type { WeeklySchedule } from './src/types/index.ts';

function resolveListenPort(): number {
  const raw = Number(process.env['PORT'] || 3000);
  return Number.isFinite(raw) && raw > 0 ? raw : 3000;
}

function isCompiledJsRuntime(): boolean {
  try {
    const pathname = new URL(import.meta.url).pathname.toLowerCase();
    return pathname.endsWith('.js') || pathname.endsWith('.mjs') || pathname.endsWith('.cjs');
  } catch {
    return Boolean(process.argv[1] && !process.argv[1].endsWith('.ts') && !process.argv[1].endsWith('.tsx'));
  }
}

function logStartupStage(
  level: 'info' | 'warn' | 'error' | 'critical',
  stage: string,
  details: Record<string, unknown> = {},
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    category: 'bootstrap',
    stage,
    ...details,
  };
  const line = JSON.stringify(entry);
  if (level === 'error' || level === 'critical') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

function serializeUser(u: {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: string;
  emailVerified: boolean;
  avatarUrl: string | null;
  createdAt: Date;
}) {
  return {
    id: u.id,
    uid: u.uid,
    email: u.email,
    name: u.name,
    role: u.role === 'superadmin' ? 'superadmin' : 'owner',
    emailVerified: u.emailVerified,
    avatarUrl: u.avatarUrl,
    createdAt: u.createdAt.toISOString(),
  };
}

function safeHexColor(val: string | undefined, fallback = '#5B45F6'): string {
  if (!val) return fallback;
  return /^#[0-9a-fA-F]{6}$/.test(val.trim()) ? val.trim().toUpperCase() : fallback;
}

function safeOptionalUrl(val: string | null | undefined): string | null {
  if (!val) return null;
  const t = val.trim();
  if (!t) return null;
  if (t.startsWith('/') && !t.startsWith('//')) return t.slice(0, 500);
  try {
    const parsed = new URL(t);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
    return null;
  } catch {
    return null;
  }
}

function serializeClient(c: ClientEntity) {
  return {
    id: c.id,
    barbershopId: c.barbershopId,
    name: c.name,
    whatsapp: c.whatsapp,
    normalizedPhone: c.normalizedPhone,
    email: c.email,
    birthDate: c.birthDate,
    photoUrl: c.photoUrl,
    notes: c.notes,
    preferences: c.preferences,
    preferredProfessionalId: c.preferredProfessionalId,
    appointmentRemindersConsent: c.appointmentRemindersConsent,
    promoConsent: c.promoConsent,
    promoConsentAt: c.promoConsentAt ? c.promoConsentAt.toISOString() : null,
    promoConsentSource: c.promoConsentSource ?? null,
    promoConsentBy: c.promoConsentBy ?? null,
    photoConsent: c.photoConsent,
    photoConsentAt: c.photoConsentAt ? c.photoConsentAt.toISOString() : null,
    photoConsentSource: c.photoConsentSource ?? null,
    photoConsentBy: c.photoConsentBy ?? null,
    creditBalanceCents: c.creditBalanceCents,
    status: (c.status === 'inactive' || c.status === 'blocked' ? c.status : 'active') as
      | 'active'
      | 'inactive'
      | 'blocked',
    tagsJson: Array.isArray(c.tagsJson) ? c.tagsJson : [],
    sharedPhoneFlag: c.sharedPhoneFlag,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

async function backfillClientsForBarbershop(barbershopId: number): Promise<void> {
  await backfillClientsForBarbershopOp(getDatabaseContext(), barbershopId);
}

// Lightweight in-memory rate limiter for client error diagnostic logging
const errorLogRateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkDiagnosticRateLimit(key: string, maxPerMin = 20): boolean {
  const now = Date.now();
  const bucket = errorLogRateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    errorLogRateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= maxPerMin) return false;
  bucket.count += 1;
  return true;
}

async function recordAudit(params: {
  barbershopId?: number | null;
  userId?: number | null;
  actorName?: string;
  actorRole?: string;
  module?: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  reason?: string | null;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  isSandbox?: boolean;
}) {
  try {
    await getDatabaseContext().audit.append({
      barbershopId: params.barbershopId ?? null,
      userId: params.userId && params.userId > 0 ? params.userId : null,
      actorName: params.actorName || (params.userId && params.userId > 0 ? `Usuário #${params.userId}` : 'Sistema'),
      actorRole: params.actorRole || 'owner',
      module: params.module || params.entityType || 'geral',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : null,
      reason: params.reason ?? null,
      beforeJson: params.beforeJson ?? null,
      afterJson: params.afterJson ?? null,
      detailsJson: params.details ?? null,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
      isSandbox: Boolean(params.isSandbox),
    });
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}

async function generateUniqueSlug(baseName: string, excludeId?: number): Promise<string> {
  const ctx = getDatabaseContext();
  const base = slugify(baseName) || `barbearia-${crypto.randomBytes(2).toString('hex')}`;
  for (let i = 0; i < 10; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const existing = await ctx.barbershops.findBySlug(candidate);
    if (!existing || (excludeId && existing.id === excludeId)) return candidate;
  }
  return `${base}-${crypto.randomBytes(2).toString('hex')}`;
}

async function getOrCreateOwnerBarbershop(
  user: { id: number; name: string; email: string },
  activeShopId?: number,
): Promise<BarbershopEntity> {
  const ctx = getDatabaseContext();
  if (activeShopId && activeShopId > 0) {
    const targeted = await ctx.barbershops.findById(activeShopId);
    if (targeted && targeted.ownerId === user.id) return targeted;
  }

  const owned = await ctx.barbershops.findByOwner(user.id);
  owned.sort((a, b) => a.id - b.id);
  const existingProd = owned.find((s) => !s.isSandbox);
  if (existingProd) return existingProd;
  if (owned[0]) return owned[0];

  const slug = await generateUniqueSlug(user.name ? `barbearia-${user.name}` : 'minha-barbearia');
  const expires = new Date(Date.now() + 14 * 86400000);
  return ctx.barbershops.create({
    ownerId: user.id,
    name: user.name ? `Barbearia ${user.name.split(' ')[0]}` : 'Minha Barbearia',
    slug,
    description: '',
    logoUrl: null,
    coverUrl: null,
    galleryJson: [],
    accentColor: '#5B45F6',
    themeStyle: 'minimal',
    phone: '',
    whatsapp: '',
    email: user.email,
    instagram: '',
    address: '',
    city: '',
    state: '',
    businessHoursJson: DEFAULT_WEEKLY_SCHEDULE,
    financeConfigJson: null,
    crmConfigJson: null,
    showProducts: true,
    plan: 'trial',
    subscriptionStatus: 'trialing',
    subscriptionExpiresAt: expires,
    onboardingStep: 1,
    onboardingCompleted: false,
    isDemo: false,
    isSandbox: false,
    sandboxParentShopId: null,
    sandboxLastResetAt: null,
    isPublished: false,
    timezone: DEFAULT_TIMEZONE,
    mpPreapprovalId: null,
  });
}

async function loadWorkspace(
  user: {
    id: number;
    uid: string;
    email: string;
    name: string;
    role: string;
    emailVerified: boolean;
    avatarUrl: string | null;
    createdAt: Date;
  },
  activeShopId?: number,
) {
  const ctx = getDatabaseContext();
  const shop = await getOrCreateOwnerBarbershop(user, activeShopId);
  await backfillClientsForBarbershop(shop.id);

  const [profs, svcs, prods, apptPage, clientPage, payments, currentCash] = await Promise.all([
    ctx.professionals.listByShop(shop.id),
    ctx.services.listByShop(shop.id),
    ctx.products.listByShop(shop.id),
    ctx.appointments.listByShop(shop.id, { limit: 1000 }),
    ctx.clients.listByShop(shop.id, { limit: 1000 }),
    ctx.subscriptions.listPaymentsByShop(shop.id),
    getCurrentCashRegisterOp(ctx, shop.id),
  ]);

  profs.sort((a, b) => a.id - b.id);
  svcs.sort((a, b) => a.id - b.id);
  prods.sort((a, b) => a.id - b.id);
  const appts = [...apptPage.items].sort((a, b) =>
    a.date === b.date ? a.startMinutes - b.startMinutes : a.date.localeCompare(b.date),
  );
  const shopClients = [...clientPage.items].sort((a, b) => a.name.localeCompare(b.name));
  payments.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const profMap = new Map(profs.map((p) => [p.id, p]));
  return {
    user: serializeUser(user),
    barbershop: {
      ...shop,
      crmConfigJson: resolveCrmConfig(shop.crmConfigJson),
      financeConfigJson: resolveFinanceConfig(shop.financeConfigJson),
      sandboxLastResetAt: shop.sandboxLastResetAt ? shop.sandboxLastResetAt.toISOString() : null,
      subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
      createdAt: shop.createdAt.toISOString(),
    },
    professionals: profs.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
    services: svcs.map((s) => ({ ...s, createdAt: s.createdAt.toISOString() })),
    products: prods.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
    appointments: appts.map((a) => ({
      ...a,
      effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
      createdAt: a.createdAt.toISOString(),
      professionalName: profMap.get(a.professionalId)?.name ?? 'Profissional',
      professionalDisplayName:
        profMap.get(a.professionalId)?.displayName?.trim() ||
        profMap.get(a.professionalId)?.name ||
        'Profissional',
      professionalPhoto: profMap.get(a.professionalId)?.photoUrl ?? null,
    })),
    clients: shopClients.map(serializeClient),
    payments: payments.map((p) => ({
      id: p.id,
      barbershopId: p.barbershopId,
      plan: p.plan,
      amountCents: p.amountCents,
      status: p.status,
      paymentMethod: p.paymentMethod,
      mpPaymentId: p.mpPaymentId,
      checkoutUrl: p.checkoutUrl,
      paidAt: p.paidAt ? p.paidAt.toISOString() : null,
      periodStart: p.periodStart ? p.periodStart.toISOString() : null,
      periodEnd: p.periodEnd ? p.periodEnd.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
    })),
    mercadoPagoConfigured: Boolean(process.env['MERCADOPAGO_ACCESS_TOKEN']?.trim()),
    teamRole: 'owner' as const,
    permissions: { ...OWNER_PERMISSIONS },
    openCashRegister: currentCash.register,
    crmVersion: Date.now(),
    isSandbox: Boolean(shop.isSandbox),
    sandboxParentShopId: shop.sandboxParentShopId ?? null,
    appVersion: getEnvConfig().appDisplayVersion,
  };
}

const dayScheduleSchema = z.object({
  enabled: z.boolean(),
  open: z.string().regex(/^\d{2}:\d{2}$/),
  close: z.string().regex(/^\d{2}:\d{2}$/),
  breakStart: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  breakEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
});

const weeklyScheduleSchema = z.object({
  '0': dayScheduleSchema,
  '1': dayScheduleSchema,
  '2': dayScheduleSchema,
  '3': dayScheduleSchema,
  '4': dayScheduleSchema,
  '5': dayScheduleSchema,
  '6': dayScheduleSchema,
});

export interface CreateAppOptions {
  attachVite?: boolean;
  listen?: boolean;
  bootstrapStartedAtMs?: number;
}

export async function createApp(options?: CreateAppOptions): Promise<Express> {
  const startedAtMs = options?.bootstrapStartedAtMs ?? Date.now();
  const attachVite = options?.attachVite ?? true;
  const shouldListen = options?.listen ?? false;
  const startupCfg = assertStartupEnvironment();

  const isProdNodeEnv = process.env['NODE_ENV'] === 'production';
  const compiledRuntime = isCompiledJsRuntime();
  const serveStaticMode = isProdNodeEnv || compiledRuntime || startupCfg.serveStatic;

  if (shouldListen) {
    logStartupStage('info', 'environment_identified', {
      appVersion: startupCfg.appVersion,
      appEnv: startupCfg.appEnv,
      nodeEnv: process.env['NODE_ENV'] || 'development',
      databaseProvider: startupCfg.databaseProvider,
      homologationGateEnabled: startupCfg.homologationGate.enabled,
      compiledRuntime,
      serveStaticMode,
    });
    logStartupStage('info', 'config_validated', {
      firebaseProjectId: startupCfg.firebase.projectId || '(default)',
      firestoreDatabaseId: startupCfg.firebase.databaseId || '(default)',
      rateLimitStore: startupCfg.rateLimitStore,
    });
  }

  if (isImplicitCloudRunHomologation(process.env)) {
    console.warn(
      '[startup] Cloud Run container detected without APP_ENV or ALLOW_PRODUCTION_FIRESTORE; running in homologation mode (health/live=200, health/ready reflects real Firestore connectivity). Set APP_ENV=production explicitly to enforce production gate.',
    );
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use(requestCorrelationMiddleware);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');

    // Allowlisted CORS (never wildcard '*' on authenticated endpoints)
    const origin = req.headers.origin;
    if (origin && startupCfg.allowedOrigins.length > 0) {
      const normalizedOrigin = origin.replace(/\/+$/, '');
      if (startupCfg.allowedOrigins.includes(normalizedOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type,Authorization,X-Requested-With,X-Correlation-Id',
        );
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      }
    }
    next();
  });

  // -------------------------------------------------------------------------
  // PRE-LAUNCH & PRIVATE HOMOLOGATION GATE (APP_ENV=homologation only)
  // Registered strictly BEFORE all functional APIs, auth routes, and SPA/Vite delivery.
  // -------------------------------------------------------------------------
  app.use(createHomologationGateMiddleware());

  // -------------------------------------------------------------------------
  // HEALTH & HARDENED SUPERADMIN AUTH / OBSERVABILITY (IBARBEAR 3.2.2)
  // -------------------------------------------------------------------------
  registerHealthAndSuperadminRoutes(app);

  // -------------------------------------------------------------------------
  // AUTH, SESSIONS, EMAIL VERIFICATION & PASSWORD RECOVERY (IBARBEAR 3.2.2)
  // -------------------------------------------------------------------------
  registerAuthSecurityRoutes(app, {
    generateUniqueSlug,
    ensureDemoTenant,
    loadWorkspace,
    recordAudit,
  });

  app.get('/api/workspace', requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.authUser!.id === 0) {
        res.status(400).json({ error: 'Use o painel de superadministrador.' });
        return;
      }
      const workspace = await loadWorkspace(req.authUser!, req.activeShopId);
      res.json(workspace);
    } catch (err) {
      console.error('Workspace load failed:', err);
      res.status(500).json({ error: 'Não foi possível carregar os dados da barbearia.' });
    }
  });

  // Helper to get caller's tenant & enforce subscription status on operational mutations
  async function resolveTenant(req: AuthRequest, res: Response, enforceActive = false) {
    const shop = await getOrCreateOwnerBarbershop(req.authUser!, req.activeShopId);
    if (
      enforceActive &&
      isSubscriptionBlocked({
        isDemo: shop.isDemo,
        subscriptionStatus: shop.subscriptionStatus as 'active',
        subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
      })
    ) {
      res.status(402).json({
        code: 'SUBSCRIPTION_EXPIRED',
        error: 'Sua assinatura expirou. Regularize na aba Assinatura para continuar.',
      });
      return null;
    }
    return shop;
  }

  // -------------------------------------------------------------------------
  // BARBERSHOP & ONBOARDING
  // -------------------------------------------------------------------------
  app.get('/api/barbershop/check-slug', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const raw = String(req.query['slug'] || '');
      const normalized = slugify(raw);
      if (normalized.length < 3) {
        res.json({ available: false, slug: normalized, reason: 'Mínimo de 3 caracteres.' });
        return;
      }
      const shop = await getOrCreateOwnerBarbershop(req.authUser!, req.activeShopId);
      const existing = await ctx.barbershops.findBySlug(normalized);
      res.json({ available: !existing || existing.id === shop.id, slug: normalized });
    } catch (err) {
      console.error('Check slug failed:', err);
      res.status(500).json({ error: 'Erro ao validar endereço.' });
    }
  });

  app.patch('/api/barbershop', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;

      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        slug: z.string().trim().min(3).max(60).optional(),
        description: z.string().max(1000).optional(),
        logoUrl: z.string().max(500).nullable().optional(),
        coverUrl: z.string().max(500).nullable().optional(),
        galleryJson: z.array(z.string().max(500)).max(6).optional(),
        accentColor: z.string().max(20).optional(),
        themeStyle: z.enum(['minimal', 'editorial', 'contrast']).optional(),
        phone: z.string().max(32).optional(),
        whatsapp: z.string().max(32).optional(),
        email: z.string().max(160).optional(),
        instagram: z.string().max(80).optional(),
        address: z.string().max(240).optional(),
        city: z.string().max(100).optional(),
        state: z.string().max(40).optional(),
        businessHoursJson: weeklyScheduleSchema.optional(),
        showProducts: z.boolean().optional(),
        onboardingStep: z.number().int().min(1).max(4).optional(),
        onboardingCompleted: z.boolean().optional(),
        isPublished: z.boolean().optional(),
        plan: z.enum(['trial', 'monthly', 'annual']).optional(),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const d = parsed.data;
      let nextSlug = shop.slug;
      if (d.slug !== undefined && !shop.isDemo) {
        const normalized = slugify(d.slug);
        if (normalized.length < 3) {
          res.status(400).json({ error: 'O endereço personalizado precisa de ao menos 3 caracteres.' });
          return;
        }
        const conflict = await ctx.barbershops.findBySlug(normalized);
        if (conflict && conflict.id !== shop.id) {
          res.status(409).json({ error: 'Este endereço já está em uso por outra barbearia.' });
          return;
        }
        nextSlug = normalized;
      }

      // Note: plan selection on onboarding NEVER grants 'active' status without Mercado Pago verification;
      // new shops remain 'trialing' for their initial trial window or 'pending' until payment webhook arrives.
      const updated = await ctx.barbershops.update(shop.id, {
        name: d.name ?? shop.name,
        slug: nextSlug,
        description: d.description ?? shop.description,
        logoUrl: d.logoUrl !== undefined ? safeOptionalUrl(d.logoUrl) : shop.logoUrl,
        coverUrl: d.coverUrl !== undefined ? safeOptionalUrl(d.coverUrl) : shop.coverUrl,
        galleryJson:
          d.galleryJson !== undefined
            ? (d.galleryJson.map((u) => safeOptionalUrl(u)).filter(Boolean) as string[])
            : shop.galleryJson,
        accentColor: d.accentColor ? safeHexColor(d.accentColor, shop.accentColor) : shop.accentColor,
        themeStyle: d.themeStyle ?? shop.themeStyle,
        phone: d.phone ?? shop.phone,
        whatsapp: d.whatsapp ?? shop.whatsapp,
        email: d.email ?? shop.email,
        instagram: d.instagram ?? shop.instagram,
        address: d.address ?? shop.address,
        city: d.city ?? shop.city,
        state: d.state ?? shop.state,
        businessHoursJson: (d.businessHoursJson as WeeklySchedule | undefined) ?? shop.businessHoursJson,
        showProducts: d.showProducts ?? shop.showProducts,
        onboardingStep: d.onboardingStep ?? shop.onboardingStep,
        onboardingCompleted: d.onboardingCompleted ?? shop.onboardingCompleted,
        isPublished: d.isPublished ?? shop.isPublished,
        plan: d.plan ?? shop.plan,
      });

      if (!updated) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser!.id,
        action: 'barbershop_updated',
        entityType: 'barbershop',
        entityId: shop.id,
        isSandbox: shop.isSandbox,
      });

      res.json({
        ...updated,
        sandboxLastResetAt: updated.sandboxLastResetAt ? updated.sandboxLastResetAt.toISOString() : null,
        subscriptionExpiresAt: updated.subscriptionExpiresAt.toISOString(),
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      });
    } catch (err) {
      if (err instanceof ConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      console.error('Update barbershop failed:', err);
      res.status(500).json({ error: 'Não foi possível salvar as configurações.' });
    }
  });

  // -------------------------------------------------------------------------
  // PROFESSIONALS
  // -------------------------------------------------------------------------
  app.post('/api/professionals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        displayName: z.string().trim().max(80).nullable().optional(),
        specialty: z.string().max(120).optional().default(''),
        bio: z.string().max(400).optional().default(''),
        phone: z.string().max(32).optional().default(''),
        photoUrl: z.string().max(500).nullable().optional(),
        commissionRate: z.number().int().min(0).max(100).default(50),
        cardFeeRate: z.number().int().min(0).max(2000).default(0),
        deductCardFee: z.boolean().default(false),
        workHoursJson: weeklyScheduleSchema.optional(),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const created = await ctx.professionals.create({
        barbershopId: shop.id,
        name: d.name,
        displayName: d.displayName?.trim() || null,
        specialty: d.specialty,
        bio: d.bio,
        phone: d.phone,
        photoUrl: safeOptionalUrl(d.photoUrl),
        commissionRate: d.commissionRate,
        cardFeeRate: d.cardFeeRate,
        deductCardFee: d.deductCardFee,
        workHoursJson: (d.workHoursJson as WeeklySchedule | undefined) ?? shop.businessHoursJson,
        isActive: d.isActive,
      });
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create professional failed:', err);
      res.status(500).json({ error: 'Erro ao cadastrar profissional.' });
    }
  });

  app.patch('/api/professionals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        displayName: z.string().trim().max(80).nullable().optional(),
        specialty: z.string().max(120).optional(),
        bio: z.string().max(400).optional(),
        phone: z.string().max(32).optional(),
        photoUrl: z.string().max(500).nullable().optional(),
        commissionRate: z.number().int().min(0).max(100).optional(),
        cardFeeRate: z.number().int().min(0).max(2000).optional(),
        deductCardFee: z.boolean().optional(),
        workHoursJson: weeklyScheduleSchema.optional(),
        isActive: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const existing = await ctx.professionals.findById(shop.id, id);
      if (!existing) {
        res.status(404).json({ error: 'Profissional não encontrado.' });
        return;
      }
      const d = parsed.data;
      const updated = await ctx.professionals.update(shop.id, id, {
        name: d.name ?? existing.name,
        displayName: d.displayName !== undefined ? (d.displayName?.trim() || null) : existing.displayName,
        specialty: d.specialty ?? existing.specialty,
        bio: d.bio ?? existing.bio,
        phone: d.phone ?? existing.phone,
        photoUrl: d.photoUrl !== undefined ? safeOptionalUrl(d.photoUrl) : existing.photoUrl,
        commissionRate: d.commissionRate ?? existing.commissionRate,
        cardFeeRate: d.cardFeeRate ?? existing.cardFeeRate,
        deductCardFee: d.deductCardFee ?? existing.deductCardFee,
        workHoursJson: (d.workHoursJson as WeeklySchedule | undefined) ?? existing.workHoursJson,
        isActive: d.isActive ?? existing.isActive,
      });
      if (!updated) {
        res.status(404).json({ error: 'Profissional não encontrado.' });
        return;
      }
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Update professional failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar profissional.' });
    }
  });

  app.delete('/api/professionals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      await ctx.professionals.remove(shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete professional failed:', err);
      res.status(500).json({ error: 'Erro ao remover profissional.' });
    }
  });

  // -------------------------------------------------------------------------
  // SERVICES
  // -------------------------------------------------------------------------
  app.post('/api/services', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        description: z.string().max(400).optional().default(''),
        category: z.string().trim().min(1).max(60).optional().default('Cabelo'),
        priceCents: z.number().int().min(0).max(10000000),
        durationMinutes: z.number().int().min(5).max(480),
        defaultCommissionRate: z.number().int().min(0).max(100).nullable().optional(),
        isActive: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const created = await ctx.services.create({
        name: parsed.data.name,
        description: parsed.data.description,
        category: parsed.data.category,
        priceCents: parsed.data.priceCents,
        durationMinutes: parsed.data.durationMinutes,
        defaultCommissionRate: parsed.data.defaultCommissionRate ?? null,
        isActive: parsed.data.isActive,
        barbershopId: shop.id,
      });
      res.status(201).json({ ...created, createdAt: created.createdAt.toISOString() });
    } catch (err) {
      console.error('Create service failed:', err);
      res.status(500).json({ error: 'Erro ao criar serviço.' });
    }
  });

  app.patch('/api/services/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        description: z.string().max(400).optional(),
        category: z.string().trim().min(1).max(60).optional(),
        priceCents: z.number().int().min(0).max(10000000).optional(),
        durationMinutes: z.number().int().min(5).max(480).optional(),
        defaultCommissionRate: z.number().int().min(0).max(100).nullable().optional(),
        isActive: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const existing = await ctx.services.findById(shop.id, id);
      if (!existing) {
        res.status(404).json({ error: 'Serviço não encontrado.' });
        return;
      }
      const d = parsed.data;
      // Historical appointment snapshots remain untouched!
      const updated = await ctx.services.update(shop.id, id, {
        name: d.name ?? existing.name,
        description: d.description ?? existing.description,
        category: d.category ?? existing.category,
        priceCents: d.priceCents ?? existing.priceCents,
        durationMinutes: d.durationMinutes ?? existing.durationMinutes,
        defaultCommissionRate:
          d.defaultCommissionRate !== undefined
            ? d.defaultCommissionRate
            : existing.defaultCommissionRate,
        isActive: d.isActive ?? existing.isActive,
      });
      if (!updated) {
        res.status(404).json({ error: 'Serviço não encontrado.' });
        return;
      }
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Update service failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar serviço.' });
    }
  });

  app.delete('/api/services/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const apptPage = await ctx.appointments.listByShop(shop.id, { limit: 1000 });
      const used = apptPage.items.find((a) => a.serviceId === id);
      if (used) {
        res.status(409).json({
          error:
            'Este serviço possui agendamentos no histórico. Desative-o para preservar os valores antigos.',
        });
        return;
      }
      await ctx.services.remove(shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete service failed:', err);
      res.status(500).json({ error: 'Erro ao excluir serviço.' });
    }
  });

  // -------------------------------------------------------------------------
  // PRODUCTS & STOCK
  // -------------------------------------------------------------------------
  app.post('/api/products', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        category: z.string().trim().min(1).max(60).default('Finalização'),
        description: z.string().max(500).default(''),
        photoUrl: z.string().max(500).nullable().optional(),
        barcode: z.string().max(64).nullable().optional(),
        costCents: z.number().int().min(0).max(10000000).default(0),
        priceCents: z.number().int().min(0).max(10000000),
        stockQuantity: z.number().int().min(0).max(100000).default(0),
        minStock: z.number().int().min(0).max(10000).default(3),
        isActive: z.boolean().default(true),
        showOnPublic: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const initialQty = d.stockQuantity;
      const created = await ctx.products.create({
        barbershopId: shop.id,
        name: d.name,
        category: d.category,
        description: d.description,
        photoUrl: safeOptionalUrl(d.photoUrl),
        barcode: d.barcode?.trim() || null,
        costCents: d.costCents,
        priceCents: d.priceCents,
        stockQuantity: 0,
        minStock: d.minStock,
        isActive: d.isActive,
        showOnPublic: d.showOnPublic,
      });
      let finalProduct = created;
      if (initialQty > 0) {
        const adj = await ctx.inventory.adjustStockAtomic({
          barbershopId: shop.id,
          productId: created.id,
          type: 'in',
          quantity: initialQty,
          reason: 'Estoque inicial',
          createdBy: req.authUser!.id,
        });
        finalProduct = adj.product;
      }
      res.status(201).json({ ...finalProduct, createdAt: finalProduct.createdAt.toISOString() });
    } catch (err) {
      console.error('Create product failed:', err);
      res.status(500).json({ error: 'Erro ao cadastrar produto.' });
    }
  });

  app.patch('/api/products/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        category: z.string().trim().min(1).max(60).optional(),
        description: z.string().max(500).optional(),
        photoUrl: z.string().max(500).nullable().optional(),
        barcode: z.string().max(64).nullable().optional(),
        costCents: z.number().int().min(0).max(10000000).optional(),
        priceCents: z.number().int().min(0).max(10000000).optional(),
        minStock: z.number().int().min(0).max(10000).optional(),
        isActive: z.boolean().optional(),
        showOnPublic: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const existing = await ctx.products.findById(shop.id, id);
      if (!existing) {
        res.status(404).json({ error: 'Produto não encontrado.' });
        return;
      }
      const d = parsed.data;
      const updated = await ctx.products.update(shop.id, id, {
        name: d.name ?? existing.name,
        category: d.category ?? existing.category,
        description: d.description ?? existing.description,
        photoUrl: d.photoUrl !== undefined ? safeOptionalUrl(d.photoUrl) : existing.photoUrl,
        barcode: d.barcode !== undefined ? (d.barcode?.trim() || null) : existing.barcode,
        costCents: d.costCents ?? existing.costCents,
        priceCents: d.priceCents ?? existing.priceCents,
        minStock: d.minStock ?? existing.minStock,
        isActive: d.isActive ?? existing.isActive,
        showOnPublic: d.showOnPublic ?? existing.showOnPublic,
      });
      if (!updated) {
        res.status(404).json({ error: 'Produto não encontrado.' });
        return;
      }
      res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    } catch (err) {
      console.error('Update product failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar produto.' });
    }
  });

  app.post('/api/products/:id/stock', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        type: z.enum(['in', 'out', 'adjustment']),
        quantity: z.number().int().min(0).max(100000),
        reason: z.string().max(160).default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados de movimentação inválidos.' });
        return;
      }
      const { type, quantity, reason } = parsed.data;
      const existing = await ctx.products.findById(shop.id, id);
      if (!existing) {
        res.status(404).json({ error: 'Produto não encontrado.' });
        return;
      }
      const safeQty = type === 'out' ? Math.min(quantity, existing.stockQuantity) : quantity;
      const result = await ctx.inventory.adjustStockAtomic({
        barbershopId: shop.id,
        productId: id,
        type,
        quantity: safeQty,
        reason: reason || (type === 'in' ? 'Entrada manual' : type === 'out' ? 'Saída manual' : 'Ajuste de inventário'),
        createdBy: req.authUser!.id,
      });
      res.json({ ...result.product, createdAt: result.product.createdAt.toISOString() });
    } catch (err) {
      if (err instanceof ConflictError || err instanceof ValidationError) {
        res.status(err instanceof ConflictError ? 409 : 400).json({ error: err.message });
        return;
      }
      console.error('Stock adjustment failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar estoque.' });
    }
  });

  app.get('/api/products/:id/movements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const rows = await ctx.inventory.listMovements(shop.id, id, 20);
      res.json(rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })));
    } catch (err) {
      console.error('Load stock movements failed:', err);
      res.status(500).json({ error: 'Erro ao carregar histórico.' });
    }
  });

  app.delete('/api/products/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      await ctx.products.remove(shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete product failed:', err);
      res.status(500).json({ error: 'Erro ao remover produto.' });
    }
  });

  // -------------------------------------------------------------------------
  // APPOINTMENTS (ADMIN)
  // -------------------------------------------------------------------------
  app.get('/api/appointments/availability', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const date = String(req.query['date'] || '');
      const serviceId = Number(req.query['serviceId']);
      const profRaw = req.query['professionalId'];
      const professionalId = profRaw && profRaw !== 'any' ? Number(profRaw) : null;
      const ignoreId = req.query['ignoreId'] ? Number(req.query['ignoreId']) : undefined;

      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(serviceId)) {
        res.status(400).json({ error: 'Parâmetros de disponibilidade inválidos.' });
        return;
      }
      const { slots, foundService } = await getAvailabilityOp(ctx, {
        shop,
        date,
        serviceId,
        professionalId,
        ignoreAppointmentId: ignoreId,
      });
      if (!foundService) {
        res.json({ slots: [] });
        return;
      }
      res.json({ slots, timeZone: DEFAULT_TIMEZONE, todayKey: getTodayKeyInZone(DEFAULT_TIMEZONE) });
    } catch (err) {
      console.error('Availability failed:', err);
      res.status(500).json({ error: 'Erro ao consultar horários.' });
    }
  });

  app.post('/api/appointments', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        serviceId: z.number().int().positive(),
        professionalId: z.number().int().positive().nullable().default(null),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        startMinutes: z.number().int().min(0).max(1439),
        clientName: z.string().trim().min(2).max(120),
        clientWhatsapp: z.string().trim().min(8).max(32),
        clientEmail: z.string().trim().email().optional().or(z.literal('')).nullable(),
        notes: z.string().max(500).optional().default(''),
        paymentMethod: z.enum(['pix', 'credit', 'debit', 'cash']).default('pix'),
        status: z.enum(['pending', 'confirmed']).default('confirmed'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const result = await bookAppointmentOp(ctx, {
        shop,
        serviceId: d.serviceId,
        professionalId: d.professionalId,
        date: d.date,
        startMinutes: d.startMinutes,
        clientName: d.clientName,
        clientWhatsapp: d.clientWhatsapp,
        clientEmail: d.clientEmail || null,
        notes: d.notes,
        paymentMethod: d.paymentMethod,
        source: 'admin',
        status: d.status,
        allowPast: false,
        actorUserId: req.authUser?.id ?? null,
        actorName: req.authUser?.name ?? 'Admin',
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json(result.appointment);
    } catch (err) {
      console.error('Create appointment failed:', err);
      res.status(500).json({ error: 'Erro ao criar agendamento.' });
    }
  });

  app.patch('/api/appointments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      const schema = z.object({
        status: z
          .enum([
            'pending',
            'confirmed',
            'in_progress',
            'awaiting_payment',
            'completed',
            'canceled',
            'no_show',
          ])
          .optional(),
        paymentMethod: z
          .enum(['pix', 'credit', 'debit', 'cash', 'transfer', 'voucher', 'store_credit', 'pending'])
          .optional(),
        notes: z.string().max(500).optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        startMinutes: z.number().int().min(0).max(1439).optional(),
        professionalId: z.number().int().positive().optional(),
        anticipate: z.boolean().optional().default(false),
        anticipationReason: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const result = await updateAppointmentOp(ctx, {
        shop,
        appointmentId: id,
        actorUserId: req.authUser?.id ?? null,
        patch: {
          status: d.status,
          paymentMethod: d.paymentMethod,
          notes: d.notes,
          date: d.date,
          startMinutes: d.startMinutes,
          professionalId: d.professionalId,
          anticipate: d.anticipate,
          anticipationReason: d.anticipationReason,
        },
      });
      if ('error' in result) {
        res.status(result.status).json({ error: result.error, ...('code' in result ? { code: result.code } : {}) });
        return;
      }
      if (result.isAnticipated) {
        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          action: 'appointment.anticipated_completion',
          entityType: 'appointment',
          entityId: result.appointment.id,
          details: {
            originalDate: result.appointment.originalDate,
            effectiveDate: result.appointment.effectiveDate,
            reason: result.appointment.anticipationReason,
          },
          isSandbox: shop.isSandbox,
        });
      }
      res.json(result.appointment);
    } catch (err) {
      console.error('Update appointment failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar agendamento.' });
    }
  });

  app.delete('/api/appointments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      await removeAppointmentOp(ctx, shop.id, id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete appointment failed:', err);
      res.status(500).json({ error: 'Erro ao excluir agendamento.' });
    }
  });

  // -------------------------------------------------------------------------
  // CLIENT DIAGNOSTIC ERROR LOGGING (Public, sanitized, rate-limited)
  // -------------------------------------------------------------------------
  app.post('/api/diagnostics/client-error', async (req: CorrelatedRequest, res) => {
    try {
      const ipKey = String(req.ip || req.headers['x-forwarded-for'] || 'anon').slice(0, 64);
      if (!checkDiagnosticRateLimit(ipKey, 20)) {
        res.status(204).end();
        return;
      }
      const schema = z.object({
        message: z.string().min(1).max(500),
        stack: z.string().max(2000).optional().default(''),
        route: z.string().max(200).optional().default(''),
        severity: z.enum(['warn', 'error', 'critical']).optional().default('error'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(204).end();
        return;
      }
      const safeRoute = parsed.data.route.replace(/[^\w/\-.:?=&%]/g, '').slice(0, 200);
      const safeMessage = redactStringSecrets(parsed.data.message).slice(0, 500);
      const safeStack = redactStringSecrets(parsed.data.stack).slice(0, 2000);
      await getDatabaseContext().telemetry.recordClientError({
        barbershopId: null,
        userId: null,
        severity: parsed.data.severity,
        correlationId: req.correlationId || '',
        route: safeRoute,
        message: safeMessage,
        stack: safeStack,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
      });
      logStructured({
        level: parsed.data.severity,
        category: 'http',
        correlationId: req.correlationId,
        route: safeRoute,
        message: `Erro reportado pelo cliente: ${safeMessage.slice(0, 140)}`,
        persist: parsed.data.severity === 'critical',
      });
      res.status(204).end();
    } catch {
      res.status(204).end();
    }
  });

  // -------------------------------------------------------------------------
  // CRM / CLIENTES (ADMIN, strictly tenant-isolated)
  // -------------------------------------------------------------------------
  app.get('/api/clients', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      await backfillClientsForBarbershop(shop.id);
      const page = await ctx.clients.listByShop(shop.id, { limit: 1000 });
      const list = [...page.items].sort((a, b) => a.name.localeCompare(b.name));
      res.json({ clients: list.map(serializeClient) });
    } catch (err) {
      console.error('List clients failed:', err);
      res.status(500).json({ error: 'Erro ao carregar clientes.' });
    }
  });

  app.post('/api/clients', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        name: z.string().trim().min(2, 'Informe o nome do cliente.').max(120),
        whatsapp: z.string().trim().min(8, 'Informe um WhatsApp válido.').max(32),
        email: z.string().trim().email('E-mail inválido.').max(160).optional().or(z.literal('')).nullable(),
        birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
        notes: z.string().max(1500).optional().default(''),
        preferences: z.string().max(1000).optional().default(''),
        preferredProfessionalId: z.number().int().positive().nullable().optional(),
        appointmentRemindersConsent: z.boolean().optional().default(true),
        promoConsent: z.boolean().optional().default(false),
        photoConsent: z.boolean().optional().default(false),
        consentSource: z.string().max(40).optional().default('admin'),
        status: z.enum(['active', 'inactive', 'blocked']).optional().default('active'),
        tagsJson: z.array(z.string().trim().min(1).max(32)).max(20).optional().default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }
      const d = parsed.data;
      const normPhone = normalizePhone(d.whatsapp);
      if (normPhone.length < 8) {
        res.status(400).json({ error: 'Informe um WhatsApp válido com DDD.' });
        return;
      }

      if (d.preferredProfessionalId) {
        const prof = await ctx.professionals.findById(shop.id, d.preferredProfessionalId);
        if (!prof) {
          res.status(400).json({ error: 'Profissional preferido não pertence a esta barbearia.' });
          return;
        }
      }

      const existingSamePhone = await ctx.clients.findByNormalizedPhone(shop.id, normPhone);
      const nowTs = new Date();
      const created = await ctx.clients.create({
        barbershopId: shop.id,
        name: d.name,
        whatsapp: d.whatsapp,
        normalizedPhone: normPhone,
        email: d.email || null,
        birthDate: d.birthDate || null,
        photoUrl: null,
        notes: d.notes,
        preferences: d.preferences,
        preferredProfessionalId: d.preferredProfessionalId ?? null,
        appointmentRemindersConsent: d.appointmentRemindersConsent,
        promoConsent: d.promoConsent,
        promoConsentAt: d.promoConsent ? nowTs : null,
        promoConsentSource: d.promoConsent ? d.consentSource : null,
        promoConsentBy: d.promoConsent ? (req.authUser?.id ?? null) : null,
        photoConsent: d.photoConsent,
        photoConsentAt: d.photoConsent ? nowTs : null,
        photoConsentSource: d.photoConsent ? d.consentSource : null,
        photoConsentBy: d.photoConsent ? (req.authUser?.id ?? null) : null,
        creditBalanceCents: 0,
        status: d.status,
        tagsJson: d.tagsJson,
        sharedPhoneFlag: Boolean(existingSamePhone),
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.created',
        entityType: 'client',
        entityId: created.id,
        details: { name: created.name, sharedPhoneFlag: created.sharedPhoneFlag },
        isSandbox: shop.isSandbox,
      });

      res.status(201).json(serializeClient(created));
    } catch (err) {
      if (err instanceof ConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      console.error('Create client failed:', err);
      res.status(500).json({ error: 'Erro ao cadastrar cliente.' });
    }
  });

  app.patch('/api/clients/config', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const schema = z.object({
        recurringMinVisits: z.number().int().min(2).max(20).optional(),
        recurringWindowDays: z.number().int().min(15).max(365).optional(),
        vipMinVisits: z.number().int().min(2).max(100).optional(),
        vipMinSpentCents: z.number().int().min(0).max(10_000_000).optional(),
        inactiveDays: z.number().int().min(15).max(365).optional(),
        returnSoonWindowDays: z.number().int().min(1).max(30).optional(),
        customTags: z.array(z.string().trim().min(1).max(32)).max(24).optional(),
        templates: z
          .object({
            returnReminder: z.string().trim().min(10).max(1200).optional(),
            birthday: z.string().trim().min(10).max(1200).optional(),
            availableSlot: z.string().trim().min(10).max(1200).optional(),
          })
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Configuração inválida.' });
        return;
      }
      const current = resolveCrmConfig(shop.crmConfigJson ?? DEFAULT_CRM_CONFIG);
      const next = resolveCrmConfig({
        ...current,
        ...parsed.data,
        templates: {
          ...current.templates,
          ...(parsed.data.templates || {}),
        },
      });
      await ctx.barbershops.update(shop.id, { crmConfigJson: next });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'crm.config_updated',
        entityType: 'barbershop',
        entityId: shop.id,
        isSandbox: shop.isSandbox,
      });

      res.json({ crmConfig: next });
    } catch (err) {
      console.error('Update CRM config failed:', err);
      res.status(500).json({ error: 'Erro ao salvar configurações de clientes.' });
    }
  });

  app.get('/api/clients/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Cliente inválido.' });
        return;
      }
      const client = await ctx.clients.findById(shop.id, clientId);
      if (!client) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }

      const [clientAppts, notesList, photosList, profs] = await Promise.all([
        ctx.appointments.listByClient(shop.id, clientId),
        ctx.crm.listNotes(shop.id, clientId),
        ctx.crm.listCutPhotos(shop.id, clientId),
        ctx.professionals.listByShop(shop.id),
      ]);

      clientAppts.sort((a, b) =>
        b.date === a.date ? b.startMinutes - a.startMinutes : b.date.localeCompare(a.date),
      );
      notesList.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      photosList.sort((a, b) =>
        b.takenAt === a.takenAt
          ? b.createdAt.getTime() - a.createdAt.getTime()
          : b.takenAt.localeCompare(a.takenAt),
      );

      const profMap = new Map(profs.map((p) => [p.id, p]));
      const apptMap = new Map(clientAppts.map((a) => [a.id, a]));

      res.json({
        client: serializeClient(client),
        appointments: clientAppts.map((a) => ({
          ...a,
          effectiveCompletedAt: a.effectiveCompletedAt ? a.effectiveCompletedAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
          updatedAt: a.updatedAt.toISOString(),
          professionalName: profMap.get(a.professionalId)?.name ?? 'Profissional',
          professionalPhoto: profMap.get(a.professionalId)?.photoUrl ?? null,
        })),
        notes: notesList.map((n) => ({
          ...n,
          createdAt: n.createdAt.toISOString(),
        })),
        photos: photosList.map((p) => ({
          id: p.id,
          barbershopId: p.barbershopId,
          clientId: p.clientId,
          appointmentId: p.appointmentId,
          professionalId: p.professionalId,
          professionalName: p.professionalId ? (profMap.get(p.professionalId)?.name ?? null) : null,
          serviceName: p.appointmentId ? (apptMap.get(p.appointmentId)?.serviceNameSnapshot ?? null) : null,
          imageUrl: p.imageUrl,
          hasBinaryData: Boolean(
            p.imageData || (p.imageUrl && p.imageUrl.startsWith('/api/storage/')),
          ),
          caption: p.caption,
          consentGranted: p.consentGranted,
          isPrivate: p.isPrivate,
          takenAt: p.takenAt,
          createdAt: p.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      console.error('Get client detail failed:', err);
      res.status(500).json({ error: 'Erro ao carregar perfil do cliente.' });
    }
  });

  app.patch('/api/clients/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Cliente inválido.' });
        return;
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120).optional(),
        whatsapp: z.string().trim().min(8).max(32).optional(),
        email: z.string().trim().email('E-mail inválido.').max(160).optional().or(z.literal('')).nullable(),
        birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
        notes: z.string().max(1500).optional(),
        preferences: z.string().max(1000).optional(),
        preferredProfessionalId: z.number().int().positive().nullable().optional(),
        appointmentRemindersConsent: z.boolean().optional(),
        promoConsent: z.boolean().optional(),
        photoConsent: z.boolean().optional(),
        consentSource: z.string().max(40).optional().default('admin'),
        status: z.enum(['active', 'inactive', 'blocked']).optional(),
        tagsJson: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
        sharedPhoneFlag: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
        return;
      }

      const existing = await ctx.clients.findById(shop.id, clientId);
      if (!existing) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }

      const d = parsed.data;
      if (d.preferredProfessionalId) {
        const prof = await ctx.professionals.findById(shop.id, d.preferredProfessionalId);
        if (!prof) {
          res.status(400).json({ error: 'Profissional inválido.' });
          return;
        }
      }

      const nextWhatsapp = d.whatsapp ?? existing.whatsapp;
      const nowTs = new Date();
      const promoChanged = d.promoConsent !== undefined && d.promoConsent !== existing.promoConsent;
      const photoChanged = d.photoConsent !== undefined && d.photoConsent !== existing.photoConsent;
      const updated = await ctx.clients.update(shop.id, clientId, {
        name: d.name ?? existing.name,
        whatsapp: nextWhatsapp,
        normalizedPhone: normalizePhone(nextWhatsapp) || existing.normalizedPhone,
        email: d.email !== undefined ? (d.email || null) : existing.email,
        birthDate: d.birthDate !== undefined ? (d.birthDate || null) : existing.birthDate,
        notes: d.notes ?? existing.notes,
        preferences: d.preferences ?? existing.preferences,
        preferredProfessionalId:
          d.preferredProfessionalId !== undefined
            ? d.preferredProfessionalId
            : existing.preferredProfessionalId,
        appointmentRemindersConsent:
          d.appointmentRemindersConsent ?? existing.appointmentRemindersConsent,
        promoConsent: d.promoConsent ?? existing.promoConsent,
        promoConsentAt: promoChanged ? nowTs : existing.promoConsentAt,
        promoConsentSource: promoChanged ? d.consentSource : existing.promoConsentSource,
        promoConsentBy: promoChanged ? (req.authUser?.id ?? null) : existing.promoConsentBy,
        photoConsent: d.photoConsent ?? existing.photoConsent,
        photoConsentAt: photoChanged ? nowTs : existing.photoConsentAt,
        photoConsentSource: photoChanged ? d.consentSource : existing.photoConsentSource,
        photoConsentBy: photoChanged ? (req.authUser?.id ?? null) : existing.photoConsentBy,
        status: d.status ?? existing.status,
        tagsJson: d.tagsJson ?? existing.tagsJson,
        sharedPhoneFlag: d.sharedPhoneFlag ?? existing.sharedPhoneFlag,
      });

      if (!updated) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.updated',
        entityType: 'client',
        entityId: updated.id,
        details: { fields: Object.keys(d) },
        isSandbox: shop.isSandbox,
      });

      res.json(serializeClient(updated));
    } catch (err) {
      if (err instanceof ConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      console.error('Update client failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar cliente.' });
    }
  });

  app.delete('/api/clients/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'Cliente inválido.' });
        return;
      }
      const existing = await ctx.clients.findById(shop.id, clientId);
      if (!existing) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }
      await ctx.clients.remove(shop.id, clientId);

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.deleted',
        entityType: 'client',
        entityId: clientId,
        isSandbox: shop.isSandbox,
      });

      res.json({ ok: true });
    } catch (err) {
      console.error('Delete client failed:', err);
      res.status(500).json({ error: 'Erro ao remover cliente.' });
    }
  });

  app.post('/api/clients/:id/notes', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      const schema = z.object({
        content: z.string().trim().min(2, 'Escreva uma observação.').max(1000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: parsed.success ? 'Cliente inválido.' : parsed.error.issues[0]?.message });
        return;
      }
      const client = await ctx.clients.findById(shop.id, clientId);
      if (!client) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }
      const note = await ctx.crm.addNote({
        barbershopId: shop.id,
        clientId,
        userId: req.authUser?.id && req.authUser.id > 0 ? req.authUser.id : null,
        authorName: req.authUser?.name || 'Equipe',
        content: parsed.data.content,
      });

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.note_added',
        entityType: 'client',
        entityId: clientId,
        isSandbox: shop.isSandbox,
      });

      res.status(201).json({ ...note, createdAt: note.createdAt.toISOString() });
    } catch (err) {
      console.error('Add client note failed:', err);
      res.status(500).json({ error: 'Erro ao salvar observação.' });
    }
  });

  app.post(
    '/api/clients/:id/photos',
    express.json({ limit: '2mb' }),
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const ctx = getDatabaseContext();
        const shop = await resolveTenant(req, res, true);
        if (!shop) return;
        const clientId = Number(req.params['id']);
        const schema = z.object({
          imageUrl: z.string().max(500).optional().nullable(),
          imageBase64: z.string().max(1_500_000).optional().nullable(),
          imageMimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional().nullable(),
          caption: z.string().trim().max(300).optional().default(''),
          professionalId: z.number().int().positive().optional().nullable(),
          appointmentId: z.number().int().positive().optional().nullable(),
          takenAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          consentGranted: z.literal(true, {
            message: 'Confirme o consentimento do cliente para armazenar a foto do corte.',
          }),
          isPrivate: z.boolean().optional().default(true),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success || !Number.isInteger(clientId) || clientId <= 0) {
          res.status(400).json({
            error: parsed.success ? 'Cliente inválido.' : parsed.error.issues[0]?.message || 'Dados inválidos.',
          });
          return;
        }
        const client = await ctx.clients.findById(shop.id, clientId);
        if (!client) {
          res.status(404).json({ error: 'Cliente não encontrado.' });
          return;
        }

        const d = parsed.data;
        let finalImageUrl: string | null = d.imageUrl ? safeOptionalUrl(d.imageUrl) : null;
        let mime: string | null = null;
        let storedViaProvider = false;

        if (d.imageBase64 && d.imageMimeType) {
          const stripped = d.imageBase64.replace(/^data:image\/(jpeg|png|webp);base64,/, '');
          const approxBytes = Math.floor((stripped.length * 3) / 4);
          if (approxBytes <= 0 || approxBytes > 1_050_000 || !/^[A-Za-z0-9+/=]+$/.test(stripped)) {
            res.status(400).json({ error: 'Imagem inválida ou maior que 1 MB após compressão.' });
            return;
          }
          // Always offload binary image payloads out of Firestore/DB documents into the StorageProvider.
          const stored = await resolveStorageProvider().saveBase64Image({
            barbershopId: shop.id,
            folder: 'cut_photos',
            entityId: `c${clientId}-${Date.now()}`,
            dataUriOrBase64: d.imageBase64,
            mimeType: d.imageMimeType,
            consentGranted: true,
            isPrivate: d.isPrivate,
          });
          finalImageUrl = stored.publicUrl;
          mime = stored.mimeType;
          storedViaProvider = true;
        }

        if (!finalImageUrl) {
          res.status(400).json({ error: 'Envie uma foto válida ou informe uma URL segura.' });
          return;
        }

        const photo = await ctx.crm.addCutPhoto({
          barbershopId: shop.id,
          clientId,
          appointmentId: d.appointmentId ?? null,
          professionalId: d.professionalId ?? null,
          imageUrl: finalImageUrl,
          imageData: null,
          imageMimeType: mime,
          caption: d.caption,
          consentGranted: true,
          isPrivate: d.isPrivate,
          takenAt: d.takenAt || toDateKey(new Date()),
        });

        await recordAudit({
          barbershopId: shop.id,
          userId: req.authUser?.id,
          action: 'client.photo_added',
          entityType: 'client_cut_photo',
          entityId: photo.id,
          details: { clientId, isPrivate: photo.isPrivate, offloaded: storedViaProvider },
          isSandbox: shop.isSandbox,
        });

        res.status(201).json({
          id: photo.id,
          barbershopId: photo.barbershopId,
          clientId: photo.clientId,
          appointmentId: photo.appointmentId,
          professionalId: photo.professionalId,
          imageUrl: photo.imageUrl,
          caption: photo.caption,
          consentGranted: photo.consentGranted,
          isPrivate: photo.isPrivate,
          takenAt: photo.takenAt,
          hasBinaryData: storedViaProvider,
          createdAt: photo.createdAt.toISOString(),
        });
      } catch (err) {
        if (err instanceof ValidationError) {
          res.status(400).json({ error: err.message });
          return;
        }
        console.error('Upload client photo failed:', err);
        res.status(500).json({ error: 'Erro ao salvar foto do corte.' });
      }
    },
  );

  app.get('/api/clients/:id/photos/:photoId/file', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, false);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      const photoId = Number(req.params['photoId']);
      if (!Number.isInteger(clientId) || !Number.isInteger(photoId)) {
        res.status(400).end();
        return;
      }
      const photo = await ctx.crm.findCutPhoto(shop.id, photoId);
      if (!photo || photo.clientId !== clientId) {
        res.status(404).end();
        return;
      }
      if (photo.imageUrl && photo.imageUrl.startsWith('/api/storage/')) {
        const match = /^\/api\/storage\/(?:private|public)\/(shop_\d+\/(?:clients|cut_photos)\/[a-zA-Z0-9._-]+)$/.exec(
          photo.imageUrl,
        );
        if (!match || !match[1].startsWith(`shop_${shop.id}/`)) {
          res.status(403).end();
          return;
        }
        const buf = await resolveStorageProvider().readObject(match[1]);
        if (!buf) {
          res.status(404).end();
          return;
        }
        const ext = path.extname(match[1]).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        res.setHeader('Content-Type', mime);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.send(buf);
        return;
      }
      if (!photo.imageData) {
        res.status(404).end();
        return;
      }
      const allowedMime =
        photo.imageMimeType === 'image/png' || photo.imageMimeType === 'image/webp'
          ? photo.imageMimeType
          : 'image/jpeg';
      const buf = Buffer.from(photo.imageData, 'base64');
      res.setHeader('Content-Type', allowedMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(buf);
    } catch (err) {
      console.error('Serve client photo failed:', err);
      res.status(500).end();
    }
  });

  app.delete('/api/clients/:id/photos/:photoId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const shop = await resolveTenant(req, res, true);
      if (!shop) return;
      const clientId = Number(req.params['id']);
      const photoId = Number(req.params['photoId']);
      if (!Number.isInteger(clientId) || !Number.isInteger(photoId)) {
        res.status(400).json({ error: 'Identificador inválido.' });
        return;
      }
      const existing = await ctx.crm.findCutPhoto(shop.id, photoId);
      if (existing && existing.clientId === clientId) {
        if (existing.imageUrl && existing.imageUrl.startsWith('/api/storage/')) {
          const match = /^\/api\/storage\/(?:private|public)\/(shop_\d+\/(?:clients|cut_photos)\/[a-zA-Z0-9._-]+)$/.exec(
            existing.imageUrl,
          );
          if (match && match[1].startsWith(`shop_${shop.id}/`)) {
            await resolveStorageProvider().deleteObject(match[1]).catch(() => false);
          }
        }
        await ctx.crm.deleteCutPhoto(shop.id, photoId);
      }
      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id,
        action: 'client.photo_deleted',
        entityType: 'client_cut_photo',
        entityId: photoId,
        isSandbox: shop.isSandbox,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete client photo failed:', err);
      res.status(500).json({ error: 'Erro ao remover foto.' });
    }
  });

  // -------------------------------------------------------------------------
  // PUBLIC BOOKING ROUTES (No auth required)
  // -------------------------------------------------------------------------
  app.get('/api/public/:slug', async (req, res) => {
    try {
      const ctx = getDatabaseContext();
      const slug = slugify(String(req.params['slug'] || ''));
      if (!slug) {
        res.status(404).json({ error: 'Estabelecimento não encontrado.' });
        return;
      }
      if (slug === DEMO_SLUG) {
        await ensureDemoTenant();
      }
      const shop = await ctx.barbershops.findBySlug(slug);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Esta página de agendamento não está disponível.' });
        return;
      }
      const [profs, svcs, prods] = await Promise.all([
        ctx.professionals.listByShop(shop.id, true),
        ctx.services.listByShop(shop.id, true),
        shop.showProducts ? ctx.products.listByShop(shop.id, true) : Promise.resolve([]),
      ]);

      profs.sort((a, b) => a.id - b.id);
      svcs.sort((a, b) => a.id - b.id);
      const publicProds = prods.filter((p) => p.showOnPublic).sort((a, b) => a.id - b.id);

      const blocked = isSubscriptionBlocked({
        isDemo: shop.isDemo,
        subscriptionStatus: shop.subscriptionStatus as 'active',
        subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
      });

      res.json({
        barbershop: {
          id: shop.id,
          name: shop.name,
          slug: shop.slug,
          description: shop.description,
          logoUrl: shop.logoUrl,
          coverUrl: shop.coverUrl,
          galleryJson: shop.galleryJson,
          accentColor: shop.accentColor,
          themeStyle: shop.themeStyle,
          phone: shop.phone,
          whatsapp: shop.whatsapp,
          email: shop.email,
          instagram: shop.instagram,
          address: shop.address,
          city: shop.city,
          state: shop.state,
          businessHoursJson: shop.businessHoursJson,
          showProducts: shop.showProducts,
          isDemo: shop.isDemo,
          acceptingBookings: !blocked,
        },
        professionals: profs.map((p) => ({
          id: p.id,
          barbershopId: p.barbershopId,
          name: p.name,
          displayName: p.displayName,
          specialty: p.specialty,
          bio: p.bio,
          photoUrl: p.photoUrl,
          workHoursJson: p.workHoursJson,
          isActive: p.isActive,
        })),
        services: svcs,
        products: publicProds,
      });
    } catch (err) {
      console.error('Public profile failed:', err);
      res.status(500).json({ error: 'Erro ao carregar página da barbearia.' });
    }
  });

  app.get('/api/public/:slug/availability', async (req, res) => {
    try {
      const ctx = getDatabaseContext();
      const slug = slugify(String(req.params['slug'] || ''));
      const date = String(req.query['date'] || '');
      const serviceId = Number(req.query['serviceId']);
      const profRaw = req.query['professionalId'];
      const professionalId = profRaw && profRaw !== 'any' ? Number(profRaw) : null;

      if (!slug || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(serviceId)) {
        res.status(400).json({ error: 'Parâmetros inválidos.' });
        return;
      }
      const shop = await ctx.barbershops.findBySlug(slug);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const { slots, foundService } = await getAvailabilityOp(ctx, {
        shop,
        date,
        serviceId,
        professionalId,
      });
      if (!foundService) {
        res.json({ slots: [] });
        return;
      }
      res.json({ slots, timeZone: DEFAULT_TIMEZONE, todayKey: getTodayKeyInZone(DEFAULT_TIMEZONE) });
    } catch (err) {
      console.error('Public availability failed:', err);
      res.status(500).json({ error: 'Erro ao consultar disponibilidade.' });
    }
  });

  app.get('/api/public/:slug/next-available', async (req, res) => {
    try {
      const ctx = getDatabaseContext();
      const slug = slugify(String(req.params['slug'] || ''));
      const serviceId = Number(req.query['serviceId']);
      const profRaw = req.query['professionalId'];
      const professionalId = profRaw && profRaw !== 'any' ? Number(profRaw) : null;

      if (!slug || !Number.isInteger(serviceId)) {
        res.status(400).json({ error: 'Parâmetros inválidos.' });
        return;
      }
      const shop = await ctx.barbershops.findBySlug(slug);
      if (!shop || (!shop.isPublished && !shop.isDemo)) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const { next, todayKey } = await getNextAvailableOp(ctx, {
        shop,
        serviceId,
        professionalId,
      });
      res.json({ next, timeZone: DEFAULT_TIMEZONE, todayKey });
    } catch (err) {
      console.error('Public next-available failed:', err);
      res.status(500).json({ error: 'Erro ao buscar próximo horário disponível.' });
    }
  });

  app.post(
    '/api/public/:slug/appointments',
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.publicBooking),
    async (req, res) => {
      try {
        const ctx = getDatabaseContext();
        const slug = slugify(String(req.params['slug'] || ''));
        const shop = await ctx.barbershops.findBySlug(slug);
        if (!shop || (!shop.isPublished && !shop.isDemo)) {
          res.status(404).json({ error: 'Estabelecimento não encontrado.' });
          return;
        }
        if (
          isSubscriptionBlocked({
            isDemo: shop.isDemo,
            subscriptionStatus: shop.subscriptionStatus as 'active',
            subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
          })
        ) {
          res.status(403).json({
            error: 'Este estabelecimento está temporariamente indisponível para agendamentos.',
          });
          return;
        }

        const schema = z.object({
          serviceId: z.number().int().positive(),
          professionalId: z.number().int().positive().nullable().default(null),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          startMinutes: z.number().int().min(0).max(1439),
          clientName: z.string().trim().min(2, 'Informe seu nome.').max(120),
          clientWhatsapp: z.string().trim().min(10, 'Informe um WhatsApp válido com DDD.').max(32),
          clientEmail: z.string().trim().email('E-mail inválido.').optional().or(z.literal('')).nullable(),
          notes: z.string().max(400).optional().default(''),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Verifique os dados informados.' });
          return;
        }
        const d = parsed.data;
        const result = await bookAppointmentOp(ctx, {
          shop,
          serviceId: d.serviceId,
          professionalId: d.professionalId,
          date: d.date,
          startMinutes: d.startMinutes,
          clientName: d.clientName,
          clientWhatsapp: d.clientWhatsapp,
          clientEmail: d.clientEmail || null,
          notes: d.notes,
          source: 'public',
          status: 'pending',
          allowPast: false,
        });
        if ('error' in result) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        const a = result.appointment;
        res.status(201).json({
          ticket: {
            code: a.code,
            barbershopName: shop.name,
            barbershopAddress: [shop.address, shop.city, shop.state].filter(Boolean).join(' — '),
            barbershopWhatsapp: shop.whatsapp,
            serviceName: a.serviceNameSnapshot,
            professionalName: a.professionalName,
            date: a.date,
            startMinutes: a.startMinutes,
            endMinutes: a.endMinutes,
            priceCents: a.priceCentsSnapshot,
            clientName: a.clientName,
            status: a.status,
          },
        });
      } catch (err) {
        console.error('Public booking failed:', err);
        res.status(500).json({ error: 'Não foi possível concluir a reserva agora.' });
      }
    },
  );

  app.post('/api/public/support', async (req, res) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(160),
        subject: z.string().trim().min(3).max(160),
        message: z.string().trim().min(10).max(2000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Preencha todos os campos.' });
        return;
      }
      const ticket = await getDatabaseContext().support.createTicket({
        ...parsed.data,
        status: 'open',
      });
      res.status(201).json({ ok: true, id: ticket.id });
    } catch (err) {
      console.error('Support ticket failed:', err);
      res.status(500).json({ error: 'Não foi possível enviar sua mensagem.' });
    }
  });

  // -------------------------------------------------------------------------
  // SUBSCRIPTIONS & MERCADO PAGO (AUD-14 HARDENED)
  // -------------------------------------------------------------------------
  app.post(
    '/api/subscription/checkout',
    requireAuth,
    createRateLimitMiddleware(RATE_LIMIT_POLICIES.checkout),
    async (req: AuthRequest, res) => {
      try {
        const ctx = getDatabaseContext();
        const shop = await resolveTenant(req, res, false);
        if (!shop) return;
        const schema = z.object({ plan: z.enum(['monthly', 'annual']) });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Plano inválido.' });
          return;
        }
        const appBaseUrl = `${req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
        const result = await createSubscriptionCheckoutOp(ctx, {
          shop,
          userEmail: req.authUser!.email,
          plan: parsed.data.plan,
          appBaseUrl,
          correlationId: req.correlationId,
        });
        if ('error' in result) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.status(result.status).json(result.body);
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'integration',
          correlationId: req.correlationId,
          route: '/api/subscription/checkout',
          method: 'POST',
          message: `Erro no checkout: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
          persist: true,
        });
        res.status(500).json({ error: 'Erro ao iniciar assinatura.' });
      }
    },
  );

  app.post('/api/webhooks/mercadopago', async (req: CorrelatedRequest, res) => {
    try {
      const cfg = getEnvConfig();
      const mpToken = cfg.mercadoPago.accessToken;
      const webhookSecret = cfg.mercadoPago.webhookSecret;

      const dataId = String(
        (req.body as { data?: { id?: string } })?.data?.id || req.query['data.id'] || '',
      ).trim();

      // Fail closed in production if webhook secret is absent
      if (cfg.isProduction && !webhookSecret) {
        logStructured({
          level: 'critical',
          category: 'webhook',
          correlationId: req.correlationId,
          route: '/api/webhooks/mercadopago',
          method: 'POST',
          statusCode: 503,
          message: 'Webhook Mercado Pago bloqueado em produção: MERCADOPAGO_WEBHOOK_SECRET ausente',
          persist: true,
        });
        res.status(503).json({ error: 'Webhook signature secret not configured.' });
        return;
      }

      if (webhookSecret) {
        const sigCheck = verifyMercadoPagoSignature({
          signatureHeader: String(req.headers['x-signature'] || ''),
          requestId: String(req.headers['x-request-id'] || ''),
          dataId,
          webhookSecret,
          toleranceSeconds: cfg.mercadoPago.webhookToleranceSeconds,
        });
        if (!sigCheck.valid) {
          logStructured({
            level: 'warn',
            category: 'webhook',
            correlationId: req.correlationId,
            route: '/api/webhooks/mercadopago',
            method: 'POST',
            statusCode: 401,
            message: `Assinatura do webhook Mercado Pago rejeitada (${sigCheck.reason})`,
            details: { reason: sigCheck.reason, dataId },
            persist: true,
          });
          res.status(401).json({ error: 'Assinatura do webhook inválida ou expirada.' });
          return;
        }
      }

      if (!mpToken || !/^\d+$/.test(dataId)) {
        res.status(200).json({ received: true, processed: false });
        return;
      }

      // Fetch authoritative status directly from Mercado Pago
      const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${dataId}`, {
        headers: { Authorization: `Bearer ${mpToken}` },
      });
      if (!mpRes.ok) {
        logStructured({
          level: 'warn',
          category: 'webhook',
          correlationId: req.correlationId,
          route: '/api/webhooks/mercadopago',
          message: `Consulta ao pagamento ${dataId} no Mercado Pago falhou (HTTP ${mpRes.status})`,
          persist: true,
        });
        res.status(200).json({ received: true, processed: false });
        return;
      }

      const mpPayment = (await mpRes.json()) as {
        id: number;
        status: string;
        currency_id?: string;
        collector_id?: number | string;
        payment_type_id?: string;
        external_reference?: string;
        transaction_amount?: number;
      };

      const { processed } = await processMercadoPagoWebhookOp(getDatabaseContext(), {
        mpPayment,
        correlationId: req.correlationId,
      });

      res.status(200).json({ received: true, processed });
    } catch (err) {
      logStructured({
        level: 'error',
        category: 'webhook',
        correlationId: req.correlationId,
        route: '/api/webhooks/mercadopago',
        method: 'POST',
        message: `Erro ao processar webhook Mercado Pago: ${err instanceof Error ? err.message : 'erro desconhecido'}`,
        persist: true,
      });
      res.status(500).json({ error: 'Webhook processing error.' });
    }
  });

  app.get('/api/superadmin/overview', requireSuperadmin, async (_req, res) => {
    try {
      const ctx = getDatabaseContext();
      await ensureDemoTenant();
      const [shopsPage, tickets] = await Promise.all([
        ctx.barbershops.listAll({ limit: 200 }),
        ctx.support.listTickets(25),
      ]);
      const shops = [...shopsPage.items].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );

      const ownerIds = [...new Set(shops.map((s) => s.ownerId).filter((id) => id > 0))];
      const ownerResults = await Promise.all(ownerIds.map((id) => ctx.users.findById(id)));
      const userMap = new Map(
        ownerResults.filter((u): u is NonNullable<typeof u> => Boolean(u)).map((u) => [u.id, u]),
      );

      const topShopsForStats = shops.slice(0, 50);
      const [perShopStats, perShopLogs] = await Promise.all([
        Promise.all(
          topShopsForStats.map(async (s) => {
            const [apptPage, profs] = await Promise.all([
              ctx.appointments.listByShop(s.id, { limit: 1000 }),
              ctx.professionals.listByShop(s.id),
            ]);
            const completedRev = apptPage.items
              .filter((a) => a.status === 'completed')
              .reduce((acc, a) => acc + a.priceCentsSnapshot, 0);
            return {
              shopId: s.id,
              appointmentCount: apptPage.items.length,
              professionalCount: profs.length,
              completedRevenueCents: completedRev,
            };
          }),
        ),
        Promise.all(
          shops.slice(0, 10).map((s) => ctx.audit.listByShop(s.id, { limit: 5 })),
        ),
      ]);

      const statsMap = new Map(perShopStats.map((st) => [st.shopId, st]));
      const recentLogs = perShopLogs
        .flat()
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 30);

      const rows = shops.map((s) => {
        const owner = userMap.get(s.ownerId);
        const st = statsMap.get(s.id);
        return {
          id: s.id,
          name: s.name,
          slug: s.slug,
          ownerName: owner?.name ?? 'Proprietário',
          ownerEmail: owner?.email ?? '',
          city: s.city,
          state: s.state,
          plan: s.plan,
          subscriptionStatus: s.subscriptionStatus,
          subscriptionExpiresAt: s.subscriptionExpiresAt.toISOString(),
          createdAt: s.createdAt.toISOString(),
          isDemo: s.isDemo,
          isPublished: s.isPublished,
          appointmentCount: st?.appointmentCount ?? 0,
          professionalCount: st?.professionalCount ?? 0,
          completedRevenueCents: st?.completedRevenueCents ?? 0,
        };
      });

      res.json({
        barbershops: rows,
        supportTickets: tickets.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
        auditLogs: recentLogs.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
      });
    } catch (err) {
      console.error('Superadmin overview failed:', err);
      res.status(500).json({ error: 'Erro ao carregar indicadores globais.' });
    }
  });

  app.get('/api/superadmin/barbershops/:id', requireSuperadmin, async (req, res) => {
    try {
      const ctx = getDatabaseContext();
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID inválido.' });
        return;
      }
      const shop = await ctx.barbershops.findById(id);
      if (!shop) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const [owner, allPayments] = await Promise.all([
        ctx.users.findById(shop.ownerId),
        ctx.subscriptions.listPaymentsByShop(shop.id),
      ]);
      const payments = [...allPayments]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 12);

      res.json({
        barbershop: {
          ...shop,
          sandboxLastResetAt: shop.sandboxLastResetAt ? shop.sandboxLastResetAt.toISOString() : null,
          subscriptionExpiresAt: shop.subscriptionExpiresAt.toISOString(),
          createdAt: shop.createdAt.toISOString(),
          updatedAt: shop.updatedAt.toISOString(),
        },
        owner: owner
          ? { name: owner.name, email: owner.email, emailVerified: owner.emailVerified }
          : null,
        payments: payments.map((p) => ({
          id: p.id,
          plan: p.plan,
          amountCents: p.amountCents,
          status: p.status,
          paymentMethod: p.paymentMethod,
          createdAt: p.createdAt.toISOString(),
          paidAt: p.paidAt ? p.paidAt.toISOString() : null,
        })),
      });
    } catch (err) {
      console.error('Superadmin detail failed:', err);
      res.status(500).json({ error: 'Erro ao consultar estabelecimento.' });
    }
  });

  app.patch('/api/superadmin/barbershops/:id', requireSuperadmin, async (req: AuthRequest, res) => {
    try {
      const ctx = getDatabaseContext();
      const id = Number(req.params['id']);
      const schema = z.object({
        subscriptionStatus: z
          .enum(['active', 'trialing', 'pending', 'past_due', 'expired', 'canceled'])
          .optional(),
        plan: z.enum(['trial', 'monthly', 'annual']).optional(),
        isPublished: z.boolean().optional(),
        extendDays: z.number().int().min(1).max(365).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success || !Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Dados inválidos.' });
        return;
      }
      const shop = await ctx.barbershops.findById(id);
      if (!shop) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }
      const d = parsed.data;
      const nextExpires = d.extendDays
        ? new Date(
            Math.max(Date.now(), shop.subscriptionExpiresAt.getTime()) + d.extendDays * 86400000,
          )
        : shop.subscriptionExpiresAt;

      const updated = await ctx.barbershops.update(id, {
        subscriptionStatus: d.subscriptionStatus ?? shop.subscriptionStatus,
        plan: d.plan ?? shop.plan,
        isPublished: d.isPublished ?? shop.isPublished,
        subscriptionExpiresAt: nextExpires,
      });

      if (!updated) {
        res.status(404).json({ error: 'Barbearia não encontrada.' });
        return;
      }

      await recordAudit({
        barbershopId: shop.id,
        userId: req.authUser?.id ?? null,
        action: 'superadmin_updated_tenant',
        entityType: 'barbershop',
        entityId: shop.id,
        details: d,
      });

      res.json({
        ...updated,
        sandboxLastResetAt: updated.sandboxLastResetAt ? updated.sandboxLastResetAt.toISOString() : null,
        subscriptionExpiresAt: updated.subscriptionExpiresAt.toISOString(),
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      });
    } catch (err) {
      console.error('Superadmin update failed:', err);
      res.status(500).json({ error: 'Erro ao atualizar estabelecimento.' });
    }
  });

  // -------------------------------------------------------------------------
  // SECURE STORAGE SERVING (IBARBEAR 4.0 FIREBASE EDITION — OFFLOADED IMAGES)
  // -------------------------------------------------------------------------
  app.get('/api/storage/public/:shopSeg/:folder/:file', async (req, res) => {
    const { shopSeg, folder, file } = req.params;
    const allowedFolders = new Set(['logos', 'covers', 'products', 'professionals']);
    if (!/^shop_\d+$/.test(shopSeg) || !allowedFolders.has(folder) || !/^[a-zA-Z0-9._-]+$/.test(file)) {
      res.status(400).json({ error: 'Caminho de arquivo inválido.' });
      return;
    }
    const buf = await resolveStorageProvider().readObject(`${shopSeg}/${folder}/${file}`);
    if (!buf) {
      res.status(404).json({ error: 'Arquivo não encontrado.' });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const mime =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.svg' ? 'image/svg+xml' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  });

  app.get('/api/storage/private/:shopSeg/:folder/:file', requireAuth, async (req: AuthRequest, res) => {
    try {
      const shop = await resolveTenant(req, res);
      if (!shop) return;
      const { shopSeg, folder, file } = req.params;
      if (shopSeg !== `shop_${shop.id}` || !/^(clients|cut_photos)$/.test(folder) || !/^[a-zA-Z0-9._-]+$/.test(file)) {
        res.status(403).json({ error: 'Acesso negado ao arquivo privado.' });
        return;
      }
      const buf = await resolveStorageProvider().readObject(`${shopSeg}/${folder}/${file}`);
      if (!buf) {
        res.status(404).json({ error: 'Arquivo não encontrado.' });
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buf);
    } catch {
      if (!res.headersSent) {
        res.status(403).json({ error: 'Acesso negado.' });
      }
    }
  });

  // -------------------------------------------------------------------------
  // FINANCIAL ERP ROUTES (IBARBEAR 3.1 / 3.2)
  // -------------------------------------------------------------------------
  registerFinanceRoutes(app, { requireAuth, resolveTenant, recordAudit });
  registerStudio32Routes(app, { requireAuth, resolveTenant, recordAudit, loadWorkspace });

  // Explicit JSON 404 for unknown API endpoints (never fall back to SPA HTML)
  app.all(/^\/api(?:\/|$)/, (_req, res) => {
    res.status(404).json({ error: 'Endpoint de API não encontrado.' });
  });

  // -------------------------------------------------------------------------
  // VITE / STATIC SPA SERVING
  // -------------------------------------------------------------------------
  if (attachVite) {
    if (serveStaticMode) {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir, { index: false }));
      app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
        const indexPath = path.join(distDir, 'index.html');
        if (!fs.existsSync(indexPath)) {
          res.status(503).send('Aplicação em preparação (artefatos estáticos ausentes).');
          return;
        }
        res.sendFile(indexPath);
      });
    } else {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'custom',
        plugins: [
          {
            name: 'korte-disable-vite-client-ws',
            enforce: 'post',
            transform(code, id) {
              const cleanId = id.split('?')[0].replace(/\\/g, '/');
              if (!cleanId.endsWith('/vite/dist/client/client.mjs')) return;
              const next = code.replace(
                /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/,
                'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });',
              );
              if (next !== code) {
                return { code: next, map: null };
              }
            },
          },
        ],
      });
      app.use(vite.middlewares);
      app.use(/^(?!\/api(?:\/|$)).*/, async (req, res, next) => {
        try {
          const url = req.originalUrl;
          const template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
          const html = await vite.transformIndexHtml(url, template);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
        } catch (e) {
          vite.ssrFixStacktrace(e as Error);
          next(e);
        }
      });
    }
  }

  if (shouldListen) {
    logStartupStage('info', 'express_initialized', {
      elapsedMs: Date.now() - startedAtMs,
    });
    startHttpServer(app, {
      port: resolveListenPort(),
      host: '0.0.0.0',
      startedAtMs,
      appDisplayVersion: startupCfg.appDisplayVersion,
      appEnv: startupCfg.appEnv,
    });
  }

  return app;
}

let activeHttpServer: http.Server | null = null;

export function startHttpServer(
  app: Express,
  options?: {
    port?: number;
    host?: string;
    startedAtMs?: number;
    appDisplayVersion?: string;
    appEnv?: string;
  },
): http.Server {
  if (activeHttpServer?.listening) {
    logStartupStage('warn', 'listen_skipped_already_listening', {
      port: options?.port ?? resolveListenPort(),
    });
    return activeHttpServer;
  }

  const startedAtMs = options?.startedAtMs ?? Date.now();
  const listenPort = options?.port ?? resolveListenPort();
  const host = options?.host ?? '0.0.0.0';
  const elapsedToListenMs = Date.now() - startedAtMs;

  logStartupStage('info', 'listen_invoked', {
    host,
    port: listenPort,
    elapsedToListenMs,
  });

  const server = app.listen(listenPort, host, () => {
    logStartupStage('info', 'server_started', {
      host,
      port: listenPort,
      appEnv: options?.appEnv ?? getEnvConfig().appEnv,
      appDisplayVersion: options?.appDisplayVersion ?? getEnvConfig().appDisplayVersion,
      elapsedToListeningMs: Date.now() - startedAtMs,
    });
  });

  server.on('error', (err) => {
    logStartupStage('critical', 'startup_error', {
      host,
      port: listenPort,
      error: redactStringSecrets(err instanceof Error ? err.message : String(err)),
    });
  });

  server.once('close', () => {
    if (activeHttpServer === server) {
      activeHttpServer = null;
    }
  });

  activeHttpServer = server;
  return server;
}
