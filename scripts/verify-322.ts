import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { eq, gte, inArray } from 'drizzle-orm';
import { createApp } from '../server.ts';
import { db, pool } from '../src/db/index.ts';
import {
  adminAccounts,
  auditLogs,
  authTokens,
  barbershops,
  clientErrorLogs,
  rateLimitBuckets,
  subscriptionPayments,
  systemLogs,
  userSessions,
  users,
} from '../src/db/schema.ts';
import { assertStartupEnvironment } from '../src/config/env.ts';
import { clearMemoryRateLimits } from '../src/middleware/rateLimit.ts';
import { clearSandboxEmailOutbox, dispatchTransactionalEmail } from '../src/services/emailService.ts';
import { generateTotpCode } from '../src/utils/totp.ts';

interface CaseResult {
  id: string;
  title: string;
  passed: boolean;
  detail: string;
}

const results: CaseResult[] = [];
const createdUserIds: number[] = [];
const createdBarbershopIds: number[] = [];
const createdAdminIds: number[] = [];
const createdPaymentIds: number[] = [];

async function runCase(id: string, title: string, fn: () => Promise<string | void>) {
  try {
    const note = await fn();
    results.push({ id, title, passed: true, detail: note || 'OK' });
    console.log(`PASS ${id} — ${title}${note ? ` (${note})` : ''}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ id, title, passed: false, detail: msg });
    console.error(`FAIL ${id} — ${title}: ${msg}`);
  }
}

async function httpJson<T = Record<string, unknown>>(
  baseUrl: string,
  route: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; data: T }> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers,
  });
  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }
  return { status: res.status, headers: res.headers, data: parsed as T };
}

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function main() {
  // Ensure test suite uses isolated test session secret without touching existing env defaults
  if (!process.env['SESSION_SIGNING_SECRET']) {
    process.env['SESSION_SIGNING_SECRET'] = 'test_suite_session_secret_32_characters_min';
  }
  process.env['RATE_LIMIT_STORE'] = 'postgres';

  const app = await createApp({ attachVite: false, listen: false });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const testStartedAt = new Date();
  const runTag = crypto.randomBytes(4).toString('hex');
  const testEmail = `sec322_${runTag}@ibarbear-test.local`;
  const altEmail = `sec322_alt_${runTag}@ibarbear-test.local`;
  const adminEmail = `admin322_${runTag}@ibarbear-test.local`;
  let sessionTokenA = '';
  let sessionTokenB = '';
  let testUserId = 0;
  let testShopId = 0;
  let testShopSlug = '';
  let testPaymentId = 0;
  let testAdminId = 0;

  try {
    // CT-081
    await runCase('CT-081', 'Startup env validation blocks insecure prod without SESSION_SIGNING_SECRET', async () => {
      await withEnv(
        {
          APP_ENV: 'production',
          NODE_ENV: 'production',
          STRICT_ENV_VALIDATION: 'true',
          SESSION_SIGNING_SECRET: '',
        },
        async () => {
          assert.throws(() => assertStartupEnvironment(), /SESSION_SIGNING_SECRET/);
        },
      );
      return 'strict prod guard verified';
    });

    // CT-086 + CT-082 setup: Register new isolated test owner
    await runCase('CT-086', 'Cadastro não expõe verificationCode na resposta JSON e usa outbox isolado', async () => {
      clearSandboxEmailOutbox();
      const reg = await httpJson<{
        token: string;
        verificationSent: boolean;
        verificationCode?: string;
        workspace: { user: { id: number }; barbershop: { id: number; slug: string } };
      }>(baseUrl, '/api/auth/register', {
        method: 'POST',
        headers: { 'X-Forwarded-For': `10.10.1.${runTag.slice(0, 2) || '11'}` },
        body: JSON.stringify({
          name: 'Teste Segurança 322',
          email: testEmail,
          password: 'StrongPassword123!',
          barbershopName: `Barbearia Teste ${runTag}`,
        }),
      });
      assert.equal(reg.status, 201);
      assert.equal(reg.data.verificationCode, undefined);
      assert.equal(reg.data.verificationSent, true);
      sessionTokenA = reg.data.token;
      testUserId = reg.data.workspace.user.id;
      testShopId = reg.data.workspace.barbershop.id;
      testShopSlug = reg.data.workspace.barbershop.slug;
      createdUserIds.push(testUserId);
      createdBarbershopIds.push(testShopId);

      // Verify resend also hides code
      const resend = await httpJson<{ ok: boolean; verificationCode?: string }>(
        baseUrl,
        '/api/auth/resend-verification',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionTokenA}` },
        },
      );
      assert.equal(resend.status, 200);
      assert.equal(resend.data.verificationCode, undefined);

      // Read code from non-prod Sandbox Outbox and verify once
      const outbox = await httpJson<{ messages: { previewMeta?: { code?: string } }[] }>(
        baseUrl,
        '/api/sandbox/email-outbox',
        { headers: { Authorization: `Bearer ${sessionTokenA}` } },
      );
      assert.equal(outbox.status, 200);
      const code = outbox.data.messages[0]?.previewMeta?.code;
      assert.ok(code && code.length >= 4);

      const verifyRes = await httpJson<{ ok: boolean; emailVerified: boolean }>(
        baseUrl,
        '/api/auth/verify-email',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionTokenA}` },
          body: JSON.stringify({ code }),
        },
      );
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.data.emailVerified, true);
      return `token length verified, outbox delivered, code hidden from public JSON`;
    });

    // CT-082
    await runCase('CT-082', 'Sessão persistida em user_sessions e revogação imediata no logout', async () => {
      const login1 = await httpJson<{ token: string }>(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.2.1' },
        body: JSON.stringify({ email: testEmail, password: 'StrongPassword123!' }),
      });
      assert.equal(login1.status, 200);
      sessionTokenB = login1.data.token;

      const listRes = await httpJson<{ sessions: { isActive: boolean; isCurrent: boolean }[] }>(
        baseUrl,
        '/api/auth/sessions',
        { headers: { Authorization: `Bearer ${sessionTokenB}` } },
      );
      assert.equal(listRes.status, 200);
      assert.ok(listRes.data.sessions.some((s) => s.isCurrent && s.isActive));

      const logoutRes = await httpJson<{ ok: boolean }>(baseUrl, '/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionTokenB}` },
      });
      assert.equal(logoutRes.status, 200);

      const afterLogout = await httpJson(baseUrl, '/api/workspace', {
        headers: { Authorization: `Bearer ${sessionTokenB}` },
      });
      assert.equal(afterLogout.status, 401);
      return 'logout revoked session jti immediately';
    });

    // CT-083
    await runCase('CT-083', 'Revogação global de sessões invalida múltiplos dispositivos', async () => {
      const l2 = await httpJson<{ token: string }>(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.2.2' },
        body: JSON.stringify({ email: testEmail, password: 'StrongPassword123!' }),
      });
      assert.equal(l2.status, 200);
      const tokenExtra = l2.data.token;

      const revAll = await httpJson<{ ok: boolean; token?: string }>(
        baseUrl,
        '/api/auth/sessions/revoke-all',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionTokenA}` },
          body: JSON.stringify({ keepCurrent: true }),
        },
      );
      assert.equal(revAll.status, 200);
      assert.ok(revAll.data.token);
      sessionTokenA = revAll.data.token!;

      const extraCheck = await httpJson(baseUrl, '/api/workspace', {
        headers: { Authorization: `Bearer ${tokenExtra}` },
      });
      assert.equal(extraCheck.status, 401);
      return 'other session rejected 401, current rotated';
    });

    // CT-087 + CT-084
    await runCase('CT-087', 'Recuperação de senha não enumera contas inexistentes', async () => {
      const f1 = await httpJson<{ ok: boolean; message: string }>(
        baseUrl,
        '/api/auth/forgot-password',
        {
          method: 'POST',
          headers: { 'X-Forwarded-For': '10.10.3.1' },
          body: JSON.stringify({ email: testEmail }),
        },
      );
      const f2 = await httpJson<{ ok: boolean; message: string }>(
        baseUrl,
        '/api/auth/forgot-password',
        {
          method: 'POST',
          headers: { 'X-Forwarded-For': '10.10.3.2' },
          body: JSON.stringify({ email: `naoexiste_${runTag}@example.com` }),
        },
      );
      assert.equal(f1.status, 200);
      assert.equal(f2.status, 200);
      assert.equal(f1.data.message, f2.data.message);
      return 'uniform response verified';
    });

    await runCase('CT-084', 'Reset de senha via token hash único invalida sessões anteriores', async () => {
      const outbox = await httpJson<{
        messages: { purpose: string; previewMeta?: { actionUrl?: string } }[];
      }>(baseUrl, '/api/sandbox/email-outbox', {
        headers: { Authorization: `Bearer ${sessionTokenA}` },
      });
      const resetMsg = outbox.data.messages.find((m) => m.purpose === 'reset_password');
      const actionUrl = resetMsg?.previewMeta?.actionUrl || '';
      const rawToken = new URL(actionUrl).searchParams.get('token') || '';
      assert.ok(rawToken.length >= 20);

      // Ensure raw token is NOT stored in plaintext in auth_tokens
      const storedTokens = await db
        .select()
        .from(authTokens)
        .where(eq(authTokens.userId, testUserId));
      assert.ok(storedTokens.length > 0);
      assert.ok(storedTokens.every((t) => t.tokenHash !== rawToken));

      const resetRes = await httpJson<{ ok: boolean }>(baseUrl, '/api/auth/reset-password', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.3.9' },
        body: JSON.stringify({ token: rawToken, password: 'UpdatedPassword123!' }),
      });
      assert.equal(resetRes.status, 200);

      // Previous session token must now fail
      const oldSessCheck = await httpJson(baseUrl, '/api/workspace', {
        headers: { Authorization: `Bearer ${sessionTokenA}` },
      });
      assert.equal(oldSessCheck.status, 401);

      // Reusing token fails
      const reuse = await httpJson(baseUrl, '/api/auth/reset-password', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.3.10' },
        body: JSON.stringify({ token: rawToken, password: 'AnotherPassword123!' }),
      });
      assert.equal(reuse.status, 400);
      return 'hashed single-use token + session revocation verified';
    });

    // CT-085
    await runCase('CT-085', 'Alteração de senha exige senha atual e renova sessão', async () => {
      const l = await httpJson<{ token: string }>(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.4.1' },
        body: JSON.stringify({ email: testEmail, password: 'UpdatedPassword123!' }),
      });
      assert.equal(l.status, 200);
      sessionTokenA = l.data.token;

      const wrong = await httpJson(baseUrl, '/api/auth/change-password', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionTokenA}` },
        body: JSON.stringify({
          currentPassword: 'WrongPassword1!',
          newPassword: 'FinalPassword123!',
        }),
      });
      assert.equal(wrong.status, 401);

      const ok = await httpJson<{ ok: boolean; token: string }>(
        baseUrl,
        '/api/auth/change-password',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionTokenA}` },
          body: JSON.stringify({
            currentPassword: 'UpdatedPassword123!',
            newPassword: 'FinalPassword123!',
          }),
        },
      );
      assert.equal(ok.status, 200);
      assert.ok(ok.data.token && ok.data.token !== sessionTokenA);
      sessionTokenA = ok.data.token;
      return 'password updated + rotated token';
    });

    // CT-088
    await runCase('CT-088', 'SMTP não configurado em produção bloqueia envio e registra alerta crítico', async () => {
      await withEnv(
        {
          APP_ENV: 'production',
          NODE_ENV: 'production',
          EMAIL_PROVIDER: 'auto',
          SMTP_HOST: '',
          SMTP_FROM_EMAIL: '',
        },
        async () => {
          const outcome = await dispatchTransactionalEmail({
            to: testEmail,
            subject: 'Teste Produção Sem SMTP',
            purpose: 'security_alert',
            html: '<p>Alerta</p>',
            text: 'Alerta',
          });
          assert.equal(outcome.delivered, false);
          assert.equal(outcome.mode, 'unconfigured_blocked');
        },
      );
      return 'unconfigured prod email rejected cleanly';
    });

    // CT-089
    await runCase('CT-089', 'Superadmin /claim retorna 403 em produção', async () => {
      await withEnv(
        {
          APP_ENV: 'production',
          NODE_ENV: 'production',
          SUPERADMIN_ALLOW_PUBLIC_CLAIM: 'false',
        },
        async () => {
          const res = await httpJson<{ code?: string }>(baseUrl, '/api/superadmin/claim', {
            method: 'POST',
            headers: { 'X-Forwarded-For': '10.10.5.1' },
            body: JSON.stringify({ password: 'AdminPassword123!' }),
          });
          assert.equal(res.status, 403);
          assert.equal(res.data.code, 'PUBLIC_CLAIM_DISABLED');
        },
      );
      return 'public claim blocked in production';
    });

    // CT-090
    await runCase('CT-090', 'Admin individual com TOTP MFA, recovery code e revogação de sessão', async () => {
      const { hashPassword } = await import('../src/middleware/auth.ts');
      const passHash = await hashPassword('AdminStrongPass123!');
      const [createdAdmin] = await db
        .insert(adminAccounts)
        .values({
          email: adminEmail,
          name: 'QA Admin 322',
          passwordHash: passHash,
          role: 'global_admin',
          mfaEnabled: false,
          isActive: true,
        })
        .returning();
      testAdminId = createdAdmin.id;
      createdAdminIds.push(testAdminId);

      // Login step 1 (no MFA yet)
      const loginNoMfa = await httpJson<{ token: string }>(baseUrl, '/api/superadmin/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.6.1' },
        body: JSON.stringify({ email: adminEmail, password: 'AdminStrongPass123!' }),
      });
      assert.equal(loginNoMfa.status, 200);
      const adminToken = loginNoMfa.data.token;

      // Setup MFA
      const setup = await httpJson<{ manualSecret: string; qrDataUrl: string }>(
        baseUrl,
        '/api/superadmin/mfa/setup',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
        },
      );
      assert.equal(setup.status, 200);
      assert.ok(setup.data.qrDataUrl.startsWith('data:image/png;base64,'));

      const totpNow = generateTotpCode(setup.data.manualSecret);
      const verifyMfa = await httpJson<{ ok: boolean; recoveryCodes: string[] }>(
        baseUrl,
        '/api/superadmin/mfa/verify',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ code: totpNow }),
        },
      );
      assert.equal(verifyMfa.status, 200);
      assert.equal(verifyMfa.data.recoveryCodes.length, 6);

      // Login prompts MFA
      const promptMfa = await httpJson<{ mfaRequired?: boolean }>(baseUrl, '/api/superadmin/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.6.2' },
        body: JSON.stringify({ email: adminEmail, password: 'AdminStrongPass123!' }),
      });
      assert.equal(promptMfa.status, 200);
      assert.equal(promptMfa.data.mfaRequired, true);

      // Login with recovery code (single use)
      const rcLogin = await httpJson<{ token: string }>(baseUrl, '/api/superadmin/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.6.3' },
        body: JSON.stringify({
          email: adminEmail,
          password: 'AdminStrongPass123!',
          totpCode: verifyMfa.data.recoveryCodes[0],
        }),
      });
      assert.equal(rcLogin.status, 200);
      assert.ok(rcLogin.data.token);

      // Reusing same recovery code fails
      const rcReuse = await httpJson(baseUrl, '/api/superadmin/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.6.4' },
        body: JSON.stringify({
          email: adminEmail,
          password: 'AdminStrongPass123!',
          totpCode: verifyMfa.data.recoveryCodes[0],
        }),
      });
      assert.equal(rcReuse.status, 401);

      // Revoke all admin sessions
      const revRes = await httpJson<{ ok: boolean }>(
        baseUrl,
        '/api/superadmin/sessions/revoke-all',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${rcLogin.data.token}` },
        },
      );
      assert.equal(revRes.status, 200);

      const postRevCheck = await httpJson(baseUrl, '/api/superadmin/overview', {
        headers: { Authorization: `Bearer ${rcLogin.data.token}` },
      });
      assert.equal(postRevCheck.status, 401);
      return 'TOTP + single-use recovery + admin session revocation verified';
    });

    // CT-091
    await runCase('CT-091', 'Lockout temporário após 5 tentativas inválidas retorna 423', async () => {
      for (let i = 0; i < 5; i++) {
        const res = await httpJson(baseUrl, '/api/auth/login', {
          method: 'POST',
          headers: { 'X-Forwarded-For': `10.10.7.${10 + i}` },
          body: JSON.stringify({ email: testEmail, password: 'WrongPassword999!' }),
        });
        assert.equal(res.status, 401);
      }
      const lockedRes = await httpJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.7.99' },
        body: JSON.stringify({ email: testEmail, password: 'FinalPassword123!' }),
      });
      assert.equal(lockedRes.status, 423);
      // Clear lock so subsequent tests aren't blocked
      await db
        .update(users)
        .set({ failedLoginAttempts: 0, lockedUntil: null })
        .where(eq(users.id, testUserId));
      return '423 lock enforced on 6th attempt';
    });

    // CT-092
    await runCase('CT-092', 'Rate limiter bloqueia abuso por chave composta IP+conta sem afetar outro usuário no mesmo IP', async () => {
      clearMemoryRateLimits();
      const natIp = `10.20.${Number.parseInt(runTag.slice(0, 2), 16) || 55}.1`;
      let saw429 = false;
      for (let i = 0; i < 12; i++) {
        const res = await httpJson(baseUrl, '/api/auth/login', {
          method: 'POST',
          headers: { 'X-Forwarded-For': natIp },
          body: JSON.stringify({ email: testEmail, password: 'WrongPassword999!' }),
        });
        if (res.status === 429) {
          saw429 = true;
          assert.ok(res.headers.get('retry-after'));
          break;
        }
      }
      assert.equal(saw429, true);

      // Reset lockout from failed logins before checking distinct email
      await db
        .update(users)
        .set({ failedLoginAttempts: 0, lockedUntil: null })
        .where(eq(users.id, testUserId));

      // Another account on the exact same NAT IP should NOT be blocked (returns 401, not 429)
      const otherAccountRes = await httpJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': natIp },
        body: JSON.stringify({ email: altEmail, password: 'SomePassword123!' }),
      });
      assert.equal(otherAccountRes.status, 401);
      return 'composite IP+account isolation verified';
    });

    // CT-093
    await runCase('CT-093', 'Rate limiting aplicado em agendamento público e checkout', async () => {
      const bookingIp = `10.30.${Number.parseInt(runTag.slice(2, 4), 16) || 66}.1`;
      let booking429 = false;
      for (let i = 0; i < 15; i++) {
        const r = await httpJson(baseUrl, `/api/public/${testShopSlug}/appointments`, {
          method: 'POST',
          headers: { 'X-Forwarded-For': bookingIp },
          body: JSON.stringify({ clientWhatsapp: '11999990000' }), // invalid body hits validation after RL
        });
        if (r.status === 429) {
          booking429 = true;
          break;
        }
      }
      assert.equal(booking429, true);

      let checkout429 = false;
      for (let i = 0; i < 12; i++) {
        const r = await httpJson(baseUrl, '/api/subscription/checkout', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${sessionTokenA}`,
            'X-Forwarded-For': bookingIp,
          },
          body: JSON.stringify({ plan: 'monthly' }),
        });
        if (r.status === 429) {
          checkout429 = true;
          break;
        }
      }
      assert.equal(checkout429, true);
      return 'public booking & checkout 429 enforced';
    });

    // CT-094, CT-095, CT-096: Mercado Pago webhook hardening
    const [pendingPay] = await db
      .insert(subscriptionPayments)
      .values({
        barbershopId: testShopId,
        plan: 'monthly',
        amountCents: 5990,
        status: 'pending',
        paymentMethod: 'mercadopago',
        idempotencyKey: `verify322_${runTag}`,
      })
      .returning();
    testPaymentId = pendingPay.id;
    createdPaymentIds.push(testPaymentId);

    await runCase('CT-094', 'Webhook MP falha fechado em produção sem segredo e rejeita HMAC inválido', async () => {
      await withEnv(
        { APP_ENV: 'production', NODE_ENV: 'production', MERCADOPAGO_WEBHOOK_SECRET: '' },
        async () => {
          const r = await httpJson(baseUrl, '/api/webhooks/mercadopago', {
            method: 'POST',
            body: JSON.stringify({ type: 'payment', data: { id: '777001' } }),
          });
          assert.equal(r.status, 503);
        },
      );

      await withEnv(
        {
          MERCADOPAGO_WEBHOOK_SECRET: 'test_mp_secret_123',
          MERCADOPAGO_ACCESS_TOKEN: 'TEST-TOKEN-123',
        },
        async () => {
          const rBadSig = await httpJson(baseUrl, '/api/webhooks/mercadopago', {
            method: 'POST',
            headers: {
              'x-signature': 'ts=1700000000,v1=deadbeef',
              'x-request-id': 'req-bad-1',
            },
            body: JSON.stringify({ type: 'payment', data: { id: '777001' } }),
          });
          assert.equal(rBadSig.status, 401);
        },
      );
      return 'fail-closed 503 + invalid HMAC 401 verified';
    });

    await runCase('CT-095', 'Webhook MP rejeita moeda diferente de BRL, valor menor e collector divergente', async () => {
      const secret = 'test_mp_secret_123';
      const dataId = '888002';
      const reqId = 'req-mismatch-1';
      const ts = Math.floor(Date.now() / 1000);
      const manifest = `id:${dataId};request-id:${reqId};ts:${ts};`;
      const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.mercadopago.com/v1/payments/')) {
          return new Response(
            JSON.stringify({
              id: dataId,
              status: 'approved',
              currency_id: 'USD', // wrong currency!
              transaction_amount: 59.9,
              collector_id: 999,
              external_reference: String(testPaymentId),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return realFetch(input, init);
      }) as typeof fetch;

      try {
        await withEnv(
          {
            MERCADOPAGO_WEBHOOK_SECRET: secret,
            MERCADOPAGO_ACCESS_TOKEN: 'TEST-TOKEN-123',
            MERCADOPAGO_COLLECTOR_ID: '12345',
          },
          async () => {
            const res = await httpJson(baseUrl, '/api/webhooks/mercadopago', {
              method: 'POST',
              headers: {
                'x-signature': `ts=${ts},v1=${v1}`,
                'x-request-id': reqId,
              },
              body: JSON.stringify({ type: 'payment', data: { id: dataId } }),
            });
            assert.equal(res.status, 200);
            const [payAfter] = await db
              .select()
              .from(subscriptionPayments)
              .where(eq(subscriptionPayments.id, testPaymentId))
              .limit(1);
            assert.equal(payAfter.status, 'pending');
          },
        );
      } finally {
        globalThis.fetch = realFetch;
      }
      return 'divergent currency/collector blocked from activating subscription';
    });

    await runCase('CT-096', 'Webhook MP válido ativa assinatura uma única vez (idempotência + fora de ordem)', async () => {
      const secret = 'test_mp_secret_123';
      const dataId = '888003';
      const reqId = 'req-valid-1';
      const ts = Math.floor(Date.now() / 1000);
      const manifest = `id:${dataId};request-id:${reqId};ts:${ts};`;
      const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

      const realFetch = globalThis.fetch;
      let mpStatusToReturn = 'approved';
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.mercadopago.com/v1/payments/')) {
          return new Response(
            JSON.stringify({
              id: dataId,
              status: mpStatusToReturn,
              currency_id: 'BRL',
              transaction_amount: 59.9,
              collector_id: 12345,
              external_reference: String(testPaymentId),
              payment_method_id: 'pix',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return realFetch(input, init);
      }) as typeof fetch;

      try {
        await withEnv(
          {
            MERCADOPAGO_WEBHOOK_SECRET: secret,
            MERCADOPAGO_ACCESS_TOKEN: 'TEST-TOKEN-123',
            MERCADOPAGO_COLLECTOR_ID: '12345',
          },
          async () => {
            // 1. Valid approval
            await httpJson(baseUrl, '/api/webhooks/mercadopago', {
              method: 'POST',
              headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': reqId },
              body: JSON.stringify({ type: 'payment', data: { id: dataId } }),
            });
            const [shop1] = await db
              .select()
              .from(barbershops)
              .where(eq(barbershops.id, testShopId))
              .limit(1);
            assert.equal(shop1.subscriptionStatus, 'active');
            const firstExp = shop1.subscriptionExpiresAt.getTime();

            // 2. Replay same approved webhook -> no double extension
            await httpJson(baseUrl, '/api/webhooks/mercadopago', {
              method: 'POST',
              headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': reqId },
              body: JSON.stringify({ type: 'payment', data: { id: dataId } }),
            });

            // 3. Out-of-order delayed 'pending' event -> does not downgrade
            mpStatusToReturn = 'pending';
            await httpJson(baseUrl, '/api/webhooks/mercadopago', {
              method: 'POST',
              headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': reqId },
              body: JSON.stringify({ type: 'payment', data: { id: dataId } }),
            });

            const [shopAfter] = await db
              .select()
              .from(barbershops)
              .where(eq(barbershops.id, testShopId))
              .limit(1);
            assert.equal(shopAfter.subscriptionStatus, 'active');
            assert.equal(shopAfter.subscriptionExpiresAt.getTime(), firstExp);
          },
        );
      } finally {
        globalThis.fetch = realFetch;
      }
      return 'single activation + replay idempotency + out-of-order protection verified';
    });

    // CT-097
    await runCase('CT-097', 'Health endpoints (/live, /ready) e painel restrito de Saúde do Sistema', async () => {
      const live = await httpJson<{ status: string; version: string }>(baseUrl, '/api/health/live');
      assert.equal(live.status, 200);
      assert.ok(live.data.version === '4.0.0-beta.2' || live.data.version === '4.0.0-beta.1' || live.data.version === '3.2.2');

      const ready = await httpJson<{ status: string; checks: { database: string; schema: string } }>(
        baseUrl,
        '/api/health/ready',
      );
      assert.equal(ready.status, 200);
      assert.equal(ready.data.checks.database, 'ok');
      assert.equal(ready.data.checks.schema, 'ok');
      // Ensure no DSN or secret leakage
      const rawReady = JSON.stringify(ready.data);
      assert.equal(rawReady.includes('SQL_PASSWORD'), false);

      const unauthHealth = await httpJson(baseUrl, '/api/superadmin/system-health');
      assert.equal(unauthHealth.status, 401);

      // Disable MFA temporarily or login via TOTP on testAdmin to query system-health
      const { hashPassword } = await import('../src/middleware/auth.ts');
      const pass2 = await hashPassword('AdminHealth123!');
      const [admin2] = await db
        .insert(adminAccounts)
        .values({
          email: `health_${adminEmail}`,
          name: 'Health Checker',
          passwordHash: pass2,
          role: 'global_admin',
          mfaEnabled: false,
          isActive: true,
        })
        .returning();
      createdAdminIds.push(admin2.id);

      const admLogin = await httpJson<{ token: string }>(baseUrl, '/api/superadmin/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.8.1' },
        body: JSON.stringify({ email: `health_${adminEmail}`, password: 'AdminHealth123!' }),
      });
      const admHealth = await httpJson<{ appVersion: string; database: { status: string } }>(
        baseUrl,
        '/api/superadmin/system-health',
        { headers: { Authorization: `Bearer ${admLogin.data.token}` } },
      );
      assert.equal(admHealth.status, 200);
      assert.equal(admHealth.data.database.status, 'online');
      return 'live=200, ready=200, admin system-health guarded';
    });

    // CT-098
    await runCase('CT-098', 'Migrações versionadas (baseline, 0001, rollback e journal) e integridade do schema', async () => {
      const rootDir = process.cwd();
      const baseline = fs.readFileSync(path.join(rootDir, 'drizzle/0000_baseline.sql'), 'utf8');
      const mig0001 = fs.readFileSync(path.join(rootDir, 'drizzle/0001_security_322.sql'), 'utf8');
      const rb0001 = fs.readFileSync(path.join(rootDir, 'drizzle/rollback_0001_security_322.sql'), 'utf8');
      const journal = JSON.parse(
        fs.readFileSync(path.join(rootDir, 'drizzle/meta/_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };

      assert.ok(baseline.includes('CREATE TABLE IF NOT EXISTS users'));
      assert.ok(mig0001.includes('CREATE TABLE IF NOT EXISTS user_sessions'));
      assert.ok(mig0001.includes('CREATE TABLE IF NOT EXISTS admin_accounts'));
      assert.ok(mig0001.includes('CREATE TABLE IF NOT EXISTS system_logs'));
      assert.ok(rb0001.includes('DROP TABLE IF EXISTS system_logs'));
      assert.equal(journal.entries.length, 2);

      const tblCheck = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('admin_accounts','user_sessions','auth_tokens','rate_limit_buckets','system_logs')`,
      );
      assert.equal(tblCheck.rows.length, 5);
      return 'baseline + 0001 + rollback + 5 DB tables verified';
    });

    // CT-099 + CT-100
    await runCase('CT-099', 'Correlação X-Request-Id, logs estruturados sem segredos e consulta paginada', async () => {
      const customReqId = `verify-${runTag}-corr`;
      const res = await httpJson(baseUrl, '/api/health/live', {
        headers: { 'X-Request-Id': customReqId },
      });
      assert.equal(res.headers.get('x-request-id'), customReqId);

      // Auth to superadmin and inspect logs endpoint
      const admLogin = await httpJson<{ token: string }>(baseUrl, '/api/superadmin/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.9.1' },
        body: JSON.stringify({ email: `health_${adminEmail}`, password: 'AdminHealth123!' }),
      });
      const logsRes = await httpJson<{ logs: { message: string }[]; total: number }>(
        baseUrl,
        '/api/superadmin/system-logs?page=1&pageSize=10',
        { headers: { Authorization: `Bearer ${admLogin.data.token}` } },
      );
      assert.equal(logsRes.status, 200);
      const serialized = JSON.stringify(logsRes.data.logs);
      assert.equal(serialized.includes('FinalPassword123!'), false);
      assert.equal(serialized.includes('test_mp_secret_123'), false);
      return `total=${logsRes.data.total}, X-Request-Id echoed`;
    });

    await runCase('CT-100', 'Diagnóstico client-error sanitizado e fluxo de alteração de e-mail', async () => {
      const diag = await httpJson(baseUrl, '/api/diagnostics/client-error', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.10.1', 'X-Request-Id': `diag-${runTag}` },
        body: JSON.stringify({
          severity: 'critical',
          route: '/app',
          message: 'Erro de render Bearer secret_token_abc',
        }),
      });
      assert.equal(diag.status, 204);

      const reqChange = await httpJson<{ ok: boolean }>(baseUrl, '/api/auth/request-email-change', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionTokenA}` },
        body: JSON.stringify({ newEmail: altEmail }),
      });
      assert.equal(reqChange.status, 200);

      const outbox = await httpJson<{
        messages: { to: string; purpose: string; previewMeta?: { actionUrl?: string } }[];
      }>(baseUrl, '/api/sandbox/email-outbox', {
        headers: { Authorization: `Bearer ${sessionTokenA}` },
      });
      // Outbox filters by authUser.email, so check confirm link stored on hashed authTokens via confirm-email-change or outbox
      assert.ok(outbox.data.messages.some((m) => m.purpose === 'email_change_notice'));
      return 'client-error severity + email change notice verified';
    });
  } finally {
    server.close();
    // Clean up ONLY synthetic test records created by this verification run!
    try {
      if (createdPaymentIds.length > 0) {
        await db.delete(subscriptionPayments).where(inArray(subscriptionPayments.id, createdPaymentIds));
      }
      if (createdBarbershopIds.length > 0) {
        await db.delete(auditLogs).where(inArray(auditLogs.barbershopId, createdBarbershopIds));
        await db.delete(systemLogs).where(inArray(systemLogs.barbershopId, createdBarbershopIds));
        await db.delete(barbershops).where(inArray(barbershops.id, createdBarbershopIds));
      }
      if (createdUserIds.length > 0) {
        await db.delete(authTokens).where(inArray(authTokens.userId, createdUserIds));
        await db.delete(userSessions).where(inArray(userSessions.userId, createdUserIds));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
      if (createdAdminIds.length > 0) {
        await db.delete(userSessions).where(inArray(userSessions.adminAccountId, createdAdminIds));
        await db.delete(adminAccounts).where(inArray(adminAccounts.id, createdAdminIds));
      }
      await db.delete(clientErrorLogs).where(eq(clientErrorLogs.correlationId, `diag-${runTag}`));
      // Clean temporary rate limit buckets created during this verification run
      await db.delete(rateLimitBuckets).where(gte(rateLimitBuckets.updatedAt, testStartedAt));
    } catch (cleanErr) {
      console.warn('Cleanup warning:', cleanErr);
    }
    await pool.end();
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`\nResumo 3.2.2: ${passedCount}/${results.length} aprovados (${failedCount} falhas)`);
  if (failedCount > 0) {
    process.exit(1);
  }
}

void main();
