import crypto from 'node:crypto';
import { z } from 'zod';

export type AppEnvironment = 'development' | 'test' | 'homologation' | 'production';
export type DatabaseProviderName = 'firestore';
export type StorageProviderName = 'local' | 'external' | 'firebase';

export const APP_VERSION = '4.0.0-beta.9';
export const APP_DISPLAY_VERSION = `iBarbear Studio ${APP_VERSION} (Firebase Exclusive)`;

const rawEnvSchema = z.object({
  NODE_ENV: z.string().optional().default('development'),
  APP_ENV: z.string().optional(),
  PORT: z.coerce.number().int().positive().optional().default(3000),
  APP_URL: z.string().optional().default(''),
  ALLOWED_ORIGINS: z.string().optional().default(''),
  COOKIE_SAMESITE: z.enum(['auto', 'lax', 'none', 'strict']).optional().default('auto'),
  SERVE_STATIC: z.string().optional().default('false'),

  // Sessions & Secrets
  SESSION_SIGNING_SECRET: z.string().optional().default(''),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(60 * 60 * 24 * 30).optional().default(60 * 60 * 24 * 7),
  SUPERADMIN_SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(60 * 60 * 24).optional().default(60 * 60 * 4),
  ADMIN_MFA_ENCRYPTION_KEY: z.string().optional().default(''),
  PRELAUNCH_ENABLED: z.string().optional(),
  HOMOLOGATION_ACCESS_PASSWORD: z.string().optional().default(''),
  STRICT_ENV_VALIDATION: z.string().optional().default('false'),

  // Superadmin (public claim permanently disabled in 4.0.0-beta.9)
  SUPERADMIN_PASSCODE: z.string().optional().default(''),
  PRIMARY_ADMIN_EMAIL: z.string().optional().default(''),

  // Email / SMTP
  EMAIL_PROVIDER: z.enum(['auto', 'smtp', 'sandbox']).optional().default('auto'),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().positive().optional().default(587),
  SMTP_SECURE: z.string().optional().default('false'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASSWORD: z.string().optional().default(''),
  SMTP_FROM_NAME: z.string().optional().default('iBarbear Studio'),
  SMTP_FROM_EMAIL: z.string().optional().default(''),

  // Mercado Pago
  MERCADOPAGO_ACCESS_TOKEN: z.string().optional().default(''),
  MERCADOPAGO_WEBHOOK_SECRET: z.string().optional().default(''),
  MERCADOPAGO_COLLECTOR_ID: z.string().optional().default(''),
  MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(60).max(3600).optional().default(900),

  // Rate limiting (Firestore-only in runtime; memory allowed exclusively when APP_ENV=test)
  RATE_LIMIT_STORE: z.enum(['auto', 'firestore', 'memory']).optional().default('firestore'),

  // Database provider — Firebase Firestore exclusive in 4.0.0-beta.9
  DATABASE_PROVIDER: z.string().optional().default('firestore'),

  // Production release gate (stays blocked until official homologation approval)
  ALLOW_PRODUCTION_FIRESTORE: z.string().optional().default('false'),

  // Firebase Firestore (official standalone project: ibarbear / (default) / southamerica-east1 / spark / standard)
  FIREBASE_PROJECT_ID: z.string().optional().default(''),
  FIREBASE_CLIENT_EMAIL: z.string().optional().default(''),
  FIREBASE_PRIVATE_KEY: z.string().optional().default(''),
  FIREBASE_DATABASE_ID: z.string().optional().default(''),
  FIRESTORE_DATABASE_ID: z.string().optional().default(''),
  FIRESTORE_EMULATOR_HOST: z.string().optional().default(''),
  FIREBASE_AUTH_EMULATOR_HOST: z.string().optional().default(''),
  FIREBASE_PLAN_MODE: z.enum(['auto', 'spark', 'blaze', 'ai_shared_quota']).optional().default('spark'),
  FIREBASE_EDITION: z.enum(['auto', 'standard', 'enterprise']).optional().default('standard'),
  FIREBASE_REGION: z.string().optional().default('southamerica-east1'),

  // Image Storage abstraction (avoids Base64 blobs inside Firestore)
  STORAGE_PROVIDER: z.enum(['local', 'external', 'firebase']).optional().default('local'),
  STORAGE_LOCAL_DIR: z.string().optional().default('./storage/uploads'),
  STORAGE_MAX_UPLOAD_BYTES: z.coerce.number().int().min(100_000).max(10 * 1024 * 1024).optional().default(5 * 1024 * 1024),

  // Spark Quota Monitoring (local estimates vs official quotas)
  SPARK_DAILY_READ_LIMIT: z.coerce.number().int().positive().optional().default(50_000),
  SPARK_DAILY_WRITE_LIMIT: z.coerce.number().int().positive().optional().default(20_000),
  SPARK_DAILY_DELETE_LIMIT: z.coerce.number().int().positive().optional().default(20_000),
  AI_SHARED_DAILY_REALTIME_LIMIT: z.coerce.number().int().positive().optional().default(50_000),
  SPARK_MONTHLY_EGRESS_BYTES_LIMIT: z.coerce.number().int().positive().optional().default(10 * 1024 * 1024 * 1024),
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
  allowedOrigins: string[];
  cookieSameSite: 'auto' | 'lax' | 'none' | 'strict';
  serveStatic: boolean;
  session: {
    secretConfigured: boolean;
    secret: string;
    userTtlSeconds: number;
    superadminTtlSeconds: number;
    mfaKeyConfigured: boolean;
    mfaKeyMatchesSessionSecret: boolean;
    mfaEncryptionKey: string;
  };
  homologationGate: {
    enabled: boolean;
    prelaunchEnabled: boolean;
    passwordConfigured: boolean;
    passwordMinLength: 32;
    password: string;
    cookieTtlSeconds: 43200;
  };
  superadmin: {
    passcodeConfigured: boolean;
    passcode: string;
    allowPublicClaim: false;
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
  rateLimitStore: 'auto' | 'firestore' | 'memory';
  databaseProvider: DatabaseProviderName;
  allowProductionFirestore: boolean;
  firebase: {
    projectId: string;
    clientEmailConfigured: boolean;
    clientEmail: string;
    privateKeyConfigured: boolean;
    privateKey: string;
    databaseId: string;
    emulatorHost: string;
    authEmulatorHost: string;
    planMode: 'auto' | 'spark' | 'blaze' | 'ai_shared_quota';
    edition: 'auto' | 'standard' | 'enterprise';
    region: string;
    hasServiceAccountCredentials: boolean;
    hasApplicationDefaultCredentialsFile: boolean;
    usesEmulator: boolean;
    inMemoryTestEnabled: boolean;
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
    publicSuperadminClaimBlocked: true;
    firestoreRateLimiting: boolean;
    firestoreConfigured: boolean;
    firestoreConfiguredForHomologation: boolean;
    firestoreEmulatorActive: boolean;
    productionReleaseGateOpen: boolean;
  };
}

let cachedDevFallbackSecret: string | null = null;

function parseBool(val: string | undefined, defaultValue = false): boolean {
  if (!val || !val.trim()) return defaultValue;
  const v = val.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'require';
}

export function isImplicitCloudRunHomologation(
  envObj: Record<string, string | undefined> = process.env,
): boolean {
  const rawAppEnv = (envObj['APP_ENV'] || '').trim().toLowerCase();
  if (rawAppEnv) return false;
  const rawNodeEnv = (envObj['NODE_ENV'] || 'development').trim().toLowerCase();
  if (rawNodeEnv !== 'production' && rawNodeEnv !== 'prod') return false;
  const isCloudRun = Boolean(envObj['K_SERVICE']?.trim() || envObj['K_REVISION']?.trim());
  if (!isCloudRun) return false;
  const allowProdExplicit = Boolean(envObj['ALLOW_PRODUCTION_FIRESTORE']?.trim());
  if (allowProdExplicit) return false;
  if (parseBool(envObj['STRICT_ENV_VALIDATION'], false)) return false;
  return true;
}

export function resolveAppEnvironment(envObj: Record<string, string | undefined> = process.env): AppEnvironment {
  const rawAppEnv = (envObj['APP_ENV'] || '').trim().toLowerCase();
  if (!rawAppEnv && isImplicitCloudRunHomologation(envObj)) {
    return 'homologation';
  }
  const explicit = rawAppEnv || (envObj['NODE_ENV'] || 'development').trim().toLowerCase();
  if (explicit === 'production' || explicit === 'prod') return 'production';
  if (explicit === 'test') return 'test';
  if (explicit === 'homologation' || explicit === 'staging' || explicit === 'homolog') return 'homologation';
  if (explicit === 'development' || explicit === 'dev') return 'development';
  if (rawAppEnv) {
    throw new Error(
      `APP_ENV inválido: "${rawAppEnv}". Valores permitidos: development | test | homologation | production.`,
    );
  }
  return 'development';
}

function resolveNonProdFallbackSecret(envObj: Record<string, string | undefined>): string {
  const configured = (envObj['SESSION_SIGNING_SECRET'] || '').trim();
  if (configured.length >= 32) return configured;
  if (!cachedDevFallbackSecret) {
    const seed = `${envObj['FIREBASE_PROJECT_ID'] || 'ibarbear'}:${process.pid}`;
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
  const rawProvider = parsed.DATABASE_PROVIDER.trim().toLowerCase();
  if (rawProvider && rawProvider !== 'firestore') {
    throw new Error(
      `DATABASE_PROVIDER="${rawProvider}" não é mais suportado no runtime do iBarbear Studio ${APP_VERSION}. O sistema utiliza exclusivamente Firebase Firestore (DATABASE_PROVIDER=firestore).`,
    );
  }

  const appEnv = resolveAppEnvironment(envObj);
  const isProduction = appEnv === 'production';
  const isTest = appEnv === 'test';
  const isHomologation = appEnv === 'homologation';
  const isDevelopment = appEnv === 'development';

  const rawSessionSecret = parsed.SESSION_SIGNING_SECRET.trim();
  const secretConfigured = rawSessionSecret.length >= 32;
  const sessionSecret = isProduction ? rawSessionSecret : resolveNonProdFallbackSecret(envObj);

  const mfaKeyRaw = parsed.ADMIN_MFA_ENCRYPTION_KEY.trim();
  const mfaKeyConfigured = mfaKeyRaw.length >= 32;
  const mfaKeyMatchesSessionSecret = Boolean(
    mfaKeyRaw && rawSessionSecret && mfaKeyRaw === rawSessionSecret,
  );
  const mfaEncryptionKey = isProduction
    ? mfaKeyRaw
    : mfaKeyConfigured && !mfaKeyMatchesSessionSecret
      ? mfaKeyRaw
      : crypto
          .createHash('sha256')
          .update(`mfa:${sessionSecret || 'ibarbear-nonprod-mfa'}`)
          .digest('hex');

  const smtpHost = parsed.SMTP_HOST.trim();
  const smtpUser = parsed.SMTP_USER.trim();
  const smtpPass = parsed.SMTP_PASSWORD.trim();
  const smtpFrom = parsed.SMTP_FROM_EMAIL.trim();
  const smtpConfigured = Boolean(smtpHost && smtpFrom && (!smtpUser || smtpPass));

  const mpToken = parsed.MERCADOPAGO_ACCESS_TOKEN.trim();
  const mpWebhookSecret = parsed.MERCADOPAGO_WEBHOOK_SECRET.trim();
  const mpCollectorId = parsed.MERCADOPAGO_COLLECTOR_ID.trim();

  const autoActivationAllowed = Boolean(mpToken) && (!isProduction || Boolean(mpWebhookSecret));

  const fbProjectId = parsed.FIREBASE_PROJECT_ID.trim();
  const fbClientEmail = parsed.FIREBASE_CLIENT_EMAIL.trim();
  const fbPrivateKey = parsed.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n').trim();
  const fbDatabaseId = parsed.FIRESTORE_DATABASE_ID.trim() || parsed.FIREBASE_DATABASE_ID.trim();
  const fbEmulatorHost = parsed.FIRESTORE_EMULATOR_HOST.trim();
  const fbAuthEmulatorHost = parsed.FIREBASE_AUTH_EMULATOR_HOST.trim();
  const allowProductionFirestore = parseBool(parsed.ALLOW_PRODUCTION_FIRESTORE, false);
  const inMemoryTestEnabled = parseBool(envObj['ALLOW_IN_MEMORY_FIRESTORE_TEST'], false);
  const prelaunchEnabled = parseBool(parsed.PRELAUNCH_ENABLED, true);
  const homologPassword = parsed.HOMOLOGATION_ACCESS_PASSWORD.trim();
  const homologPasswordConfigured = homologPassword.length >= 32;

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
    allowedOrigins: parsed.ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    cookieSameSite: parsed.COOKIE_SAMESITE,
    serveStatic: parseBool(parsed.SERVE_STATIC, false),
    session: {
      secretConfigured,
      secret: sessionSecret,
      userTtlSeconds: parsed.SESSION_TTL_SECONDS,
      superadminTtlSeconds: parsed.SUPERADMIN_SESSION_TTL_SECONDS,
      mfaKeyConfigured,
      mfaKeyMatchesSessionSecret,
      mfaEncryptionKey,
    },
    homologationGate: {
      enabled: isHomologation && prelaunchEnabled,
      prelaunchEnabled,
      passwordConfigured: homologPasswordConfigured,
      passwordMinLength: 32,
      password: homologPassword,
      cookieTtlSeconds: 43200,
    },
    superadmin: {
      passcodeConfigured: Boolean(parsed.SUPERADMIN_PASSCODE.trim()),
      passcode: parsed.SUPERADMIN_PASSCODE.trim(),
      allowPublicClaim: false,
      primaryAdminEmail: parsed.PRIMARY_ADMIN_EMAIL.trim().toLowerCase(),
    },
    email: {
      providerMode: parsed.EMAIL_PROVIDER,
      smtpConfigured,
      host: smtpHost,
      port: parsed.SMTP_PORT,
      secure: parseBool(parsed.SMTP_SECURE, parsed.SMTP_PORT === 465),
      user: smtpUser,
      password: smtpPass,
      fromName: parsed.SMTP_FROM_NAME.trim() || 'iBarbear Studio',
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
    databaseProvider: 'firestore',
    allowProductionFirestore,
    firebase: {
      projectId: fbProjectId,
      clientEmailConfigured: Boolean(fbClientEmail),
      clientEmail: fbClientEmail,
      privateKeyConfigured: Boolean(fbPrivateKey),
      privateKey: fbPrivateKey,
      databaseId: fbDatabaseId,
      emulatorHost: fbEmulatorHost,
      authEmulatorHost: fbAuthEmulatorHost,
      planMode: parsed.FIREBASE_PLAN_MODE,
      edition: parsed.FIREBASE_EDITION,
      region: parsed.FIREBASE_REGION.trim() || 'southamerica-east1',
      hasServiceAccountCredentials: Boolean(fbProjectId && fbClientEmail && fbPrivateKey),
      hasApplicationDefaultCredentialsFile: Boolean(envObj['GOOGLE_APPLICATION_CREDENTIALS']?.trim()),
      usesEmulator: Boolean(fbEmulatorHost || fbAuthEmulatorHost),
      inMemoryTestEnabled,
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

  const hasFirestoreAuth =
    cfg.firebase.usesEmulator ||
    cfg.firebase.hasServiceAccountCredentials ||
    cfg.firebase.hasApplicationDefaultCredentialsFile;

  if (!hasFirestoreAuth) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push(
        'GOOGLE_APPLICATION_CREDENTIALS ou FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY',
      );
    } else {
      warnings.push(
        'Credenciais Firebase ausentes (configure GOOGLE_APPLICATION_CREDENTIALS, FIREBASE_CLIENT_EMAIL+FIREBASE_PRIVATE_KEY ou FIRESTORE_EMULATOR_HOST).',
      );
    }
  }
  if (cfg.isProduction && cfg.firebase.usesEmulator) {
    missingRequiredForProduction.push(
      'Remover FIRESTORE_EMULATOR_HOST e FIREBASE_AUTH_EMULATOR_HOST em produção',
    );
  }
  if (cfg.isProduction && cfg.firebase.inMemoryTestEnabled) {
    missingRequiredForProduction.push('Remover ALLOW_IN_MEMORY_FIRESTORE_TEST em produção');
  }
  if (cfg.isProduction && cfg.firebase.projectId !== 'ibarbear') {
    missingRequiredForProduction.push('FIREBASE_PROJECT_ID=ibarbear');
  }
  if (cfg.isProduction && cfg.firebase.databaseId !== '(default)') {
    missingRequiredForProduction.push('FIRESTORE_DATABASE_ID=(default)');
  }
  if (cfg.isProduction && !cfg.allowProductionFirestore) {
    missingRequiredForProduction.push('ALLOW_PRODUCTION_FIRESTORE=true (trava de homologação)');
  }
  if (!cfg.session.secretConfigured) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push('SESSION_SIGNING_SECRET (>= 32 caracteres)');
    } else {
      warnings.push('SESSION_SIGNING_SECRET não definido: usando chave temporária exclusiva de desenvolvimento.');
    }
  }
  if (!cfg.session.mfaKeyConfigured) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push('ADMIN_MFA_ENCRYPTION_KEY (>= 32 caracteres)');
    } else {
      warnings.push('ADMIN_MFA_ENCRYPTION_KEY não definida: usando chave derivada exclusiva de não-produção.');
    }
  } else if (cfg.session.mfaKeyMatchesSessionSecret) {
    if (cfg.isProduction) {
      missingRequiredForProduction.push(
        'ADMIN_MFA_ENCRYPTION_KEY deve ser independente de SESSION_SIGNING_SECRET',
      );
    } else {
      warnings.push('ADMIN_MFA_ENCRYPTION_KEY não deve ser igual a SESSION_SIGNING_SECRET.');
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
  if (cfg.homologationGate.enabled && !cfg.homologationGate.passwordConfigured) {
    warnings.push(
      'HOMOLOGATION_ACCESS_PASSWORD ausente ou menor que 32 caracteres: acesso privado à homologação permanece bloqueado.',
    );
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

  return {
    appEnv: cfg.appEnv,
    appVersion: cfg.appVersion,
    databaseProvider: 'firestore',
    productionReady: missingRequiredForProduction.length === 0,
    missingRequiredForProduction,
    warnings,
    features: {
      persistentSessions: cfg.session.secretConfigured || !cfg.isProduction,
      transactionalEmailMode,
      mercadoPagoCheckout:
        cfg.mercadoPago.accessTokenConfigured && (!cfg.isProduction || cfg.mercadoPago.webhookSecretConfigured),
      mercadoPagoWebhookAutoActivation: cfg.mercadoPago.autoActivationAllowed,
      publicSuperadminClaimBlocked: true,
      firestoreRateLimiting: !(cfg.isTest && cfg.rateLimitStore === 'memory'),
      firestoreConfigured: hasFirestoreAuth,
      firestoreConfiguredForHomologation: !cfg.isProduction && hasFirestoreAuth,
      firestoreEmulatorActive: cfg.firebase.usesEmulator,
      productionReleaseGateOpen: cfg.allowProductionFirestore,
    },
  };
}

export function getEnvConfig(): EnvironmentConfig {
  return loadEnvironmentConfig(process.env);
}

export function assertStartupEnvironment(): EnvironmentConfig {
  const cfg = getEnvConfig();
  const readiness = getEnvironmentReadiness(cfg);
  // Production ALWAYS blocks unauthorized or insecure startup — STRICT_ENV_VALIDATION=false CANNOT bypass it.
  if (cfg.isProduction) {
    if (!cfg.allowProductionFirestore) {
      throw new Error(
        'Produção bloqueada pela trava de segurança até a conclusão da homologação oficial do Firebase Firestore. Utilize APP_ENV=homologation durante a homologação ou defina ALLOW_PRODUCTION_FIRESTORE=true somente após aprovação.',
      );
    }
    if (cfg.firebase.usesEmulator) {
      throw new Error(
        'Produção bloqueada: emuladores Firebase (FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST) são proibidos em produção.',
      );
    }
    if (cfg.firebase.inMemoryTestEnabled) {
      throw new Error(
        'Produção bloqueada: banco em memória (ALLOW_IN_MEMORY_FIRESTORE_TEST) é proibido em produção.',
      );
    }
    if (cfg.firebase.projectId !== 'ibarbear') {
      throw new Error(
        `Produção bloqueada: FIREBASE_PROJECT_ID inválido ("${cfg.firebase.projectId || '(vazio)'}"). Esperado exclusivamente "ibarbear".`,
      );
    }
    if (cfg.firebase.databaseId !== '(default)') {
      throw new Error(
        `Produção bloqueada: FIRESTORE_DATABASE_ID inválido ("${cfg.firebase.databaseId || '(vazio)'}"). Esperado exclusivamente "(default)".`,
      );
    }
    if (!cfg.firebase.hasServiceAccountCredentials && !cfg.firebase.hasApplicationDefaultCredentialsFile) {
      throw new Error(
        'Produção bloqueada: credenciais ausentes. Configure GOOGLE_APPLICATION_CREDENTIALS ou FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY.',
      );
    }
    if (!cfg.session.secretConfigured) {
      throw new Error(
        'Produção bloqueada: SESSION_SIGNING_SECRET ausente ou menor que 32 caracteres.',
      );
    }
    if (!cfg.session.mfaKeyConfigured) {
      throw new Error(
        'Produção bloqueada: ADMIN_MFA_ENCRYPTION_KEY ausente ou menor que 32 caracteres.',
      );
    }
    if (cfg.session.mfaKeyMatchesSessionSecret) {
      throw new Error(
        'Produção bloqueada: ADMIN_MFA_ENCRYPTION_KEY não pode ser igual a SESSION_SIGNING_SECRET.',
      );
    }
    if (!readiness.productionReady) {
      throw new Error(
        `Configuração de produção incompleta. Variáveis ausentes: ${readiness.missingRequiredForProduction.join(', ')}`,
      );
    }
  }
  return cfg;
}
