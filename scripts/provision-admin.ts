import 'dotenv/config';
import QRCode from 'qrcode';
import { getEnvConfig } from '../src/config/env.ts';
import { getHomologFirestoreDriver } from '../src/database/providers/firestore/client.ts';
import { createFirestoreDatabaseContext } from '../src/database/providers/firestore/repositories.ts';
import { hashPassword } from '../src/middleware/auth.ts';
import { evaluatePasswordStrength } from '../src/utils/scheduling.ts';
import {
  buildOtpAuthUri,
  encryptMfaSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashSensitiveToken,
} from '../src/utils/totp.ts';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return undefined;
}

/**
 * Owner-only CLI bootstrap for the platform's first Super Admin in Firebase Firestore.
 *
 * Security guarantees:
 * - Zero PostgreSQL/SQL dependencies (writes exclusively to Firestore adminAccounts + auditLogs).
 * - Requires explicit --email, --name, strong password (--password or PROVISION_ADMIN_PASSWORD),
 *   and explicit --confirm-owner authorization flag.
 * - Never ships default credentials and never promotes regular barbershop owners.
 * - Idempotent: if the exact email is already provisioned as an active Super Admin, exits safely
 *   without duplicating or elevating privileges.
 * - Logs an immutable audit entry in auditLogs.
 * - Supports TOTP MFA setup (--enable-mfa) encrypted with AES-256-GCM.
 */
async function main() {
  const email = (getArg('--email') || '').trim().toLowerCase();
  const name = (getArg('--name') || '').trim();
  const password = getArg('--password') || process.env['PROVISION_ADMIN_PASSWORD'] || '';
  const rawRole = getArg('--role') || 'global_admin';
  const role: 'global_admin' | 'support_ops' =
    rawRole === 'support_ops' ? 'support_ops' : 'global_admin';
  const enableMfa = process.argv.includes('--enable-mfa');
  const confirmOwner = process.argv.includes('--confirm-owner');

  if (!confirmOwner) {
    throw new Error(
      'Execução bloqueada: informe --confirm-owner para confirmar que este comando está sendo executado pelo proprietário autorizado da plataforma.',
    );
  }
  if (!email || !email.includes('@')) {
    throw new Error('Informe --email <email_autorizado>.');
  }
  if (name.length < 2) {
    throw new Error('Informe --name "<Nome do Administrador>".');
  }
  if (!evaluatePasswordStrength(password).valid) {
    throw new Error(
      'Informe --password (ou variável PROVISION_ADMIN_PASSWORD) com senha forte (mínimo 8 caracteres, maiúscula, minúscula e número). Nenhuma senha padrão é permitida.',
    );
  }

  const cfg = getEnvConfig();
  const driver = getHomologFirestoreDriver();
  const ctx = createFirestoreDatabaseContext(driver);

  // Never elevate an existing regular owner/customer account automatically.
  const existingAdmin = await ctx.superadmin.findByEmail(email);
  if (existingAdmin) {
    console.log(
      `[provision-admin] Operação idempotente: já existe conta administrativa para ${email} (ID=${existingAdmin.id}, role=${existingAdmin.role}, ativa=${existingAdmin.isActive}, MFA=${existingAdmin.mfaEnabled}). Nenhuma alteração realizada.`,
    );
    return;
  }

  const existingAll = await ctx.superadmin.listAccounts();
  if (existingAll.length > 0 && !process.argv.includes('--allow-additional')) {
    throw new Error(
      'Já existe ao menos um Super Admin provisionado. Para adicionar uma segunda conta deliberadamente, autentique-se no console Super Admin ou passe --allow-additional.',
    );
  }

  const passwordHash = await hashPassword(password);
  let mfaSecretEnc: string | null = null;
  let recoveryHashes: string[] = [];
  let recoveryCodes: string[] = [];
  let otpauthUri: string | null = null;

  if (enableMfa) {
    const plainSecret = generateTotpSecret();
    mfaSecretEnc = encryptMfaSecret(plainSecret, cfg.session.mfaEncryptionKey);
    recoveryCodes = generateRecoveryCodes(6);
    recoveryHashes = recoveryCodes.map((c) => hashSensitiveToken(c));
    otpauthUri = buildOtpAuthUri('iBarbear Admin', email, plainSecret);
  }

  const created = await ctx.superadmin.createAccount({
    email,
    name,
    passwordHash,
    role,
    mfaEnabled: enableMfa,
    mfaSecretEnc,
    mfaRecoveryHashesJson: recoveryHashes,
    tokenVersion: 1,
    failedAttempts: 0,
    lockedUntil: null,
    isActive: true,
    lastLoginAt: null,
  });

  await ctx.audit.append({
    barbershopId: null,
    userId: null,
    actorName: 'CLI Owner Provisioning',
    actorRole: 'system',
    module: 'superadmin',
    action: 'superadmin.provisioned_via_cli',
    entityType: 'admin_account',
    entityId: String(created.id),
    reason: 'Provisionamento inicial seguro via CLI Firestore-only',
    beforeJson: null,
    afterJson: {
      role: created.role,
      mfaEnabled: created.mfaEnabled,
      firstPlatformAdmin: existingAll.length === 0,
    },
    detailsJson: {
      appVersion: cfg.appVersion,
      databaseProvider: 'firestore',
      projectId: cfg.firebase.projectId || 'ibarbear',
    },
    ipAddress: null,
    userAgent: null,
    isSandbox: false,
  });

  console.log(
    `Super Admin provisionado com sucesso no Firestore: ID=${created.id}, role=${created.role}, MFA=${created.mfaEnabled}`,
  );
  if (enableMfa && otpauthUri) {
    const asciiQr = await QRCode.toString(otpauthUri, { type: 'terminal', small: true });
    console.log('\nQR Code TOTP (escaneie no aplicativo autenticador):\n');
    console.log(asciiQr);
    console.log('Códigos de recuperação (guarde em local seguro, exibidos uma única vez):');
    console.log(recoveryCodes.join('  '));
  }
}

main().catch((err) => {
  console.error('[provision-admin] Falha:', err instanceof Error ? err.message : err);
  process.exit(1);
});
