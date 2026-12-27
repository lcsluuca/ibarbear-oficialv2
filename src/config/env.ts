import crypto from 'node:crypto';
import { z } from 'zod';

export type AppEnvironment = 'development' | 'test' | 'homologation' | 'production';
export type DatabaseProviderName = 'postgres' | 'firestore';
export type StorageProviderName = 'local' | 'external' | 'firebase';

export const APP_VERSION = '4.0.0-beta.5';
export const APP_DISPLAY_VERSION = `iBarbear Studio ${APP_VERSION} (Firebase Edition)`;

const rawEnvSchema = z.object({
  NODE_ENV: z.string().optional().default('development'),
  APP_ENV: z.string().optional(),
  PORT: z.coerce.number().int().positive().optional().default(3000),
  APP_URL: z.string().optional().default(''),

  // PostgreSQL / Cloud SQL
  SQL_HOST: z.string().optional().default(''),
  SQL_PORT: z.coerce.number().int().positive().optional().default(5432),
  SQL_DB_NAME: z.string().optional().default(''),
  SQL_USER: z.string().optional().default(''),
  SQL_PASSWORD: z.string().optional().default(''),
  SQL_ADMIN_USER: z.string().optional().default(''),
  SQL_ADMIN_PASSWORD: z.string().optional().default(''),
  SQL_SSL: z.string().optional().default('false'),
  SQL_SSL_REJECT_UNAUTHORIZED: z.string().optional().default('true'),

  // Sessions & Secrets
  SESSION_SIGNING_SECRET: z.string().optional().default(''),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(60 * 60 * 24 * 30).optional().default(60 * 60 * 24 * 7),
  SUPERADMIN_SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(60 * 60 * 24).optional().default(60 * 60 * 4),
  ADMIN_MFA_ENCRYPTION_KEY: z.string().optional().default(''),
  STRICT_ENV_VALIDATION: z.string().optional().default('false'),

  // Superadmin
  SUPERADMIN_PASSCODE: z.string().optional().default(''),
  SUPERADMIN_ALLOW_PUBLIC_CLAIM: z.string().optional().default(''),
  PRIMARY_ADMIN_EMAIL: z.string().optional().default('lchonesty0@gmail.com'),

  // Email / SMTP
  EMAIL_PROVIDER: z.enum(['auto', 'smtp', 'sandbox']).optional().default('auto'),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().positive().optional().default(587),
  SMTP_SECURE: z.string().optional().default('false'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASSWORD: z.string().optional().default(''),
  SMTP_FROM_NAME: z.string().optional().default('IBarbear Studio'),
  SMTP_FROM_EMAIL: z.string().optional().default(''),

  // Mercado Pago
  MERCADOPAGO_ACCESS_TOKEN: z.string().optional().default(''),
  MERCADOPAGO_WEBHOOK_SECRET: z.string().optional().default(''),
  MERCADOPAGO_COLLECTOR_ID: z.string().optional().default(''),
  MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(60).max(3600).optional().default(900),

  // Rate limiting
  RATE_LIMIT_STORE: z.enum(['auto', 'postgres', 'firestore', 'memory']).optional().default('auto'),

  // Database provider (Phase 1/2: postgres default; firestore allowed only in non-production)
  DATABASE_PROVIDER: z.enum(['postgres', 'firestore']).optional().default('postgres'),

  // Firebase Firestore (supports both standalone Standard (default) and Enterprise named DBs)
  FIREBASE_PROJECT_ID: z.string().optional().default(''),
  FIREBASE_CLIENT_EMAIL: z.string().optional().default(''),
  FIREBASE_PRIVATE_KEY: z.string().optional().default(''),
  FIREBASE_DATABASE_ID: z.string().optional().default(''),
  FIRESTORE_DATABASE_ID: z.string().optional().default(''),
  FIRESTORE_EMULATOR_HOST: z.string().optional().default(''),
  FIREBASE_PLAN_MODE: z.enum(['auto', 'spark', 'blaze', 'ai_shared_quota']).optional().default('auto'),
  FIREBASE_EDITION: z.enum(['auto', 'standard', 'enterprise']).optional().default('auto'),
  FIREBASE_REGION: z.string().optional().default(''),

  // Image Storage abstraction (Phase 1/2/3 avoids Base64 inside Firestore)
  STORAGE_PROVIDER: z.enum(['local', 'external', 'firebase']).optional().default('local'),
  STORAGE_LOCAL_DIR: z.string().optional().default('./storage/uploads'),
  STORAGE_MAX_UPLOAD_BYTES: z.coerce.number().int().min(100_000).max(10 * 1024 * 1024).optional().default(5 * 1024 * 1024),

  // Enterprise AI Shared Quota Monitoring (official defaults)
  SPARK_DAILY_READ_LIMIT: z.coerce.number().int().positive().optional().default(50_000),
  SPARK_DAILY_WRITE_LIMIT: z.coerce.number().int().positive().optional().default(40_000),
  SPARK_DAILY_DELETE_LIMIT: z.coerce.number().int().positive().optional().default(20_000),
  AI_SHARED_DAILY_REALTIME_LIMIT: z.coerce.number().int().positive().optional().default(50_000),
  SPARK_MONTHLY_EGRESS_BYTES_LIMIT: z.coerce.number().int().positive().optional().default(10 * 1024 * 1024 * 1024),

  // Optional AI
  GEMINI_API_KEY: z.string().optional().default(''),
});

export interface EnvironmentConfig {
  appVersion: string;
  appDisplayVersion: string;
  appEnv: AppEnvironment;
  isProduction: boolean;
  isTest: boolean;
  isDevelopment: boolean;
  isHomologation: boolean;
  port: number;
  appUrl: string;
  sql: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    adminUser: string;
    adminPassword: string;
    sslEnabled: boolean;
    sslRejectUnauthorized: boolean;
  };
  session: {
    secretConfigured: boolean;
    secret: string;
    userTtlSeconds: number;
    superadminTtlSeconds: number;
    mfaEncryptionKey: string;
  };
  superadmin: {
    passcodeConfigured: boolean;
    passcode: string;
    allowPublicClaim: boolean;
    primaryAdminEmail: string;
  };
  email: {
    providerMode: 'auto' | 'smtp' | 'sandbox';
    smtpConfigured: boolean;
    host: string;
    port: number;
    secure: boolean;
    user: string;
    password: string;
    fromName: string;
    fromEmail: string;
  };
  mercadoPago: {
    accessTokenConfigured: boolean;
    webhookSecretConfigured: boolean;
    collectorIdConfigured: boolean;
    accessToken: string;
    webhookSecret: string;
    collectorId: string;
    webhookToleranceSeconds: number;
    autoActivationAllowed: boolean;
  };
  rateLimitStore: 'auto' | 'postgres' | 'firestore' | 'memory';
  databaseProvider: DatabaseProviderName;
  firebase: {
    projectId: string;
    clientEmailConfigured: boolean;
    clientEmail: string;
    privateKeyConfigured: boolean;
    privateKey: string;
    databaseId: string;
    emulatorHost: string;
    planMode: 'auto' | 'spark' | 'blaze' | 'ai_shared_quota';
    edition: 'auto' | 'standard' | 'enterprise';
    region: string;
    hasServiceAccountCredentials: boolean;
    usesEmulator: boolean;
  };
  storage: {
    provider: StorageProviderName;
    localDir: string;
    maxUploadBytes: number;
  };
  spark: {
    dailyReadLimit: number;
    dailyWriteLimit: number;
    dailyDeleteLimit: number;
    dailyRealtimeUpdateLimit: number;
    monthlyEgressBytesLimit: number;
  };
  strictEnvValidation: boolean;
}

export interface EnvironmentReadiness {
  appEnv: AppEnvironment;
  appVersion: string;
  databaseProvider: DatabaseProviderName;
  productionReady: boolean;
  missingRequiredForProduction: string[];
  warnings: string[];
  features: {
    persistentSessions: boolean;
    transactionalEmailMode: 'smtp' | 'sandbox_outbox' | 'unconfigured_blocked';
    mercadoPagoCheckout: boolean;
    mercadoPagoWebhookAutoActivation: boolean;
    publicSuperadminClaimBlocked: boolean;
    postgresRateLimiting: boolean;
    firestoreConfiguredForHomologation: boolean;
    firestoreEmulatorActive: boolean;
  };
}

let cachedDevFallbackSecret: string | null = null;

function parseBool(val: string | undefined, defaultValue = false): boolean {
  if (!val || !val.trim()) return defaultValue;
  const v = val.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'require';
}

export function resolveAppEnvironment(envObj: Record<string, string | undefined> = process.env): AppEnvironment {
  const explicit = (envObj['APP_ENV'] || envObj['NODE_ENV'] || 'development').trim().toLowerCase();
  if (explicit === 'production' || explicit === 'prod') return 'production';
  if (explicit === 'test') return 'test';
  if (explicit === 'homologation' || explicit === 'staging' || explicit === 'homolog') return 'homologation';
  return 'development';
}

function resolveNonProdFallbackSecret(envObj: Record<string, string | undefined>): string {
  const configured = (envObj['SESSION_SIGNING_SECRET'] || '').trim();
  if (configured.length >= 32) return configured;
  if (!cachedDevFallbackSecret) {
    // Stable within single dev/test process lifecycle without hardcoding a shared production secret
    const seed = `${envObj['SQL_HOST'] || 'local'}:${envObj['SQL_DB_NAME'] || 'dev'}:${process.pid}`;
    cachedDevFallbackSecret = crypto
      .createHmac('sha256', seed)
      .update(crypto.randomBytes(16))
      .digest('hex');
  }
  return cachedDevFallbackSecret;
}

export function loadEnvironmentConfig(
  envObj: Record<string, string | undefined> = process.env,
): EnvironmentConfig {
  const parsed = rawEnvSchema.parse(envObj);
  const appEnv = resolveAppEnvironment(envObj);
  const isProduction = appEnv === 'production';
  const isTest = appEnv === 'test';
  const isHomologation = appEnv === 'homologation';
  const isDevelopment = appEnv === 'development';

  const rawSessionSecret = parsed.SESSION_SIGNING_SECRET.trim();
  const secretConfigured = rawSessionSecret.length >= 32;
  const sessionSecret = isProduction ? rawSessionSecret : resolveNonProdFallbackSecret(envObj);

  const mfaKeyRaw = parsed.ADMIN_MFA_ENCRYPTION_KEY.trim();
  const mfaEncryptionKey =
    mfaKeyRaw.length >= 32
      ? mfaKeyRaw
      : crypto
          .createHash('sha256')
          .update(sessionSecret || 'ibarbear-unconfigured-mfa')
          .digest('hex');

  const smtpHost = parsed.SMTP_HOST.trim();
  const smtpUser = parsed.SMTP_USER.trim();
  const smtpPass = parsed.SMTP_PASSWORD.trim();
  const smtpFrom = parsed.SMTP_FROM_EMAIL.trim();
  const smtpConfigured = Boolean(smtpHost && smtpFrom && (!smtpUser || smtpPass));

  const mpToken = parsed.MERCADOPAGO_ACCESS_TOKEN.trim();
  const mpWebhookSecret = parsed.MERCADOPAGO_WEBHOOK_SECRET.trim();
  const mpCollectorId = parsed.MERCADOPAGO_COLLECTOR_ID.trim();

  // Public superadmin claim is ALWAYS forbidden in production
  const allowPublicClaim = isProduction
    ? false
    : parsed.SUPERADMIN_ALLOW_PUBLIC_CLAIM.trim()
      ? parseBool(parsed.SUPERADMIN_ALLOW_PUBLIC_CLAIM, true)
      : true;

  const autoActivationAllowed = Boolean(mpToken) && (!isProduction || Boolean(mpWebhookSecret));

  const fbProjectId = parsed.FIREBASE_PROJECT_ID.trim();
  const fbClientEmail = parsed.FIREBASE_CLIENT_EMAIL.trim();
  const fbPrivateKey = parsed.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n').trim();
  const fbDatabaseId = (parsed.FIRESTORE_DATABASE_ID.trim() || parsed.FIREBASE_DATABASE_ID.trim());
  const fbEmulatorHost = parsed.FIRESTORE_EMULATOR_HOST.trim();

  return {
    appVersion: APP_VERSION,
    appDisplayVersion: APP_DISPLAY_VERSION,
    appEnv,
    isProduction,
    isTest,
    isDevelopment,
    isHomologation,
    port: parsed.PORT,
    appUrl: parsed.APP_URL.trim().replace(/\/+$/, ''),
    sql: {
      host: parsed.SQL_HOST.trim(),
      port: parsed.SQL_PORT,
      database: parsed.SQL_DB_NAME.trim(),
      user: parsed.SQL_USER.trim(),
      password: parsed.SQL_PASSWORD,
      adminUser: parsed.SQL_ADMIN_USER.trim(),
      adminPassword: parsed.SQL_ADMIN_PASSWORD,
      sslEnabled: parseBool(parsed.SQL_SSL, false),
      sslRejectUnauthorized: parseBool(parsed.SQL_SSL_REJECT_UNAUTHORIZED, true),
    },
    session: {
      secretConfigured,
      secret: sessionSecret,
      userTtlSeconds: parsed.SESSION_TTL_SECONDS,
      superadminTtlSeconds: parsed.SUPERADMIN_SESSION_TTL_SECONDS,
      mfaEncryptionKey,
    },
    superadmin: {
      passcodeConfigured: Boolean(parsed.SUPERADMIN_PASSCODE.trim()),
      passcode: parsed.SUPERADMIN_PASSCODE.trim(),
      allowPublicClaim,
      primaryAdminEmail: parsed.PRIMARY_ADMIN_EMAIL.trim().toLowerCase() || 'lchonesty0@gmail.com',
    },
    email: {
      providerMode: parsed.EMAIL_PROVIDER,
      smtpConfigured,
      host: smtpHost,
      port: parsed.SMTP_PORT,
      secure: parseBool(parsed.SMTP_SECURE, parsed.SMTP_PORT === 465),
      user: smtpUser,
      password: smtpPass,
      fromName: parsed.SMTP_FROM_NAME.trim() || 'IBarbear Studio',
      fromEmail: smtpFrom,
    },
    mercadoPago: {
      accessTokenConfigured: Boolean(mpToken),
      webhookSecretConfigured: Boolean(mpWebhookSecret),
      collectorIdConfigured: Boolean(mpCollectorId),
      accessToken: mpToken,
      webhookSecret: mpWebhookSecret,
      collectorId: mpCollectorId,
      webhookToleranceSeconds: parsed.MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS,
      autoActivationAllowed,
    },
    rateLimitStore: parsed.RATE_LIMIT_STORE,
    databaseProvider: parsed.DATABASE_PROVIDER,
    firebase: {
      projectId: fbProjectId,
      clientEmailConfigured: Boolean(fbClientEmail),
      clientEmail: fbClientEmail,
      privateKeyConfigured: Boolean(fbPrivateKey),
      privateKey: fbPrivateKey,
      databaseId: fbDatabaseId,
      emulatorHost: fbEmulatorHost,
      planMode: parsed.FIREBASE_PLAN_MODE,
      edition: parsed.FIREBASE_EDITION,
      region: parsed.FIREBASE_REGION.trim(),
      hasServiceAccountCredentials: Boolean(fbProjectId && fbClientEmail && fbPrivateKey),
      usesEmulator: Boolean(fbEmulatorHost),
    },
    storage: {
      provider: parsed.STORAGE_PROVIDER,
      localDir: parsed.STORAGE_LOCAL_DIR.trim() || './storage/uploads',
      maxUploadBytes: parsed.STORAGE_MAX_UPLOAD_BYTES,
    },
    spark: {
      dailyReadLimit: parsed.SPARK_DAILY_READ_LIMIT,
      dailyWriteLimit: parsed.SPARK_DAILY_WRITE_LIMIT,
      dailyDeleteLimit: parsed.SPARK_DAILY_DELETE_LIMIT,
      dailyRealtimeUpdateLimit: parsed.AI_SHARED_DAILY_REALTIME_LIMIT,
      monthlyEgressBytesLimit: parsed.SPARK_MONTHLY_EGRESS_BYTES_LIMIT,
    },
    strictEnvValidation: parseBool(parsed.STRICT_ENV_VALIDATION, false),
  };
}

export function getEnvironmentReadiness(cfg: EnvironmentConfig = getEnvConfig()): EnvironmentReadiness {
  const missingRequiredForProduction: string[] = [];
  const warnings: string[] = [];

  if (!cfg.sql.host || !cfg.sql.database || !cfg.sql.user || !cfg.sql.password) {
    missingRequiredForProduction.push('SQL_HOST / SQL_DB_NAME / SQL_USER / SQL_PASSWORD');
  }
  if (!cfg.session.secretConfigured) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push('SESSION_SIGNING_SECRET (>= 32 caracteres)');
    } else {
      warnings.push('SESSION_SIGNING_SECRET não definido: usando chave temporária exclusiva de desenvolvimento.');
    }
  }
  if (!cfg.appUrl) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push('APP_URL');
    } else {
      warnings.push('APP_URL não definido: links de e-mail e retorno usarão o host da requisição.');
    }
  }
  if (!cfg.email.smtpConfigured) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push('SMTP_HOST / SMTP_FROM_EMAIL (e credenciais SMTP)');
    } else {
      warnings.push('SMTP não configurado: envios transacionais isolados na caixa simulada de homologação.');
    }
  }
  if (cfg.mercadoPago.accessTokenConfigured && !cfg.mercadoPago.webhookSecretConfigured) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push('MERCADOPAGO_WEBHOOK_SECRET');
    } else {
      warnings.push('MERCADOPAGO_WEBHOOK_SECRET ausente: ativação automática em produção fica bloqueada.');
    }
  }
  if (cfg.mercadoPago.accessTokenConfigured && !cfg.mercadoPago.collectorIdConfigured) {
    warnings.push('MERCADOPAGO_COLLECTOR_ID não configurado: validação explícita da conta recebedora pendente.');
  }
  if (cfg.isProduction && !cfg.sql.sslEnabled) {
    warnings.push('SQL_SSL não habilitado para produção (recomendado ativar TLS no PostgreSQL).');
  }

  let transactionalEmailMode: 'smtp' | 'sandbox_outbox' | 'unconfigured_blocked' = 'sandbox_outbox';
  if (cfg.isTest || cfg.email.providerMode === 'sandbox') {
    transactionalEmailMode = 'sandbox_outbox';
  } else if (cfg.email.smtpConfigured && !cfg.isDevelopment) {
    transactionalEmailMode = 'smtp';
  } else if (cfg.isProduction && !cfg.email.smtpConfigured) {
    transactionalEmailMode = 'unconfigured_blocked';
  } else if (cfg.email.smtpConfigured && cfg.email.providerMode === 'smtp') {
    transactionalEmailMode = 'smtp';
  }

  if (cfg.isProduction && cfg.databaseProvider === 'firestore') {
    missingRequiredForProduction.push('DATABASE_PROVIDER=postgres (Fase 2 restringe Firestore à homologação)');
  }

  return {
    appEnv: cfg.appEnv,
    appVersion: cfg.appVersion,
    databaseProvider: cfg.databaseProvider,
    productionReady: missingRequiredForProduction.length === 0,
    missingRequiredForProduction,
    warnings,
    features: {
      persistentSessions: cfg.session.secretConfigured || !cfg.isProduction,
      transactionalEmailMode,
      mercadoPagoCheckout: cfg.mercadoPago.accessTokenConfigured && (!cfg.isProduction || cfg.mercadoPago.webhookSecretConfigured),
      mercadoPagoWebhookAutoActivation: cfg.mercadoPago.autoActivationAllowed,
      publicSuperadminClaimBlocked: !cfg.superadmin.allowPublicClaim,
      postgresRateLimiting: cfg.rateLimitStore !== 'memory' && Boolean(cfg.sql.host),
      firestoreConfiguredForHomologation:
        !cfg.isProduction &&
        (cfg.firebase.usesEmulator || cfg.firebase.hasServiceAccountCredentials || Boolean(cfg.firebase.projectId)),
      firestoreEmulatorActive: cfg.firebase.usesEmulator,
    },
  };
}

export function getEnvConfig(): EnvironmentConfig {
  return loadEnvironmentConfig(process.env);
}

export function assertStartupEnvironment(): EnvironmentConfig {
  const cfg = getEnvConfig();
  const readiness = getEnvironmentReadiness(cfg);
  if (cfg.isProduction && cfg.databaseProvider === 'firestore') {
    throw new Error(
      'Fase 1 de migração restringe DATABASE_PROVIDER=firestore exclusivamente a ambientes de desenvolvimento e homologação.',
    );
  }
  if (cfg.isProduction && cfg.strictEnvValidation && !readiness.productionReady) {
    throw new Error(
      `Configuração de produção incompleta. Variáveis ausentes: ${readiness.missingRequiredForProduction.join(', ')}`,
    );
  }
  return cfg;
}
