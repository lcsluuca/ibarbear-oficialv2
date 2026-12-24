# iBarbear Studio 3.2.2 — Arquitetura de Segurança

Este documento descreve os controles defensivos implementados na versão **3.2.2** do **iBarbear Studio**, mantendo compatibilidade integral com os dados de produção, ambiente Sandbox, Firebase Auth (Google Sign-In), PDV, estoque, central de integridade e console operacional.

## 1. Gestão de Sessões e Revogação Real
- **Segredo persistente (`SESSION_SIGNING_SECRET`)**: Em `APP_ENV=production`, a inicialização estrita (`STRICT_ENV_VALIDATION=true`) falha fechado caso `SESSION_SIGNING_SECRET` tenha menos de 32 caracteres. Em desenvolvimento/teste, é gerada uma chave efêmera por processo sem hardcoded secrets no código.
- **Persistência em banco (`user_sessions`)**: Cada sessão assinada (`kt.<payload>.<hmac>`) recebe um identificador único (`jti`) e versão (`tokenVersion`) persistidos na tabela `user_sessions` com `userAgent`, IP de origem e `expiresAt`.
- **Validação ativa**: Todas as rotas protegidas validam assinatura HMAC, expiração, `revokedAt IS NULL`, `tokenVersion` atual do usuário/administrador e ausência de bloqueio (`lockedUntil`).
- **Logout e revogação**:
  - `POST /api/auth/logout`: revoga o `jti` imediatamente no banco e limpa o cookie `HttpOnly`.
  - `GET /api/auth/sessions` e `DELETE /api/auth/sessions/:jti`: listam dispositivos conectados (IP mascarado) e revogam sessões individuais pelo painel **Segurança e sessões**.
  - `POST /api/auth/sessions/revoke-all`: incrementa `users.token_version` e revoga todas as sessões anteriores (com opção `keepCurrent` que rotaciona a sessão atual).
  - `POST /api/auth/reset-password` e `POST /api/auth/change-password`: incrementam `token_version` e encerram sessões anteriores automaticamente.
- **Lockout temporário**: Após 5 tentativas consecutivas de senha inválida, a conta é bloqueada temporariamente por 15 minutos (`HTTP 423`) com envio de alerta de segurança.
- **Compatibilidade Firebase Auth**: Tokens ID do Google/Firebase continuam validados com verificação de revogação (`verifyIdToken(token, true)`) e checagem de bloqueio da conta local.

## 2. E-mail Transacional e Tokens de Uso Único
- **Armazenamento com hash SHA-256 (`auth_tokens`)**: Códigos de verificação de e-mail, tokens de redefinição de senha e tokens de alteração de e-mail nunca são persistidos em texto puro; apenas o hash SHA-256, expiração e contador de tentativas (`attempts`/`maxAttempts`) são gravados.
- **Não vazamento em respostas públicas**: `POST /api/auth/register` e `POST /api/auth/resend-verification` não retornam `verificationCode` no corpo JSON.
- **Não enumeração de contas**: `POST /api/auth/forgot-password` retorna mensagem uniforme (`HTTP 200`) independentemente da existência do e-mail.
- **Isolamento de envio**: Em desenvolvimento, teste ou contexto Sandbox, os envios são retidos em caixa simulada isolada (`GET /api/sandbox/email-outbox`, bloqueada em produção). Em produção sem SMTP configurado, o serviço bloqueia o envio com `mode: 'unconfigured_blocked'` e registra evento `critical` em `system_logs`.

## 3. Proteção do Console Superadministrador e MFA TOTP
- **Contas individuais (`admin_accounts`)**: Suporte a operadores individuais (`global_admin` e `support_ops`) com trilha em `audit_logs` e bloqueio após falhas repetidas.
- **Bloqueio do bootstrap público em produção**: `POST /api/superadmin/claim` responde `403 PUBLIC_CLAIM_DISABLED` quando `APP_ENV=production` ou `SUPERADMIN_ALLOW_PUBLIC_CLAIM=false`. O provisionamento em produção deve ser feito via CLI seguro (`npm run admin:provision`).
- **MFA TOTP (RFC 6238)**: Implementado em `src/utils/totp.ts` com segredos criptografados em AES-256-GCM (`mfa_secret_enc`), QR Code via `/api/superadmin/mfa/setup`, ativação em `/api/superadmin/mfa/verify` e 6 códigos de recuperação de uso único armazenados como hash SHA-256.

## 4. Rate Limiting Multi-Instância
- Implementado em `src/middleware/rateLimit.ts` com armazenamento atômico no PostgreSQL (`rate_limit_buckets`) e fallback em memória quando configurado ou sem banco.
- Utiliza chave composta (`SHA-256(IP) + identificador normalizado da conta/slug/telefone`) para mitigar ataques de força bruta evitando bloqueio cruzado indevido entre clientes sob o mesmo NAT.
- Aplicado em login, cadastro, recuperação de senha, verificação de e-mail, autenticação superadmin, agendamento público (`POST /api/public/:slug/appointments`) e checkout (`POST /api/subscription/checkout`).

## 5. Blindagem do Webhook Mercado Pago
- **Fail-closed em produção**: Sem `MERCADOPAGO_WEBHOOK_SECRET`, `POST /api/webhooks/mercadopago` rejeita com `HTTP 503` e registra log `critical`.
- **Assinatura HMAC + janela anti-replay**: Validação do header `x-signature` (`ts`, `v1`) sobre o manifesto oficial (`id:<dataId>;request-id:<requestId>;ts:<ts>;`) com tolerância configurável (`MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS`, padrão `900s`).
- **Conferência autoritativa**: Consulta direta à API do Mercado Pago e validação estrita (`validateMercadoPagoPaymentMatch`) de moeda `BRL`, valor recebido `>=` valor esperado da assinatura, `MERCADOPAGO_COLLECTOR_ID` (quando configurado), lock transacional `FOR UPDATE`, idempotência para pagamentos já aprovados e proteção contra eventos fora de ordem.

## 6. Observabilidade, Logs Estruturados e Correlação
- Toda requisição recebe/propaga `X-Request-Id` (`req.correlationId`).
- `src/lib/logger.ts` mascara e-mails (`ma***@dominio`) e redige tokens (`Bearer [REDACTED]`, `kt.[REDACTED]`), senhas e segredos antes de gravar em `stdout` JSON e na tabela `system_logs`.
- Erros de renderização do frontend enviam `severity: 'critical'` e `correlationId` para `POST /api/diagnostics/client-error` com sanitização prévia.
