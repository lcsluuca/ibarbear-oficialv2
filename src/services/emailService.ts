import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { getEnvConfig } from '../config/env.ts';
import { logStructured, maskEmail } from '../lib/logger.ts';

export type EmailPurpose =
  | 'verify_email'
  | 'reset_password'
  | 'password_changed'
  | 'email_change_notice'
  | 'security_alert'
  | 'staff_invite';

export interface OutboxMessage {
  id: string;
  to: string;
  subject: string;
  purpose: EmailPurpose;
  html: string;
  text: string;
  mode: 'smtp' | 'sandbox_outbox';
  createdAt: string;
  previewMeta?: {
    code?: string;
    actionUrl?: string;
  };
}

export interface EmailSendResult {
  delivered: boolean;
  mode: 'smtp' | 'sandbox_outbox' | 'unconfigured_blocked';
  messageId?: string;
}

const sandboxOutbox: OutboxMessage[] = [];
const MAX_OUTBOX_ITEMS = 100;

export function getSandboxEmailOutbox(filterEmail?: string): OutboxMessage[] {
  const list = filterEmail
    ? sandboxOutbox.filter((m) => m.to.toLowerCase() === filterEmail.trim().toLowerCase())
    : sandboxOutbox;
  return [...list].reverse();
}

export function clearSandboxEmailOutbox(): void {
  sandboxOutbox.length = 0;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderBrandedEmailLayout(opts: {
  title: string;
  greeting: string;
  paragraphs: string[];
  highlightCode?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote: string;
}): string {
  const codeBlock = opts.highlightCode
    ? `<div style="margin:24px 0;padding:18px;border-radius:12px;background:#F3F4FA;border:1px solid #E2E4F0;text-align:center;">
         <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:#171821;">${escapeHtml(opts.highlightCode)}</span>
       </div>`
    : '';
  const ctaBlock =
    opts.ctaLabel && opts.ctaUrl
      ? `<div style="margin:26px 0;text-align:center;">
           <a href="${escapeHtml(opts.ctaUrl)}" style="display:inline-block;padding:13px 26px;border-radius:10px;background:#5B45F6;color:#FFFFFF;font-weight:600;font-size:14px;text-decoration:none;">
             ${escapeHtml(opts.ctaLabel)}
           </a>
         </div>
         <p style="font-size:12px;color:#646675;word-break:break-all;">Se o botão não funcionar, copie e cole este link no navegador:<br/>${escapeHtml(opts.ctaUrl)}</p>`
      : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<body style="margin:0;padding:0;background:#F5F6F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#171821;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border-radius:16px;border:1px solid #E5E7EB;overflow:hidden;">
          <tr>
            <td style="padding:22px 28px;background:#171821;color:#FFFFFF;">
              <strong style="font-size:16px;letter-spacing:-0.02em;">IBarbear Studio</strong>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#171821;">${escapeHtml(opts.title)}</h1>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#374151;">${escapeHtml(opts.greeting)}</p>
              ${opts.paragraphs
                .map(
                  (p) =>
                    `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#374151;">${escapeHtml(p)}</p>`,
                )
                .join('')}
              ${codeBlock}
              ${ctaBlock}
              <hr style="border:none;border-top:1px solid #ECEEF2;margin:24px 0 16px;" />
              <p style="margin:0;font-size:12px;line-height:1.5;color:#646675;">${escapeHtml(opts.footerNote)}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function dispatchTransactionalEmail(input: {
  to: string;
  subject: string;
  purpose: EmailPurpose;
  html: string;
  text: string;
  isSandboxContext?: boolean;
  correlationId?: string;
  previewMeta?: OutboxMessage['previewMeta'];
}): Promise<EmailSendResult> {
  const cfg = getEnvConfig();
  const forceSandbox =
    Boolean(input.isSandboxContext) ||
    cfg.isTest ||
    cfg.isDevelopment ||
    cfg.email.providerMode === 'sandbox' ||
    (cfg.email.providerMode === 'auto' && !cfg.isProduction && !cfg.email.smtpConfigured);

  if (forceSandbox) {
    const id = `sbx_${crypto.randomUUID()}`;
    sandboxOutbox.push({
      id,
      to: input.to,
      subject: input.subject,
      purpose: input.purpose,
      html: input.html,
      text: input.text,
      mode: 'sandbox_outbox',
      createdAt: new Date().toISOString(),
      previewMeta: input.previewMeta,
    });
    if (sandboxOutbox.length > MAX_OUTBOX_ITEMS) {
      sandboxOutbox.shift();
    }
    logStructured({
      level: 'info',
      category: 'email',
      correlationId: input.correlationId,
      message: `E-mail transacional simulado em caixa isolada (${input.purpose})`,
      details: { email: input.to, purpose: input.purpose, mode: 'sandbox_outbox' },
      persist: false,
    });
    return { delivered: true, mode: 'sandbox_outbox', messageId: id };
  }

  if (!cfg.email.smtpConfigured) {
    logStructured({
      level: 'critical',
      category: 'email',
      correlationId: input.correlationId,
      message: `Falha de entrega: provedor SMTP não configurado em ${cfg.appEnv} para envio de ${input.purpose}`,
      details: { email: input.to, purpose: input.purpose },
      persist: true,
    });
    return { delivered: false, mode: 'unconfigured_blocked' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: cfg.email.host,
      port: cfg.email.port,
      secure: cfg.email.secure,
      auth: cfg.email.user
        ? {
            user: cfg.email.user,
            pass: cfg.email.password,
          }
        : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    const info = await transporter.sendMail({
      from: `"${cfg.email.fromName}" <${cfg.email.fromEmail}>`,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });

    logStructured({
      level: 'info',
      category: 'email',
      correlationId: input.correlationId,
      message: `E-mail transacional enviado (${input.purpose}) para ${maskEmail(input.to)}`,
      details: { purpose: input.purpose, messageId: info.messageId },
      persist: false,
    });

    return { delivered: true, mode: 'smtp', messageId: info.messageId };
  } catch (err) {
    logStructured({
      level: 'error',
      category: 'email',
      correlationId: input.correlationId,
      message: `Erro no envio SMTP (${input.purpose}): ${err instanceof Error ? err.message : 'erro desconhecido'}`,
      details: { email: input.to, purpose: input.purpose },
      persist: true,
    });
    return { delivered: false, mode: 'smtp' };
  }
}

export async function sendVerificationEmail(params: {
  to: string;
  name: string;
  code: string;
  isSandboxContext?: boolean;
  correlationId?: string;
}): Promise<EmailSendResult> {
  const subject = 'Confirme seu e-mail no IBarbear Studio';
  const html = renderBrandedEmailLayout({
    title: 'Confirmação de e-mail',
    greeting: `Olá, ${params.name}.`,
    paragraphs: [
      'Use o código de uso único abaixo para confirmar seu endereço de e-mail no IBarbear Studio.',
      'Este código expira em 30 minutos e possui limite de tentativas por segurança.',
    ],
    highlightCode: params.code,
    footerNote: 'Se você não solicitou este cadastro, ignore esta mensagem com segurança.',
  });
  const text = `Olá, ${params.name}.\n\nSeu código de confirmação do IBarbear Studio é: ${params.code}\nExpira em 30 minutos.\n`;
  return dispatchTransactionalEmail({
    to: params.to,
    subject,
    purpose: 'verify_email',
    html,
    text,
    isSandboxContext: params.isSandboxContext,
    correlationId: params.correlationId,
    previewMeta: { code: params.code },
  });
}

export async function sendPasswordResetEmail(params: {
  to: string;
  name: string;
  resetUrl: string;
  isSandboxContext?: boolean;
  correlationId?: string;
}): Promise<EmailSendResult> {
  const subject = 'Redefinição de senha — IBarbear Studio';
  const html = renderBrandedEmailLayout({
    title: 'Solicitação de redefinição de senha',
    greeting: `Olá, ${params.name}.`,
    paragraphs: [
      'Recebemos uma solicitação para alterar a senha da sua conta.',
      'O link abaixo é de uso único e válido por 30 minutos. Ao concluir a alteração, todas as sessões ativas serão encerradas.',
    ],
    ctaLabel: 'Redefinir minha senha',
    ctaUrl: params.resetUrl,
    footerNote: 'Se você não solicitou a redefinição de senha, sua senha atual permanece protegida.',
  });
  const text = `Olá, ${params.name}.\n\nAcesse o link de uso único (válido por 30 minutos) para redefinir sua senha:\n${params.resetUrl}\n`;
  return dispatchTransactionalEmail({
    to: params.to,
    subject,
    purpose: 'reset_password',
    html,
    text,
    isSandboxContext: params.isSandboxContext,
    correlationId: params.correlationId,
    previewMeta: { actionUrl: params.resetUrl },
  });
}

export async function sendPasswordChangedConfirmationEmail(params: {
  to: string;
  name: string;
  isSandboxContext?: boolean;
  correlationId?: string;
}): Promise<EmailSendResult> {
  const subject = 'Sua senha foi alterada — IBarbear Studio';
  const html = renderBrandedEmailLayout({
    title: 'Confirmação de alteração de senha',
    greeting: `Olá, ${params.name}.`,
    paragraphs: [
      'Confirmamos que a senha da sua conta no IBarbear Studio foi alterada com sucesso.',
      'Por segurança, todas as sessões anteriores em outros dispositivos foram encerradas automaticamente.',
    ],
    footerNote: 'Caso não reconheça esta ação, recupere seu acesso imediatamente.',
  });
  const text = `Olá, ${params.name}.\n\nSua senha do IBarbear Studio foi alterada com sucesso e suas sessões anteriores foram encerradas.\n`;
  return dispatchTransactionalEmail({
    to: params.to,
    subject,
    purpose: 'password_changed',
    html,
    text,
    isSandboxContext: params.isSandboxContext,
    correlationId: params.correlationId,
  });
}

export async function sendEmailChangeNotification(params: {
  to: string;
  name: string;
  newEmail: string;
  confirmUrl?: string;
  isSandboxContext?: boolean;
  correlationId?: string;
}): Promise<EmailSendResult> {
  const subject = 'Aviso de alteração de e-mail — IBarbear Studio';
  const html = renderBrandedEmailLayout({
    title: 'Solicitação de alteração de e-mail',
    greeting: `Olá, ${params.name}.`,
    paragraphs: [
      `Foi registrada uma solicitação para alterar o e-mail de acesso da sua conta para ${params.newEmail}.`,
      params.confirmUrl
        ? 'Confirme a alteração clicando no botão abaixo (válido por 30 minutos).'
        : 'Se você não autorizou esta alteração, encerre suas sessões imediatamente.',
    ],
    ctaLabel: params.confirmUrl ? 'Confirmar novo e-mail' : undefined,
    ctaUrl: params.confirmUrl,
    footerNote: 'Notificação automática de segurança do IBarbear Studio.',
  });
  const text = `Olá, ${params.name}.\n\nSolicitação de alteração de e-mail para: ${params.newEmail}.\n${params.confirmUrl || ''}\n`;
  return dispatchTransactionalEmail({
    to: params.to,
    subject,
    purpose: 'email_change_notice',
    html,
    text,
    isSandboxContext: params.isSandboxContext,
    correlationId: params.correlationId,
    previewMeta: params.confirmUrl ? { actionUrl: params.confirmUrl } : undefined,
  });
}

export async function sendSecurityAlertEmail(params: {
  to: string;
  name: string;
  reason: string;
  isSandboxContext?: boolean;
  correlationId?: string;
}): Promise<EmailSendResult> {
  const subject = 'Alerta de segurança na conta — IBarbear Studio';
  const html = renderBrandedEmailLayout({
    title: 'Alerta de segurança',
    greeting: `Olá, ${params.name}.`,
    paragraphs: [
      params.reason,
      'Recomendamos revisar suas sessões ativas e manter uma senha exclusiva e forte.',
    ],
    footerNote: 'Alerta automático de proteção de conta do IBarbear Studio.',
  });
  const text = `Olá, ${params.name}.\n\nAlerta de segurança: ${params.reason}\n`;
  return dispatchTransactionalEmail({
    to: params.to,
    subject,
    purpose: 'security_alert',
    html,
    text,
    isSandboxContext: params.isSandboxContext,
    correlationId: params.correlationId,
  });
}

export async function sendStaffInviteEmail(params: {
  to: string;
  barbershopName: string;
  inviteUrl: string;
  isSandboxContext?: boolean;
  correlationId?: string;
}): Promise<EmailSendResult> {
  const subject = `Convite para equipe — ${params.barbershopName}`;
  const html = renderBrandedEmailLayout({
    title: `Você foi convidado para ${params.barbershopName}`,
    greeting: 'Olá!',
    paragraphs: [
      `Você recebeu um convite para acessar o painel da barbearia ${params.barbershopName} no IBarbear Studio.`,
    ],
    ctaLabel: 'Aceitar convite',
    ctaUrl: params.inviteUrl,
    footerNote: 'Este link expira automaticamente por segurança.',
  });
  const text = `Você recebeu um convite para acessar ${params.barbershopName}: ${params.inviteUrl}\n`;
  return dispatchTransactionalEmail({
    to: params.to,
    subject,
    purpose: 'staff_invite',
    html,
    text,
    isSandboxContext: params.isSandboxContext,
    correlationId: params.correlationId,
    previewMeta: { actionUrl: params.inviteUrl },
  });
}
