import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  getEnvironmentReadiness,
  loadEnvironmentConfig,
  resolveAppEnvironment,
} from '../config/env.ts';
import {
  buildOtpAuthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashSensitiveToken,
  verifyTotpCode,
} from './totp.ts';
import {
  validateMercadoPagoPaymentMatch,
  verifyMercadoPagoSignature,
} from './mercadopago.ts';
import { maskEmail, redactSensitiveData, redactStringSecrets } from '../lib/logger.ts';

test('Env manager distinguishes development, test, homologation, and production', () => {
  assert.equal(resolveAppEnvironment({ NODE_ENV: 'development' }), 'development');
  assert.equal(resolveAppEnvironment({ NODE_ENV: 'test' }), 'test');
  assert.equal(resolveAppEnvironment({ APP_ENV: 'homologation', NODE_ENV: 'production' }), 'homologation');
  assert.equal(resolveAppEnvironment({ APP_ENV: 'production', NODE_ENV: 'production' }), 'production');
});

test('Env readiness flags missing critical variables in production without failing non-prod', () => {
  const prodIncomplete = loadEnvironmentConfig({
    NODE_ENV: 'production',
    APP_ENV: 'production',
    DATABASE_PROVIDER: 'firestore',
    MERCADOPAGO_ACCESS_TOKEN: 'TEST-123',
  });
  const readiness = getEnvironmentReadiness(prodIncomplete);
  assert.equal(prodIncomplete.superadmin.allowPublicClaim, false);
  assert.equal(prodIncomplete.mercadoPago.autoActivationAllowed, false);
  assert.equal(readiness.productionReady, false);
  assert.ok(readiness.missingRequiredForProduction.some((m) => m.includes('ALLOW_PRODUCTION_FIRESTORE')));
  assert.ok(readiness.missingRequiredForProduction.some((m) => m.includes('SESSION_SIGNING_SECRET')));
  assert.ok(readiness.missingRequiredForProduction.some((m) => m.includes('MERCADOPAGO_WEBHOOK_SECRET')));
  assert.equal(readiness.features.publicSuperadminClaimBlocked, true);
  assert.equal(readiness.features.transactionalEmailMode, 'unconfigured_blocked');

  const prodReady = loadEnvironmentConfig({
    NODE_ENV: 'production',
    APP_ENV: 'production',
    DATABASE_PROVIDER: 'firestore',
    ALLOW_PRODUCTION_FIRESTORE: 'true',
    FIREBASE_PROJECT_ID: 'ibarbear',
    FIRESTORE_DATABASE_ID: '(default)',
    FIREBASE_CLIENT_EMAIL: 'svc@ibarbear.iam.gserviceaccount.com',
    FIREBASE_PRIVATE_KEY: 'placeholder-test-value-not-a-real-key',
    APP_URL: 'https://ibarbear.com',
    SESSION_SIGNING_SECRET: 'a-very-strong-production-secret-at-least-32-chars',
    ADMIN_MFA_ENCRYPTION_KEY: 'an-independent-mfa-encryption-key-at-least-32-chars',
    SMTP_HOST: 'smtp.resend.com',
    SMTP_FROM_EMAIL: 'no-reply@ibarbear.com',
    MERCADOPAGO_ACCESS_TOKEN: 'APP_USR-123',
    MERCADOPAGO_WEBHOOK_SECRET: 'whsec-123456',
  });
  const readyState = getEnvironmentReadiness(prodReady);
  assert.equal(readyState.productionReady, true);
  assert.equal(readyState.features.mercadoPagoWebhookAutoActivation, true);
  assert.equal(readyState.features.transactionalEmailMode, 'smtp');
  assert.equal(readyState.features.productionReleaseGateOpen, true);

  assert.throws(() =>
    loadEnvironmentConfig({
      APP_ENV: 'homologation',
      DATABASE_PROVIDER: 'postgres',
    }),
  );
});

test('RFC 6238 TOTP generation, verification, encryption, and recovery codes', () => {
  const secret = generateTotpSecret();
  assert.ok(secret.length >= 26);

  const now = 1_760_000_000_000;
  const code = generateTotpCode(secret, now);
  assert.match(code, /^\d{6}$/);
  assert.equal(verifyTotpCode(secret, code, now), true);
  assert.equal(verifyTotpCode(secret, code, now + 30_000), true); // +-1 window tolerance
  assert.equal(verifyTotpCode(secret, '000000', now + 180_000), false);

  const uri = buildOtpAuthUri('IBarbear Admin', 'ops@ibarbear.com.br', secret);
  assert.ok(uri.startsWith('otpauth://totp/'));
  assert.ok(uri.includes(`secret=${secret}`));

  const enc = encryptMfaSecret(secret, 'master-key-for-testing-32-bytes-ok');
  assert.notEqual(enc, secret);
  assert.equal(decryptMfaSecret(enc, 'master-key-for-testing-32-bytes-ok'), secret);
  assert.equal(decryptMfaSecret(enc, 'wrong-key'), null);

  const recovery = generateRecoveryCodes(6);
  assert.equal(recovery.length, 6);
  assert.equal(hashSensitiveToken(recovery[0]), hashSensitiveToken(` ${recovery[0]} `));
});

test('Mercado Pago HMAC signature verification enforces valid manifest, timestamp window, and secret', () => {
  const secret = 'mp_webhook_secret_test';
  const nowMs = 1_760_000_000_000;
  const tsSec = Math.floor(nowMs / 1000);
  const dataId = '99887766';
  const requestId = 'req-abc-123';
  const manifest = `id:${dataId};request-id:${requestId};ts:${tsSec};`;
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

  const valid = verifyMercadoPagoSignature({
    signatureHeader: `ts=${tsSec},v1=${v1}`,
    requestId,
    dataId,
    webhookSecret: secret,
    nowMs,
  });
  assert.equal(valid.valid, true);

  const tampered = verifyMercadoPagoSignature({
    signatureHeader: `ts=${tsSec},v1=${'0'.repeat(64)}`,
    requestId,
    dataId,
    webhookSecret: secret,
    nowMs,
  });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, 'invalid_hmac');

  const expired = verifyMercadoPagoSignature({
    signatureHeader: `ts=${tsSec - 3600},v1=${v1}`,
    requestId,
    dataId,
    webhookSecret: secret,
    nowMs,
    toleranceSeconds: 900,
  });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, 'expired_timestamp');
});

test('Mercado Pago payment match blocks wrong currency, underpayment, collector mismatch, and out-of-order downgrade', () => {
  assert.equal(
    validateMercadoPagoPaymentMatch({
      paymentStatus: 'approved',
      currencyId: 'USD',
      transactionAmount: 59.9,
      expectedAmountCents: 5990,
      currentLocalStatus: 'pending',
    }).allowed,
    false,
  );

  assert.equal(
    validateMercadoPagoPaymentMatch({
      paymentStatus: 'approved',
      currencyId: 'BRL',
      transactionAmount: 10,
      expectedAmountCents: 5990,
      currentLocalStatus: 'pending',
    }).allowed,
    false,
  );

  assert.equal(
    validateMercadoPagoPaymentMatch({
      paymentStatus: 'approved',
      currencyId: 'BRL',
      transactionAmount: 59.9,
      collectorId: '999999',
      expectedCollectorId: '123456',
      expectedAmountCents: 5990,
      currentLocalStatus: 'pending',
    }).allowed,
    false,
  );

  assert.equal(
    validateMercadoPagoPaymentMatch({
      paymentStatus: 'pending',
      currentLocalStatus: 'approved',
      expectedAmountCents: 5990,
    }).reason,
    'already_approved_idempotent',
  );

  const ok = validateMercadoPagoPaymentMatch({
    paymentStatus: 'approved',
    currencyId: 'BRL',
    transactionAmount: 59.9,
    collectorId: '123456',
    expectedCollectorId: '123456',
    expectedAmountCents: 5990,
    currentLocalStatus: 'pending',
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.nextStatus, 'approved');
});

test('Structured logger redacts sensitive keys, tokens, and masks emails', () => {
  assert.equal(maskEmail('barbeiro@studio.com'), 'ba***@studio.com');
  assert.equal(
    redactStringSecrets('Authorization Bearer abc.def.ghi and kt.abc_123.xyz_456'),
    'Authorization Bearer [REDACTED] and kt.[REDACTED]',
  );

  const sanitized = redactSensitiveData({
    email: 'owner@barbershop.com',
    password: 'MySecretPassword123',
    webhookSecret: 'whsec_999',
    nested: {
      token: 'kt.part1.part2',
      note: 'Bearer supersecrettoken',
    },
  }) as Record<string, unknown>;

  assert.equal(sanitized['email'], 'ow***@barbershop.com');
  assert.equal(sanitized['password'], '[REDACTED]');
  assert.equal(sanitized['webhookSecret'], '[REDACTED]');
  const nested = sanitized['nested'] as Record<string, unknown>;
  assert.equal(nested['token'], '[REDACTED]');
  assert.equal(nested['note'], 'Bearer [REDACTED]');
});
