/**
 * Regression tests for production release gate, strict env separation,
 * independent MFA/session secrets, and Firestore project/database allowlists.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  assertStartupEnvironment,
  getEnvironmentReadiness,
  loadEnvironmentConfig,
} from '../src/config/env.ts';
import { resolveNamedFirestoreTarget } from '../src/database/providers/firestore/connection.ts';

const VALID_PROD_BASE = {
  NODE_ENV: 'production',
  APP_ENV: 'production',
  DATABASE_PROVIDER: 'firestore',
  ALLOW_PRODUCTION_FIRESTORE: 'true',
  FIREBASE_PROJECT_ID: 'ibarbear',
  FIRESTORE_DATABASE_ID: '(default)',
  FIREBASE_CLIENT_EMAIL: 'svc@ibarbear.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: 'placeholder-test-value-not-a-real-key',
  APP_URL: 'https://ibarbear.com',
  SESSION_SIGNING_SECRET: 'session-secret-independent-minimum-32-bytes-01',
  ADMIN_MFA_ENCRYPTION_KEY: 'mfa-key-independent-minimum-32-bytes-value-02',
  SMTP_HOST: 'smtp.example.com',
  SMTP_FROM_EMAIL: 'no-reply@ibarbear.com',
  STRICT_ENV_VALIDATION: 'false',
};

const ENV_KEYS = [
  'NODE_ENV',
  'APP_ENV',
  'DATABASE_PROVIDER',
  'ALLOW_PRODUCTION_FIRESTORE',
  'ALLOW_IN_MEMORY_FIRESTORE_TEST',
  'FIREBASE_PROJECT_ID',
  'FIRESTORE_DATABASE_ID',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'APP_URL',
  'SESSION_SIGNING_SECRET',
  'ADMIN_MFA_ENCRYPTION_KEY',
  'SMTP_HOST',
  'SMTP_FROM_EMAIL',
  'STRICT_ENV_VALIDATION',
  'K_SERVICE',
  'K_REVISION',
];

const ORIGINAL = new Map<string, string | undefined>(ENV_KEYS.map((k) => [k, process.env[k]]));

function applyEnv(overrides: Record<string, string | undefined>) {
  for (const k of ENV_KEYS) {
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) process.env[k] = v;
  }
}

afterEach(() => {
  for (const [k, v] of ORIGINAL.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Production release gate & Firestore target allowlist', () => {
  it('1. blocks production startup when ALLOW_PRODUCTION_FIRESTORE=false even with STRICT_ENV_VALIDATION=false', () => {
    applyEnv({ ...VALID_PROD_BASE, ALLOW_PRODUCTION_FIRESTORE: 'false', STRICT_ENV_VALIDATION: 'false' });
    assert.throws(() => assertStartupEnvironment(), /ALLOW_PRODUCTION_FIRESTORE=true/);
  });

  it('2. allows authorized production targeting strictly ibarbear / (default)', () => {
    applyEnv(VALID_PROD_BASE);
    const cfg = assertStartupEnvironment();
    assert.equal(cfg.isProduction, true);
    assert.equal(cfg.allowProductionFirestore, true);

    const target = resolveNamedFirestoreTarget({ allowDefaultDatabase: true });
    assert.equal(target.projectId, 'ibarbear');
    assert.equal(target.databaseId, '(default)');
  });

  it('3. blocks emulator, in-memory DB, divergent project, and non-(default) database in production', () => {
    applyEnv({ ...VALID_PROD_BASE, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });
    assert.throws(() => assertStartupEnvironment(), /emuladores/i);

    applyEnv({ ...VALID_PROD_BASE, FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' });
    assert.throws(() => assertStartupEnvironment(), /emuladores/i);

    applyEnv({ ...VALID_PROD_BASE, ALLOW_IN_MEMORY_FIRESTORE_TEST: 'true' });
    assert.throws(() => assertStartupEnvironment(), /memória/i);

    applyEnv({ ...VALID_PROD_BASE, FIREBASE_PROJECT_ID: 'outro-projeto' });
    assert.throws(() => assertStartupEnvironment(), /FIREBASE_PROJECT_ID/);

    applyEnv({ ...VALID_PROD_BASE, FIRESTORE_DATABASE_ID: 'custom-db' });
    assert.throws(() => assertStartupEnvironment(), /FIRESTORE_DATABASE_ID/);
  });

  it('4. blocks weak SESSION_SIGNING_SECRET, weak ADMIN_MFA_ENCRYPTION_KEY, and identical keys', () => {
    applyEnv({ ...VALID_PROD_BASE, SESSION_SIGNING_SECRET: 'too-short' });
    assert.throws(() => assertStartupEnvironment(), /SESSION_SIGNING_SECRET/);

    applyEnv({ ...VALID_PROD_BASE, ADMIN_MFA_ENCRYPTION_KEY: 'short' });
    assert.throws(() => assertStartupEnvironment(), /ADMIN_MFA_ENCRYPTION_KEY/);

    applyEnv({
      ...VALID_PROD_BASE,
      ADMIN_MFA_ENCRYPTION_KEY: VALID_PROD_BASE.SESSION_SIGNING_SECRET,
    });
    assert.throws(() => assertStartupEnvironment(), /não pode ser igual/i);
  });

  it('5. allows demo-ibarbear/(default) exclusively in emulator mode and rejects divergent projects', () => {
    applyEnv({
      APP_ENV: 'test',
      DATABASE_PROVIDER: 'firestore',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      FIREBASE_PROJECT_ID: 'demo-ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
    });
    const emuTarget = resolveNamedFirestoreTarget({ allowDefaultDatabase: true });
    assert.equal(emuTarget.projectId, 'demo-ibarbear');
    assert.equal(emuTarget.databaseId, '(default)');

    applyEnv({
      APP_ENV: 'test',
      DATABASE_PROVIDER: 'firestore',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      FIREBASE_PROJECT_ID: 'ibarbear',
      FIRESTORE_DATABASE_ID: '(default)',
    });
    assert.throws(() => resolveNamedFirestoreTarget({ allowDefaultDatabase: true }), /demo-ibarbear/);

    const readiness = getEnvironmentReadiness(loadEnvironmentConfig(VALID_PROD_BASE));
    assert.equal(readiness.productionReady, true);
    assert.equal(readiness.features.productionReleaseGateOpen, true);
  });

  it('6. Cloud Run container without APP_ENV/ALLOW_PRODUCTION_FIRESTORE boots in homologation mode, while explicit production stays blocked', () => {
    applyEnv({
      NODE_ENV: 'production',
      K_SERVICE: 'ibarbear-studio',
      K_REVISION: 'ibarbear-studio-00017-hqn',
    });
    const cfg = assertStartupEnvironment();
    assert.equal(cfg.appEnv, 'homologation');
    assert.equal(cfg.isProduction, false);

    // Explicit APP_ENV=production on Cloud Run MUST remain blocked
    applyEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      K_SERVICE: 'ibarbear-studio',
      K_REVISION: 'ibarbear-studio-00017-hqn',
      STRICT_ENV_VALIDATION: 'false',
    });
    assert.throws(() => assertStartupEnvironment(), /ALLOW_PRODUCTION_FIRESTORE=true/);

    // Explicit ALLOW_PRODUCTION_FIRESTORE=false on Cloud Run MUST remain blocked
    applyEnv({
      NODE_ENV: 'production',
      ALLOW_PRODUCTION_FIRESTORE: 'false',
      K_SERVICE: 'ibarbear-studio',
      K_REVISION: 'ibarbear-studio-00017-hqn',
    });
    assert.throws(() => assertStartupEnvironment(), /ALLOW_PRODUCTION_FIRESTORE=true/);
  });
});
