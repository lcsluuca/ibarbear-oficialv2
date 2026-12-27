import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { getApps, initializeApp, cert, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getEnvConfig } from '../../../config/env.ts';
import { assertNonProductionFirestoreTarget } from '../../validators/databaseValidators.ts';
import {
  ROOT_FIRESTORE_COLLECTIONS,
  BARBERSHOP_SUBCOLLECTION_SPECS,
} from './collections.ts';

/**
 * Legacy AI Studio Starter Tier provisioned Firestore target (Korte).
 * Preserved untouched — NEVER used as default or fallback in 4.0.0-beta.9 diagnostics.
 */
export const OFFICIAL_FIREBASE_PROJECT_ID = 'continual-quill-37cdj';
export const OFFICIAL_FIRESTORE_DATABASE_ID =
  'ai-studio-korte-cf37b7b1-e44f-453a-bb35-e1de46622a07';
export const OFFICIAL_FIRESTORE_REGION = 'us-west1';
export const OFFICIAL_FIRESTORE_EDITION = 'Enterprise';
export const OFFICIAL_FIRESTORE_MODE = 'Native';
export const OFFICIAL_FIRESTORE_QUOTA_MODEL = 'AI Shared Quota';

/**
 * Official standalone user-owned Spark Standard target created by the owner.
 * Real runtime accepts ONLY `ibarbear / (default)`.
 * Local emulator accepts ONLY `demo-ibarbear / (default)`.
 */
export const STANDALONE_FIREBASE_PROJECT_NAME = 'iBarbear';
export const STANDALONE_FIREBASE_PROJECT_ID = 'ibarbear';
export const STANDALONE_FIRESTORE_DATABASE_ID = '(default)';
export const STANDALONE_EXPECTED_REGION = 'southamerica-east1';
export const STANDALONE_FIRESTORE_MODE = 'Native';
export const EMULATOR_DEMO_PROJECT_ID = 'demo-ibarbear';

export const PREFERRED_STANDALONE_PROJECT_NAME = STANDALONE_FIREBASE_PROJECT_NAME;
export const PREFERRED_STANDALONE_PROJECT_ID = STANDALONE_FIREBASE_PROJECT_ID;
export const FALLBACK_STANDALONE_PROJECT_IDS = [] as const;

export const OFFICIAL_ADMIN_APP_NAME = 'ibarbear-standalone-firestore-official';

export type DetectedQuotaPlan = 'spark' | 'blaze' | 'ai_shared_quota';

export type FirestoreDiagnosticStatus =
  | 'CONNECTED_REAL_FIRESTORE'
  | 'AUTHENTICATION_FAILED'
  | 'PERMISSION_DENIED'
  | 'DATABASE_NOT_FOUND'
  | 'DATABASE_ID_MISMATCH'
  | 'SDK_INCOMPATIBLE'
  | 'EMULATOR_ACTIVE'
  | 'SIMULATION_ACTIVE'
  | 'ENVIRONMENT_BLOCKED'
  | 'NOT_EXECUTED';

export type FirestoreAuthSource =
  | 'service_account_env'
  | 'google_application_credentials_file'
  | 'managed_adc'
  | 'emulator_unauthenticated'
  | 'none';

export interface RegionRecommendation {
  region: string;
  location: string;
  recommended: boolean;
  rationale: string;
}

export function getRecommendedFirebaseRegions(): RegionRecommendation[] {
  return [
    {
      region: 'southamerica-east1',
      location: 'São Paulo, Brasil',
      recommended: true,
      rationale:
        'Menor latência para usuários e barbearias no Brasil e aderência ideal à residência de dados (LGPD). Recomendada para o banco Standard (default) independente.',
    },
    {
      region: 'us-east1',
      location: 'Carolina do Sul, EUA',
      recommended: false,
      rationale:
        'Alternativa caso o backend definitivo (Cloud Run / VPS) fique hospedado no leste dos EUA.',
    },
    {
      region: 'us-west1',
      location: 'Oregon, EUA',
      recommended: false,
      rationale:
        'Alternativa para infraestrutura hospedada na costa oeste dos EUA. Maior latência para usuários no Brasil.',
    },
  ];
}

export interface ResolvedFirestoreTarget {
  projectId: string;
  databaseId: string;
  region: string;
  edition: 'Standard' | 'Enterprise';
  mode: 'Native';
  quotaModel: 'Spark' | 'Blaze' | 'AI Shared Quota';
  detectedPlan: DetectedQuotaPlan;
  authSource: FirestoreAuthSource;
  usesEmulator: boolean;
  isOfficialTarget: boolean;
  isDefaultDatabase: boolean;
  isStarterTierProject: boolean;
}

export class FirestoreConnectionConfigError extends Error {
  readonly status: FirestoreDiagnosticStatus;
  constructor(status: FirestoreDiagnosticStatus, message: string) {
    super(message);
    this.name = 'FirestoreConnectionConfigError';
    this.status = status;
  }
}

export function detectFirebasePlanModel(input?: {
  databaseId?: string;
  projectId?: string;
  planMode?: 'auto' | 'spark' | 'blaze' | 'ai_shared_quota';
  edition?: 'auto' | 'standard' | 'enterprise';
}): {
  detectedPlan: DetectedQuotaPlan;
  edition: 'Standard' | 'Enterprise';
  quotaLabel: 'Spark' | 'Blaze' | 'AI Shared Quota';
} {
  const cfg = getEnvConfig();
  const dbId = (input?.databaseId ?? cfg.firebase.databaseId ?? '').trim();
  const projId = (input?.projectId ?? cfg.firebase.projectId ?? '').trim();
  const planMode = input?.planMode ?? cfg.firebase.planMode;
  const editionMode = input?.edition ?? cfg.firebase.edition;

  if (planMode === 'blaze') {
    return {
      detectedPlan: 'blaze',
      edition: editionMode === 'enterprise' ? 'Enterprise' : 'Standard',
      quotaLabel: 'Blaze',
    };
  }
  if (planMode === 'spark') {
    return {
      detectedPlan: 'spark',
      edition: editionMode === 'enterprise' ? 'Enterprise' : 'Standard',
      quotaLabel: 'Spark',
    };
  }
  if (planMode === 'ai_shared_quota') {
    return {
      detectedPlan: 'ai_shared_quota',
      edition: 'Enterprise',
      quotaLabel: 'AI Shared Quota',
    };
  }

  // Auto-detection based on configured target
  if (
    dbId === OFFICIAL_FIRESTORE_DATABASE_ID ||
    projId === OFFICIAL_FIREBASE_PROJECT_ID ||
    editionMode === 'enterprise' ||
    dbId.startsWith('ai-studio-')
  ) {
    return {
      detectedPlan: 'ai_shared_quota',
      edition: 'Enterprise',
      quotaLabel: 'AI Shared Quota',
    };
  }

  return {
    detectedPlan: 'spark',
    edition: 'Standard',
    quotaLabel: 'Spark',
  };
}

/**
 * Resolves and validates the Firestore target strictly from environment config.
 * - Supports named Enterprise DBs (e.g., Korte) when `requireOfficialMatch: true`.
 * - Supports standalone user-owned Standard `(default)` DBs when `allowDefaultDatabase: true`
 *   AND `FIRESTORE_DATABASE_ID` is explicitly set to `(default)`.
 * Never falls back silently to `(default)` or to an in-memory engine.
 */
export function resolveNamedFirestoreTarget(options?: {
  requireOfficialMatch?: boolean;
  allowDefaultDatabase?: boolean;
  forbidEmulator?: boolean;
  overrideProjectId?: string;
  overrideDatabaseId?: string;
}): ResolvedFirestoreTarget {
  const cfg = getEnvConfig();
  const usesEmulator = cfg.firebase.usesEmulator;

  if (options?.forbidEmulator && usesEmulator) {
    throw new FirestoreConnectionConfigError(
      'EMULATOR_ACTIVE',
      `FIRESTORE_EMULATOR_HOST está ativo (${cfg.firebase.emulatorHost}). Desative-o para diagnosticar o Firestore oficial.`,
    );
  }

  const projectId = (
    options?.overrideProjectId ??
    cfg.firebase.projectId ??
    process.env['GOOGLE_CLOUD_PROJECT'] ??
    process.env['GCLOUD_PROJECT'] ??
    ''
  ).trim();

  const rawDatabaseId = (
    options?.overrideDatabaseId ??
    cfg.firebase.databaseId ??
    ''
  ).trim();

  if (!projectId) {
    throw new FirestoreConnectionConfigError(
      'DATABASE_ID_MISMATCH',
      `FIREBASE_PROJECT_ID ausente. Configure explicitamente "${usesEmulator ? EMULATOR_DEMO_PROJECT_ID : STANDALONE_FIREBASE_PROJECT_ID}".`,
    );
  }

  const isDefaultDb = rawDatabaseId === '(default)';
  if (!rawDatabaseId) {
    throw new FirestoreConnectionConfigError(
      'DATABASE_ID_MISMATCH',
      'FIRESTORE_DATABASE_ID ausente. Informe explicitamente "(default)".',
    );
  }

  // Production NEVER permits emulator or divergent project/database
  if (cfg.isProduction) {
    assertNonProductionFirestoreTarget();
    if (usesEmulator) {
      throw new FirestoreConnectionConfigError(
        'EMULATOR_ACTIVE',
        'Emuladores Firebase são estritamente proibidos em produção.',
      );
    }
    if (projectId !== STANDALONE_FIREBASE_PROJECT_ID || rawDatabaseId !== STANDALONE_FIRESTORE_DATABASE_ID) {
      throw new FirestoreConnectionConfigError(
        'DATABASE_ID_MISMATCH',
        `Produção aceita exclusivamente "${STANDALONE_FIREBASE_PROJECT_ID} / ${STANDALONE_FIRESTORE_DATABASE_ID}". Recebido: "${projectId} / ${rawDatabaseId}".`,
      );
    }
  }

  if (options?.requireOfficialMatch) {
    if (projectId !== OFFICIAL_FIREBASE_PROJECT_ID) {
      throw new FirestoreConnectionConfigError(
        'DATABASE_ID_MISMATCH',
        `Project ID divergente: recebido "${projectId}", esperado "${OFFICIAL_FIREBASE_PROJECT_ID}".`,
      );
    }
    if (rawDatabaseId !== OFFICIAL_FIRESTORE_DATABASE_ID) {
      throw new FirestoreConnectionConfigError(
        'DATABASE_ID_MISMATCH',
        `Database ID divergente: recebido "${rawDatabaseId}", esperado "${OFFICIAL_FIRESTORE_DATABASE_ID}".`,
      );
    }
  } else if (isDefaultDb) {
    if (!options?.allowDefaultDatabase) {
      throw new FirestoreConnectionConfigError(
        'DATABASE_ID_MISMATCH',
        'FIRESTORE_DATABASE_ID="(default)" exige allowDefaultDatabase: true explícito.',
      );
    }
    if (usesEmulator) {
      if (projectId !== EMULATOR_DEMO_PROJECT_ID) {
        throw new FirestoreConnectionConfigError(
          'DATABASE_ID_MISMATCH',
          `Ambiente emulado aceita exclusivamente "${EMULATOR_DEMO_PROJECT_ID} / (default)". Recebido: "${projectId} / (default)".`,
        );
      }
    } else if (projectId !== STANDALONE_FIREBASE_PROJECT_ID) {
      throw new FirestoreConnectionConfigError(
        'DATABASE_ID_MISMATCH',
        `Ambiente real aceita exclusivamente "${STANDALONE_FIREBASE_PROJECT_ID} / (default)". Recebido: "${projectId} / (default)".`,
      );
    }
  } else {
    throw new FirestoreConnectionConfigError(
      'DATABASE_ID_MISMATCH',
      `Banco divergente não autorizado: "${projectId} / ${rawDatabaseId}". Esperado "${usesEmulator ? EMULATOR_DEMO_PROJECT_ID : STANDALONE_FIREBASE_PROJECT_ID} / (default)".`,
    );
  }

  let authSource: FirestoreAuthSource = 'managed_adc';
  if (usesEmulator) {
    authSource = 'emulator_unauthenticated';
  } else if (cfg.firebase.hasServiceAccountCredentials) {
    authSource = 'service_account_env';
  } else if (process.env['GOOGLE_APPLICATION_CREDENTIALS']?.trim()) {
    authSource = 'google_application_credentials_file';
  }

  const detected = detectFirebasePlanModel({
    databaseId: rawDatabaseId,
    projectId,
  });

  const isStarterTierProject = projectId === OFFICIAL_FIREBASE_PROJECT_ID;
  const region =
    cfg.firebase.region ||
    (isStarterTierProject ? OFFICIAL_FIRESTORE_REGION : 'southamerica-east1');

  return {
    projectId,
    databaseId: rawDatabaseId,
    region,
    edition: detected.edition,
    mode: OFFICIAL_FIRESTORE_MODE,
    quotaModel: detected.quotaLabel,
    detectedPlan: detected.detectedPlan,
    authSource,
    usesEmulator,
    isOfficialTarget:
      projectId === OFFICIAL_FIREBASE_PROJECT_ID &&
      rawDatabaseId === OFFICIAL_FIRESTORE_DATABASE_ID,
    isDefaultDatabase: isDefaultDb,
    isStarterTierProject,
  };
}

const cachedApps = new Map<string, { app: App; db: Firestore }>();

/**
 * Centralized Firestore Admin SDK initializer supporting:
 * - Named Enterprise Native databases: `getFirestore(app, databaseId)`
 * - Standalone Standard `(default)` databases: `getFirestore(app)` (only when explicitly configured and allowed)
 *
 * Security invariants:
 * - Never embeds private keys in source code.
 * - Never weakens `firestore.rules`.
 * - Never silently falls back to `(default)` when a named DB is expected.
 */
export function getNamedFirestoreInstance(options?: {
  requireOfficialMatch?: boolean;
  allowDefaultDatabase?: boolean;
  forbidEmulator?: boolean;
  overrideProjectId?: string;
  overrideDatabaseId?: string;
  appName?: string;
}): { app: App; db: Firestore; target: ResolvedFirestoreTarget } {
  if (typeof getFirestore !== 'function' || getFirestore.length < 2) {
    throw new FirestoreConnectionConfigError(
      'SDK_INCOMPATIBLE',
      'A versão instalada de firebase-admin/firestore não oferece suporte à assinatura getFirestore(app, databaseId).',
    );
  }

  const target = resolveNamedFirestoreTarget(options);
  const cfg = getEnvConfig();
  const appName = options?.appName ?? OFFICIAL_ADMIN_APP_NAME;
  const cacheKey = `${appName}:${target.projectId}:${target.databaseId}:${target.authSource}`;

  const cached = cachedApps.get(cacheKey);
  if (cached) {
    return { app: cached.app, db: cached.db, target };
  }

  const existing = getApps().find((a) => a.name === appName);
  let app: App;
  if (existing) {
    app = existing;
  } else if (target.authSource === 'service_account_env') {
    app = initializeApp(
      {
        credential: cert({
          projectId: target.projectId,
          clientEmail: cfg.firebase.clientEmail,
          privateKey: cfg.firebase.privateKey,
        }),
        projectId: target.projectId,
      },
      appName,
    );
  } else {
    // Dedicated Workload Identity / Cloud Run SA (managed ADC), GOOGLE_APPLICATION_CREDENTIALS file, or Emulator
    app = initializeApp(
      {
        projectId: target.projectId,
      },
      appName,
    );
  }

  // CRITICAL: Only omit databaseId when explicitly targeting a standalone "(default)" database.
  const db = target.isDefaultDatabase ? getFirestore(app) : getFirestore(app, target.databaseId);

  cachedApps.set(cacheKey, { app, db });
  return { app, db, target };
}

export interface ReadOnlyDiagnosticReport {
  status: FirestoreDiagnosticStatus;
  checkedAt: string;
  effectiveTarget: string;
  projectId: string;
  databaseId: string;
  region: string;
  regionStatus: 'explicit_configured' | 'expected_unverified' | 'legacy_korte_known';
  edition: string;
  mode: string;
  quotaModel: string;
  detectedPlan: DetectedQuotaPlan;
  authSource: FirestoreAuthSource | 'unknown';
  usesEmulator: boolean;
  isStarterTierProject: boolean;
  sdkCompatible: boolean;
  latencyMs: number | null;
  collectionsCount: number | null;
  collectionIds: string[];
  permissionsSummary: string;
  recommendedAuthNextStep: string;
  writesPerformed: 0;
  errorCode: string | null;
  errorSummary: string | null;
}

function classifyFirestoreError(
  err: unknown,
  projectId: string,
  databaseId: string,
): {
  status: FirestoreDiagnosticStatus;
  code: string;
  summary: string;
} {
  if (err instanceof FirestoreConnectionConfigError) {
    return { status: err.status, code: err.status, summary: err.message };
  }
  const e = err as { code?: unknown; message?: unknown };
  const rawCode = e?.code !== undefined ? String(e.code) : '';
  const msg = e?.message ? String(e.message) : String(err);
  const lower = msg.toLowerCase();

  if (
    rawCode === '7' ||
    lower.includes('permission_denied') ||
    lower.includes('missing or insufficient permissions')
  ) {
    return {
      status: 'PERMISSION_DENIED',
      code: rawCode || 'PERMISSION_DENIED',
      summary:
        'O serviço oficial do Firestore respondeu, mas negou acesso (PERMISSION_DENIED). A identidade atual não possui permissão IAM neste banco/projeto (comum no ambiente Starter Tier sem projeto próprio).',
    };
  }
  if (
    rawCode === '16' ||
    lower.includes('unauthenticated') ||
    lower.includes('could not load the default credentials') ||
    lower.includes('invalid_grant')
  ) {
    return {
      status: 'AUTHENTICATION_FAILED',
      code: rawCode || 'UNAUTHENTICATED',
      summary: 'Falha de autenticação ao obter credenciais válidas para o projeto Firebase.',
    };
  }
  if (
    rawCode === '5' ||
    lower.includes('not_found') ||
    (lower.includes('database') && lower.includes('does not exist'))
  ) {
    return {
      status: 'DATABASE_NOT_FOUND',
      code: rawCode || 'NOT_FOUND',
      summary: `O banco Firestore "${databaseId}" não foi encontrado no projeto "${projectId}".`,
    };
  }
  if (
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('unavailable') ||
    rawCode === '14'
  ) {
    return {
      status: 'ENVIRONMENT_BLOCKED',
      code: rawCode || 'UNAVAILABLE',
      summary: 'Conectividade de rede indisponível para o serviço oficial Firestore.',
    };
  }
  return {
    status: 'ENVIRONMENT_BLOCKED',
    code: rawCode || 'UNKNOWN',
    summary: msg.slice(0, 320),
  };
}

/**
 * Strictly read-only diagnostic targeting standalone `projects/ibarbear/databases/(default)`
 * by default — ZERO automatic fallback to Korte, ELECE, or simulation.
 * Zero writes, zero PII reads, zero metadata-endpoint calls from app code.
 */
export async function diagnoseOfficialFirestoreReadOnly(options?: {
  timeoutMs?: number;
  overrideProjectId?: string;
  overrideDatabaseId?: string;
  allowDefaultDatabase?: boolean;
}): Promise<ReadOnlyDiagnosticReport> {
  const checkedAt = new Date().toISOString();
  const timeoutMs = options?.timeoutMs ?? 8000;
  const sdkCompatible = typeof getFirestore === 'function' && getFirestore.length >= 2;
  const cfg = getEnvConfig();

  const envProjectId = (
    options?.overrideProjectId ??
    process.env['FIREBASE_PROJECT_ID']?.trim() ??
    ''
  ).trim();
  const envDatabaseId = (
    options?.overrideDatabaseId ??
    process.env['FIRESTORE_DATABASE_ID']?.trim() ??
    process.env['FIREBASE_DATABASE_ID']?.trim() ??
    ''
  ).trim();

  // Default strictly to standalone ibarbear/(default). NEVER fall back to Korte automatically.
  const targetProjectId = envProjectId || STANDALONE_FIREBASE_PROJECT_ID;
  const targetDatabaseId = envDatabaseId || STANDALONE_FIRESTORE_DATABASE_ID;
  const effectiveTarget = `projects/${targetProjectId}/databases/${targetDatabaseId}`;
  const isLegacyKorte =
    targetProjectId === OFFICIAL_FIREBASE_PROJECT_ID &&
    targetDatabaseId === OFFICIAL_FIRESTORE_DATABASE_ID;
  const regionStatus: ReadOnlyDiagnosticReport['regionStatus'] = cfg.firebase.region
    ? 'explicit_configured'
    : isLegacyKorte
      ? 'legacy_korte_known'
      : 'expected_unverified';
  const region =
    cfg.firebase.region ||
    (isLegacyKorte ? OFFICIAL_FIRESTORE_REGION : `${STANDALONE_EXPECTED_REGION} (esperada — não verificada)`);

  try {
    const allowDefault =
      options?.allowDefaultDatabase ??
      (targetDatabaseId === '(default)' && targetProjectId === STANDALONE_FIREBASE_PROJECT_ID);

    const { db, target } = getNamedFirestoreInstance({
      requireOfficialMatch: isLegacyKorte,
      allowDefaultDatabase: allowDefault,
      forbidEmulator: true,
      overrideProjectId: targetProjectId,
      overrideDatabaseId: targetDatabaseId,
      appName: isLegacyKorte ? 'ibarbear-korte-diagnose-ro' : 'ibarbear-standalone-diagnose-ro',
    });

    const started = Date.now();
    const listPromise = db.listCollections();
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error('TIMEOUT: Diagnóstico read-only excedeu o limite de tempo.')),
        timeoutMs,
      ),
    );
    const cols = await Promise.race([listPromise, timeoutPromise]);
    const latencyMs = Date.now() - started;

    return {
      status: 'CONNECTED_REAL_FIRESTORE',
      checkedAt,
      effectiveTarget,
      projectId: target.projectId,
      databaseId: target.databaseId,
      region,
      regionStatus,
      edition: target.edition,
      mode: target.mode,
      quotaModel: target.quotaModel,
      detectedPlan: target.detectedPlan,
      authSource: target.authSource,
      usesEmulator: false,
      isStarterTierProject: target.isStarterTierProject,
      sdkCompatible,
      latencyMs,
      collectionsCount: cols.length,
      collectionIds: cols.map((c) => c.id).slice(0, 100),
      permissionsSummary: 'Leitura confirmada via listCollections() (nenhuma escrita realizada).',
      recommendedAuthNextStep: 'Nenhuma ação de autenticação imediata necessária para leitura neste ambiente.',
      writesPerformed: 0,
      errorCode: null,
      errorSummary: null,
    };
  } catch (err) {
    const detected = detectFirebasePlanModel({
      projectId: targetProjectId,
      databaseId: targetDatabaseId,
    });
    const classified = classifyFirestoreError(err, targetProjectId, targetDatabaseId);
    const authSource: FirestoreAuthSource = process.env['FIREBASE_CLIENT_EMAIL']?.trim()
      ? 'service_account_env'
      : process.env['GOOGLE_APPLICATION_CREDENTIALS']?.trim()
        ? 'google_application_credentials_file'
        : 'managed_adc';

    const permissionsSummary =
      classified.status === 'PERMISSION_DENIED'
        ? `A identidade atual (${authSource}) NÃO possui permissão IAM de leitura em ${effectiveTarget}.`
        : classified.status === 'AUTHENTICATION_FAILED'
          ? `Credenciais ausentes ou inválidas para ${effectiveTarget}.`
          : `Sem confirmação de permissões em ${effectiveTarget} (${classified.status}).`;

    return {
      status: classified.status,
      checkedAt,
      effectiveTarget,
      projectId: targetProjectId,
      databaseId: targetDatabaseId,
      region,
      regionStatus,
      edition: detected.edition,
      mode: OFFICIAL_FIRESTORE_MODE,
      quotaModel: detected.quotaLabel,
      detectedPlan: detected.detectedPlan,
      authSource,
      usesEmulator: Boolean(process.env['FIRESTORE_EMULATOR_HOST']?.trim()),
      isStarterTierProject: targetProjectId === OFFICIAL_FIREBASE_PROJECT_ID,
      sdkCompatible,
      latencyMs: null,
      collectionsCount: null,
      collectionIds: [],
      permissionsSummary,
      recommendedAuthNextStep:
        'Execute localmente scripts/diagnose-ibarbear.ps1 com ADC (gcloud auth application-default login) ou use conta de serviço dedicada com roles/datastore.user no backend definitivo. NUNCA conceda acesso à conta compartilhada ais-sandbox, Owner ou Editor.',
      writesPerformed: 0,
      errorCode: classified.code,
      errorSummary: classified.summary,
    };
  }
}

function readPackageVersion(pkg: string): string {
  try {
    const raw = fs.readFileSync(`node_modules/${pkg}/package.json`, 'utf8');
    return (JSON.parse(raw) as { version?: string }).version || 'unknown';
  } catch {
    return 'not_installed';
  }
}

function checkJavaAndFirebaseCli(): {
  javaInstalled: boolean;
  javaVersion: string | null;
  firebaseCliInstalled: boolean;
  firebaseCliVersion: string | null;
} {
  let javaInstalled = false;
  let javaVersion: string | null = null;
  try {
    const out = execSync('java -version 2>&1', { encoding: 'utf8', timeout: 5000 }).trim();
    javaInstalled = out.length > 0;
    javaVersion = out.split('\n')[0] || null;
  } catch {
    javaInstalled = false;
    javaVersion = null;
  }

  let firebaseCliInstalled = false;
  let firebaseCliVersion: string | null = null;
  try {
    const out = execSync('firebase --version 2>/dev/null', {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    firebaseCliInstalled = out.length > 0;
    firebaseCliVersion = out || null;
  } catch {
    firebaseCliInstalled = false;
    firebaseCliVersion = null;
  }

  return { javaInstalled, javaVersion, firebaseCliInstalled, firebaseCliVersion };
}

export interface FirebaseDoctorReport {
  checkedAt: string;
  appVersion: string;
  databaseProvider: string;
  appEnv: string;
  nativeAiStudioProvisioningLimitation: string;
  preferredStandaloneTarget: {
    name: string;
    projectId: string;
    suggestedAlternatives: readonly string[];
    desiredPlan: 'Spark (gratuito)';
    desiredEdition: 'Standard';
    desiredMode: 'Native';
    desiredDatabaseId: '(default)';
    desiredAnalytics: 'desativado inicialmente';
    desiredBilling: 'desativado';
    recommendedRegion: RegionRecommendation;
  };
  regions: RegionRecommendation[];
  envPresence: Record<string, boolean | string>;
  sdkVersions: Record<string, string>;
  tooling: ReturnType<typeof checkJavaAndFirebaseCli>;
  schemaCoverage: {
    rootCollections: number;
    barbershopSubcollections: number;
    totalCanonicalPaths: number;
    firestoreRulesExists: boolean;
    firestoreIndexesExists: boolean;
    blueprintExists: boolean;
    emulatorConfigExists: boolean;
  };
  securityChecks: {
    noHardcodedPrivateKeyInEnvExample: boolean;
    postgresStillDefaultProvider: boolean;
    productionFirestoreBlocked: boolean;
    leastPrivilegeStrategy: string;
  };
  connectivity: ReadOnlyDiagnosticReport;
}

export async function runFirebaseDoctor(): Promise<FirebaseDoctorReport> {
  const cfg = getEnvConfig();
  const tooling = checkJavaAndFirebaseCli();
  const targetProjectId = cfg.firebase.projectId || STANDALONE_FIREBASE_PROJECT_ID;
  const targetDatabaseId = cfg.firebase.databaseId || STANDALONE_FIRESTORE_DATABASE_ID;
  const connectivity = await diagnoseOfficialFirestoreReadOnly({
    timeoutMs: 8000,
    overrideProjectId: targetProjectId,
    overrideDatabaseId: targetDatabaseId,
    allowDefaultDatabase:
      targetDatabaseId === '(default)' && targetProjectId === STANDALONE_FIREBASE_PROJECT_ID,
  });
  const regions = getRecommendedFirebaseRegions();

  let noHardcodedPrivateKeyInEnvExample = true;
  try {
    const envEx = fs.readFileSync('.env.example', 'utf8');
    noHardcodedPrivateKeyInEnvExample = !envEx.includes('BEGIN PRIVATE KEY');
  } catch {
    noHardcodedPrivateKeyInEnvExample = true;
  }

  return {
    checkedAt: new Date().toISOString(),
    appVersion: cfg.appVersion,
    databaseProvider: cfg.databaseProvider,
    appEnv: cfg.appEnv,
    nativeAiStudioProvisioningLimitation:
      'A ferramenta nativa ProvisionFirebase do Google AI Studio provisiona exclusivamente bancos Firestore Enterprise Edition (AI Shared Quota) e não cria um projeto Firebase independente Spark Standard Edition (default) fora do Starter Tier com Analytics/faturamento desativados.',
    preferredStandaloneTarget: {
      name: PREFERRED_STANDALONE_PROJECT_NAME,
      projectId: PREFERRED_STANDALONE_PROJECT_ID,
      suggestedAlternatives: FALLBACK_STANDALONE_PROJECT_IDS,
      desiredPlan: 'Spark (gratuito)',
      desiredEdition: 'Standard',
      desiredMode: 'Native',
      desiredDatabaseId: '(default)',
      desiredAnalytics: 'desativado inicialmente',
      desiredBilling: 'desativado',
      recommendedRegion: regions[0],
    },
    regions,
    envPresence: {
      DATABASE_PROVIDER: cfg.databaseProvider,
      APP_ENV: cfg.appEnv,
      FIREBASE_PROJECT_ID: Boolean(cfg.firebase.projectId),
      FIRESTORE_DATABASE_ID: Boolean(cfg.firebase.databaseId),
      FIREBASE_PLAN_MODE: cfg.firebase.planMode,
      FIREBASE_EDITION: cfg.firebase.edition,
      FIREBASE_REGION: cfg.firebase.region || '(auto)',
      FIREBASE_CLIENT_EMAIL: cfg.firebase.clientEmailConfigured,
      FIREBASE_PRIVATE_KEY: cfg.firebase.privateKeyConfigured,
      GOOGLE_APPLICATION_CREDENTIALS: Boolean(
        process.env['GOOGLE_APPLICATION_CREDENTIALS']?.trim(),
      ),
      FIRESTORE_EMULATOR_HOST: Boolean(cfg.firebase.emulatorHost),
    },
    sdkVersions: {
      firebaseAdmin: readPackageVersion('firebase-admin'),
      googleCloudFirestore: readPackageVersion('@google-cloud/firestore'),
      firebaseClient: readPackageVersion('firebase'),
      rulesUnitTesting: readPackageVersion('@firebase/rules-unit-testing'),
      eslintSecurityRules: readPackageVersion('@firebase/eslint-plugin-security-rules'),
    },
    tooling,
    schemaCoverage: {
      rootCollections: ROOT_FIRESTORE_COLLECTIONS.length,
      barbershopSubcollections: BARBERSHOP_SUBCOLLECTION_SPECS.length,
      totalCanonicalPaths:
        ROOT_FIRESTORE_COLLECTIONS.length + BARBERSHOP_SUBCOLLECTION_SPECS.length,
      firestoreRulesExists: fs.existsSync('firestore.rules'),
      firestoreIndexesExists: fs.existsSync('firestore.indexes.json'),
      blueprintExists: fs.existsSync('firebase-blueprint.json'),
      emulatorConfigExists: fs.existsSync('firebase.json'),
    },
    securityChecks: {
      noHardcodedPrivateKeyInEnvExample,
      postgresStillDefaultProvider: false,
      productionFirestoreBlocked: !cfg.allowProductionFirestore,
      leastPrivilegeStrategy:
        'Em produção/homologação própria, usar conta de serviço dedicada do projeto ibarbear apenas com roles/datastore.user — nunca Owner, Editor ou a conta compartilhada ais-sandbox.',
    },
    connectivity,
  };
}
