# Inventário Completo de Variáveis de Ambiente — Hostinger (`4.0.0-beta.6`)

Todas as variáveis abaixo foram auditadas diretamente no código-fonte (`src/config/env.ts`, `server.ts`, `src/` e `scripts/`). Nenhuma variável fictícia foi incluída.

| Variável | Obrigatória | Escopo | Ambiente | Secreta | Uso no Código |
|---|---|---|---|---|---|
| `NODE_ENV` | Sim | Backend | Homolog / Prod | Não | Ativa modo estático `dist/` e bloqueios de produção (`server.ts`, `env.ts`). |
| `APP_ENV` | Sim | Backend | Homolog / Prod | Não | Define `development` / `test` / `homologation` / `production`. |
| `PORT` | Sim | Backend | Homolog / Prod | Não | Porta HTTP fornecida pela Hostinger (`0.0.0.0:$PORT`). |
| `APP_URL` | Sim (Prod) | Backend | Homolog / Prod | Não | Base de links de e-mail, OAuth, verificação e webhooks (`https://ibarbear.com` / `https://hml.ibarbear.com`). |
| `ALLOWED_ORIGINS` | Opcional | Backend | Homolog / Prod | Não | Lista de origens permitidas para CORS (separadas por vírgula; sem `*`). |
| `COOKIE_SAMESITE` | Opcional | Backend | Homolog / Prod | Não | `lax` recomendado na Hostinger; `auto` preserva iframe HTTPS no preview. |
| `SERVE_STATIC` | Opcional | Backend | Homolog / Prod | Não | Força `dist/` mesmo se `NODE_ENV` não for `production` (automático ao rodar `server.js`). |
| `DATABASE_PROVIDER` | Sim | Backend | Homolog / Prod | Não | Mantenha `postgres` em produção. `firestore` é bloqueado em produção. |
| `SQL_HOST` | Sim | Backend | Homolog / Prod | Não | Host do PostgreSQL. |
| `SQL_PORT` | Opcional | Backend | Homolog / Prod | Não | Porta PostgreSQL (padrão `5432`). |
| `SQL_DB_NAME` | Sim | Backend | Homolog / Prod | Não | Nome do banco PostgreSQL. |
| `SQL_USER` | Sim | Backend | Homolog / Prod | Não | Usuário de menor privilégio (CRUD). |
| `SQL_PASSWORD` | Sim | Backend | Homolog / Prod | **Sim** | Senha do usuário PostgreSQL. |
| `SQL_SSL` | Recomendada (Prod) | Backend | Prod | Não | Ativa TLS/SSL na conexão PostgreSQL (`true`). |
| `SQL_SSL_REJECT_UNAUTHORIZED` | Opcional | Backend | Prod | Não | Valida certificado TLS (`true` padrão). |
| `SQL_ADMIN_USER` | CLI | Backend | Migrations | Não | Usuário administrativo exclusivo para `npm run db:migrate`. |
| `SQL_ADMIN_PASSWORD` | CLI | Backend | Migrations | **Sim** | Senha administrativa para `npm run db:migrate`. |
| `SESSION_SIGNING_SECRET` | **Sim (Prod)** | Backend | Homolog / Prod | **Sim** | Segredo >= 32 caracteres para assinatura de sessões. |
| `SESSION_TTL_SECONDS` | Opcional | Backend | Homolog / Prod | Não | Validade da sessão de usuário (padrão `604800` = 7 dias). |
| `SUPERADMIN_SESSION_TTL_SECONDS` | Opcional | Backend | Homolog / Prod | Não | Validade da sessão Superadmin (padrão `14400` = 4h). |
| `ADMIN_MFA_ENCRYPTION_KEY` | Recomendada (Prod) | Backend | Homolog / Prod | **Sim** | Chave >= 32 chars para cifrar segredo TOTP (AES-256-GCM). |
| `STRICT_ENV_VALIDATION` | Recomendada (Prod) | Backend | Prod | Não | Se `true`, falha no boot se faltarem variáveis obrigatórias. |
| `SUPERADMIN_PASSCODE` | Opcional | Backend | Homolog / Prod | **Sim** | Passcode inicial de contingência (alternativa às contas individuais). |
| `SUPERADMIN_ALLOW_PUBLIC_CLAIM` | Não (sempre `false` em Prod) | Backend | Homolog | Não | Bloqueado automaticamente em `production`. |
| `PRIMARY_ADMIN_EMAIL` | Opcional | Backend | Homolog / Prod | Não | E-mail do administrador principal (`lchonesty0@gmail.com`). |
| `EMAIL_PROVIDER` | Opcional | Backend | Homolog / Prod | Não | `auto`, `smtp` ou `sandbox`. |
| `SMTP_HOST` | Sim (Prod) | Backend | Prod | Não | Servidor SMTP para e-mails transacionais. |
| `SMTP_PORT` | Opcional | Backend | Prod | Não | Porta SMTP (padrão `587`). |
| `SMTP_SECURE` | Opcional | Backend | Prod | Não | TLS implícito (`true` se porta `465`). |
| `SMTP_USER` | Condicional | Backend | Prod | Não | Usuário SMTP (se exigir auth). |
| `SMTP_PASSWORD` | Condicional | Backend | Prod | **Sim** | Senha SMTP. |
| `SMTP_FROM_NAME` | Opcional | Backend | Prod | Não | Nome remetente (`IBarbear Studio`). |
| `SMTP_FROM_EMAIL` | Sim (Prod) | Backend | Prod | Não | E-mail remetente verificado. |
| `MERCADOPAGO_ACCESS_TOKEN` | Condicional | Backend | Prod | **Sim** | Necessária para checkout e assinaturas reais. |
| `MERCADOPAGO_WEBHOOK_SECRET` | Condicional | Backend | Prod | **Sim** | Obrigatória em produção para ativação automática via webhook HMAC. |
| `MERCADOPAGO_COLLECTOR_ID` | Recomendada | Backend | Prod | Não | Valida conta recebedora no webhook. |
| `MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS` | Opcional | Backend | Prod | Não | Janela anti-replay (padrão `900s`). |
| `RATE_LIMIT_STORE` | Opcional | Backend | Homolog / Prod | Não | `auto`, `postgres`, `firestore` ou `memory`. |
| `FIREBASE_PROJECT_ID` | Homolog Firebase | Backend | Homolog | Não | Projeto independente `ibarbear`. |
| `FIRESTORE_DATABASE_ID` | Homolog Firebase | Backend | Homolog | Não | `(default)` (permitido apenas para `ibarbear` em homolog ou emulador). |
| `FIREBASE_DATABASE_ID` | Alias opcional | Backend | Homolog | Não | Alias legado de `FIRESTORE_DATABASE_ID`. |
| `FIREBASE_PLAN_MODE` | Opcional | Backend | Homolog | Não | `auto`, `spark`, `blaze`, `ai_shared_quota`. |
| `FIREBASE_EDITION` | Opcional | Backend | Homolog | Não | `auto`, `standard`, `enterprise`. |
| `FIREBASE_REGION` | Opcional | Backend | Homolog | Não | `southamerica-east1` (confirmar região efetiva no console). |
| `GOOGLE_APPLICATION_CREDENTIALS` | Condicional | Backend | Homolog Firebase | **Sim (caminho)** | Caminho para arquivo de credencial fora do repositório Git. |
| `FIREBASE_CLIENT_EMAIL` | Condicional | Backend | Homolog Firebase | **Sim** | E-mail da conta de serviço dedicada (`roles/datastore.user`). |
| `FIREBASE_PRIVATE_KEY` | Condicional | Backend | Homolog Firebase | **Sim** | Chave privada apenas no painel secreto do servidor (nunca no Git). |
| `STORAGE_PROVIDER` | Opcional | Backend | Homolog / Prod | Não | `local`, `external` ou `firebase`. |
| `STORAGE_LOCAL_DIR` | Opcional | Backend | Homolog / Prod | Não | Diretório persistente para uploads (padrão `./storage/uploads`). |
| `STORAGE_MAX_UPLOAD_BYTES` | Opcional | Backend | Homolog / Prod | Não | Limite de tamanho de upload (padrão 5 MB). |
| `SPARK_DAILY_READ_LIMIT` / `WRITE` / `DELETE` / `AI_SHARED_DAILY_REALTIME_LIMIT` / `SPARK_MONTHLY_EGRESS_BYTES_LIMIT` | Opcional | Backend | Homolog / Superadmin | Não | Limiares internos de alerta (50/70/85/95%). |
| `GEMINI_API_KEY` | Não (não usada hoje) | Backend | Opcional futura | **Sim** | Declarada no schema `env.ts`, mas sem chamadas ativas no código atual. |

## Variáveis que PODEM / DEVEM ser removidas da Hostinger
- **`VITE_GEMINI_API_KEY`** — **REMOVER IMEDIATAMENTE.** Não existe no código e prefixos `VITE_*` expõem segredos no navegador.
- **`GOOGLE_API_KEY`** — **REMOVER.** Não é referenciada em nenhum arquivo do projeto.
- **`GEMINI_API_KEY`** — Opcional remover agora (nenhuma rota ativa consome o SDK `@google/genai`).
