import 'dotenv/config';
import { eq } from 'drizzle-orm';
import QRCode from 'qrcode';
import { db, pool } from '../src/db/index.ts';
import { adminAccounts, auditLogs } from '../src/db/schema.ts';
import { getEnvConfig } from '../src/config/env.ts';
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

async function main() {
  const email = (getArg('--email') || '').trim().toLowerCase();
  const name = (getArg('--name') || 'Administrador IBarbear').trim();
  const password = getArg('--password') || process.env['PROVISION_ADMIN_PASSWORD'] || '';
  const role = getArg('--role') === 'support_ops' ? 'support_ops' : 'global_admin';
  const enableMfa = process.argv.includes('--enable-mfa');

  if (!email || !email.includes('@')) {
    throw new Error('Informe --email <email_corporativo>');
  }
  if (!evaluatePasswordStrength(password).valid) {
    throw new Error(
      'Informe --password (ou PROVISION_ADMIN_PASSWORD) com ao menos 8 caracteres, maiúscula, minúscula e número.',
    );
  }

  const [existing] = await db
    .select({ id: adminAccounts.id })
    .from(adminAccounts)
    .where(eq(adminAccounts.email, email))
    .limit(1);
  if (existing) {
    throw new Error(`Já existe uma conta administrativa para ${email}.`);
  }

  const cfg = getEnvConfig();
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
    otpauthUri = buildOtpAuthUri('IBarbear Admin', email, plainSecret);
  }

  const [created] = await db
    .insert(adminAccounts)
    .values({
      email,
      name,
      passwordHash,
      role,
      mfaEnabled: enableMfa,
      mfaSecretEnc,
      mfaRecoveryHashesJson: recoveryHashes,
      isActive: true,
    })
    .returning();

  await db.insert(auditLogs).values({
    actorName: 'CLI Provisioning',
    actorRole: 'system',
    module: 'superadmin',
    action: 'superadmin.provisioned_via_cli',
    entityType: 'admin_account',
    entityId: String(created.id),
    afterJson: { role: created.role, mfaEnabled: created.mfaEnabled },
  });

  console.log(`Administrador provisionado com sucesso: ID=${created.id}, role=${created.role}, MFA=${created.mfaEnabled}`);
  if (enableMfa && otpauthUri) {
    const asciiQr = await QRCode.toString(otpauthUri, { type: 'terminal', small: true });
    console.log('\nQR Code TOTP (escaneie no aplicativo autenticador):\n');
    console.log(asciiQr);
    console.log('URI otpauth:', otpauthUri);
    console.log('Códigos de recuperação (guarde em local seguro, exibidos uma única vez):');
    console.log(recoveryCodes.join('  '));
  }

  await pool.end();
}

main().catch(async (err) => {
  console.error('[provision-admin] Falha:', err instanceof Error ? err.message : err);
  await pool.end().catch(() => {});
  process.exit(1);
});
