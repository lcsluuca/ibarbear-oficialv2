# iBarbear Studio 3.2.2 — Guia de Implantação (Produção)

Este guia descreve os passos necessários para implantar o **iBarbear Studio 3.2.2** de forma independente em **Google Cloud Run** (ou servidor Node.js/Docker) conectado ao **Cloud SQL (PostgreSQL)**.

## 1. Arquitetura de Execução
- **Servidor único Node.js (`server.ts`)**: Em produção (`NODE_ENV=production`), serve a API Express (`/api/*`) e os arquivos estáticos compilados em `./dist` na porta definida por `PORT` (padrão `3000` local, `8080` ou `3000` no Cloud Run conforme configuração do serviço).
- **Persistência**: PostgreSQL / Cloud SQL gerenciado via `pg` e Drizzle ORM (`src/db/index.ts`).

## 2. Pré-requisitos Externos (Fora do Repositório)
Antes de promover para produção, provisione no provedor externo:
1. Instância PostgreSQL / Cloud SQL com TLS habilitado e dois usuários distintos:
   - `SQL_ADMIN_USER`: utilizado exclusivamente durante janelas de migração DDL (`npm run db:migrate`).
   - `SQL_USER`: utilizado pelo processo em execução da aplicação (privilégio mínimo DML: `SELECT, INSERT, UPDATE, DELETE`, sem `DROP`/`CREATE`).
2. Serviço SMTP transacional (ex.: Resend, Postmark, SendGrid ou Amazon SES) com domínio verificado (`SPF`, `DKIM`, `DMARC`).
3. Conta Mercado Pago de produção (`MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`, `MERCADOPAGO_COLLECTOR_ID`).
4. Projeto Firebase configurado caso utilize Google Sign-In (`FIREBASE_PROJECT_ID` / `VITE_FIREBASE_*`).

## 3. Fluxo de Build e Migração Segura
Nunca execute DDL automático no boot da aplicação web. Siga a ordem abaixo em cada release:

```bash
# 1. Instalar dependências de produção/build
npm ci

# 2. Compilar frontend (Vite) e validar tipos
npm run lint
npm run build

# 3. Validar variáveis e plano de migrações sem alterar dados
npm run db:check

# 4. Aplicar migrações versionadas usando credencial administrativa (SQL_ADMIN_USER)
npm run db:migrate
```

### Rollback da Migração 3.2.2 (Emergência)
Caso seja necessário reverter exclusivamente os objetos da migração `0001_security_322.sql` em ambiente de homologação/produção:
- Utilize o script SQL explícito `./drizzle/rollback_0001_security_322.sql` após validar backup prévio.
- As tabelas históricas de negócio (`users`, `barbershops`, `appointments`, `orders`, `clients`, `audit_logs`) não são removidas por esse rollback.

## 4. Provisionamento do Primeiro Superadministrador em Produção
O endpoint público `/api/superadmin/claim` é bloqueado automaticamente em `APP_ENV=production` (`HTTP 403`). Crie o operador inicial via terminal seguro com acesso ao banco:

```bash
ADMIN_EMAIL="operador@seudominio.com.br" \
ADMIN_NAME="Administrador Principal" \
ADMIN_PASSWORD="SuaSenhaForteAqui123!" \
ADMIN_ROLE="global_admin" \
npm run admin:provision
```

Após o primeiro login em `/admin`, acesse **Saúde do Sistema** e ative o **MFA TOTP**, guardando os códigos de recuperação em cofre de senhas da equipe.

## 5. Configuração do Webhook Mercado Pago
- Cadastre no painel do Mercado Pago a URL:
  `https://SEU_DOMINIO/api/webhooks/mercadopago`
- Selecione os eventos de `payment`.
- Copie o **Segredo de Assinatura** gerado pelo Mercado Pago para `MERCADOPAGO_WEBHOOK_SECRET`.
- Recomenda-se preencher `MERCADOPAGO_COLLECTOR_ID` com o ID numérico da conta recebedora para impedir aprovação cruzada de pagamentos de outras contas.

## 6. Probes de Saúde (Cloud Run / Load Balancer)
- **Liveness Probe**: `GET /api/health/live` → retorna `HTTP 200` com versão (`3.2.2`).
- **Readiness Probe**: `GET /api/health/ready` → verifica conexão com PostgreSQL (timeout de 2,5s) e presença das tabelas críticas. Retorna `HTTP 200` se pronto ou `HTTP 503` se banco/schema estiver indisponível, sem expor credenciais ou strings de conexão.

## 7. Checklist Final antes de Abrir Tráfego Comercial
- [ ] `APP_ENV=production`, `NODE_ENV=production`, `STRICT_ENV_VALIDATION=true`
- [ ] `APP_URL` apontando para o domínio HTTPS final
- [ ] `SESSION_SIGNING_SECRET` aleatório com no mínimo 32 caracteres armazenado em Secret Manager
- [ ] `SQL_SSL=true` com certificado validado em produção
- [ ] `SMTP_*` validado e testado
- [ ] `MERCADOPAGO_WEBHOOK_SECRET` configurado e testado com assinatura real
- [ ] Backup automático e Point-in-Time Recovery (PITR) ativos no Cloud SQL
