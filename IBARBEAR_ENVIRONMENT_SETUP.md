# iBarbear Studio 3.2.2 — Configuração de Variáveis e Ambientes

Este documento detalha todas as variáveis de ambiente suportadas pelo **iBarbear Studio 3.2.2** (definidas em `.env.example` e validadas em `src/config/env.ts`), seu comportamento por ambiente e os pré-requisitos externos para operação em produção.

> **Importante**: Nunca armazene segredos reais em repositórios Git ou arquivos versionados. Utilize Secret Manager (ou variáveis de ambiente protegidas da plataforma de hospedagem) em `homologation` e `production`.

---

## 1. Perfis de Ambiente (`APP_ENV` / `NODE_ENV`)

O sistema resolve o ambiente em `resolveAppEnvironment()` (`src/config/env.ts`) para um dos quatro modos:

| Ambiente | Uso | Sessão sem `SESSION_SIGNING_SECRET` | E-mail padrão (`EMAIL_PROVIDER=auto`) | `/api/superadmin/claim` |
|---|---|---|---|---|
| `development` | Desenvolvimento local / AI Studio | Gera chave efêmera em memória por processo | Caixa simulada isolada (`/api/sandbox/email-outbox`) | Permitido (se `SUPERADMIN_ALLOW_PUBLIC_CLAIM` não for `false`) |
| `test` | Execução de testes automatizados (`CT-081..CT-100`) | Gera chave efêmera em memória por processo | Caixa simulada isolada | Configurável (bloqueado quando `false`) |
| `homologation` | Pré-produção / homologação controlada | Gera chave efêmera (recomendado definir fixa) | SMTP real se configurado; senão Sandbox Outbox | Configurável (recomendado `false`) |
| `production` | Operação comercial | **Obrigatório** (`>= 32` chars; `STRICT_ENV_VALIDATION=true` bloqueia o boot) | SMTP obrigatório (`unconfigured_blocked` se ausente) | **Sempre bloqueado** (`HTTP 403 PUBLIC_CLAIM_DISABLED`) |

---

## 2. Catálogo Completo de Variáveis

### 2.1 Execução e URL Pública
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `NODE_ENV` | Sim | `development` | Define modo de execução Express/Vite (`production` serve `./dist`). |
| `APP_ENV` | Sim | Derivado de `NODE_ENV` | Perfil explícito: `development`, `test`, `homologation` ou `production`. |
| `PORT` | Não | `3000` | Porta HTTP do servidor Node.js. |
| `APP_URL` | **Sim** | `""` | URL pública HTTPS oficial usada em links de e-mail transacional e retorno do Mercado Pago. |
| `STRICT_ENV_VALIDATION` | Recomendado `true` | `false` | Quando `true` em `APP_ENV=production`, impede inicialização caso variáveis obrigatórias estejam ausentes (`assertStartupEnvironment`). |

### 2.2 Banco de Dados PostgreSQL / Cloud SQL
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `SQL_HOST` | **Sim** | `""` | Hostname ou Unix socket do PostgreSQL / Cloud SQL. |
| `SQL_PORT` | Não | `5432` | Porta TCP do PostgreSQL. |
| `SQL_DB_NAME` | **Sim** | `""` | Nome do banco de dados PostgreSQL. |
| `SQL_USER` | **Sim** | `""` | Usuário DML da aplicação (`SELECT, INSERT, UPDATE, DELETE` — menor privilégio). |
| `SQL_PASSWORD` | **Sim** | `""` | Senha do usuário de aplicação. |
| `SQL_ADMIN_USER` | Apenas em migrações | `""` | Usuário privilegiado exclusivo para `npm run db:migrate`. Não deve ser usado pelo servidor web. |
| `SQL_ADMIN_PASSWORD` | Apenas em migrações | `""` | Senha administrativa para `npm run db:migrate`. |
| `SQL_SSL` | Recomendado `true` | `false` | Ativa TLS/SSL na conexão PostgreSQL. |
| `SQL_SSL_REJECT_UNAUTHORIZED` | Recomendado `true` | `true` | Valida cadeia do certificado TLS do servidor PostgreSQL. |

### 2.3 Sessões, Criptografia e MFA
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `SESSION_SIGNING_SECRET` | **Sim (`>= 32` chars)** | `""` | Segredo HMAC-SHA256 usado na assinatura de tokens de usuário e superadmin. |
| `SESSION_TTL_SECONDS` | Não | `604800` (7 dias) | Duração máxima das sessões comuns (`300` a `2592000`). |
| `SUPERADMIN_SESSION_TTL_SECONDS` | Não | `14400` (4 horas) | Duração máxima das sessões do console superadmin (`300` a `86400`). |
| `ADMIN_MFA_ENCRYPTION_KEY` | Recomendado | Derivado seguro de `SESSION_SIGNING_SECRET` | Chave dedicada de `>= 32` caracteres para cifrar segredos TOTP (`mfa_secret_enc`) em AES-256-GCM. |

### 2.4 Console Superadministrador
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `SUPERADMIN_ALLOW_PUBLIC_CLAIM` | **Manter `false`** | `""` (`false` em prod) | Em `production`, o endpoint `/api/superadmin/claim` é sempre desabilitado independentemente desta variável. |
| `SUPERADMIN_PASSCODE` | Opcional (break-glass) | `""` | Código de emergência legado opcional; o fluxo principal de produção usa `admin_accounts` individuais com senha + TOTP MFA. |
| `PRIMARY_ADMIN_EMAIL` | Não | `lchonesty0@gmail.com` | E-mail de referência do administrador principal utilizado no seed/organização administrativa. |

### 2.5 E-mail Transacional (SMTP)
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `EMAIL_PROVIDER` | Não | `auto` | `auto` \| `smtp` \| `sandbox`. Em `production`, se `auto` sem SMTP, o envio falha fechado (`unconfigured_blocked`) e registra log crítico. |
| `SMTP_HOST` | **Sim** | `""` | Servidor SMTP (ex.: provedor transacional autenticado). |
| `SMTP_PORT` | Não | `587` | Porta SMTP (`587` STARTTLS ou `465` TLS implícito). |
| `SMTP_SECURE` | Não | `false` (`true` se porta `465`) | Ativa TLS direto na conexão SMTP. |
| `SMTP_USER` | Sim (se autenticado) | `""` | Usuário SMTP. |
| `SMTP_PASSWORD` | Sim (se autenticado) | `""` | Senha ou token API SMTP. |
| `SMTP_FROM_NAME` | Não | `IBarbear Studio` | Nome exibido como remetente. |
| `SMTP_FROM_EMAIL` | **Sim** | `""` | Endereço remetente com domínio verificado (`SPF`/`DKIM`). |

### 2.6 Pagamentos (Mercado Pago)
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `MERCADOPAGO_ACCESS_TOKEN` | Sim (se cobrança ativa) | `""` | Token privado da API Mercado Pago usado para checkout e consulta autoritativa de pagamentos. |
| `MERCADOPAGO_WEBHOOK_SECRET` | **Sim em Prod** | `""` | Segredo de assinatura HMAC (`x-signature`) do webhook. Sem ele, `/api/webhooks/mercadopago` retorna `HTTP 503` em produção. |
| `MERCADOPAGO_COLLECTOR_ID` | Recomendado | `""` | ID numérico da conta recebedora no Mercado Pago para impedir ativação por notificações de contas divergentes. |
| `MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS` | Não | `900` (15 min) | Janela de tolerância anti-replay para o timestamp `ts` do cabeçalho `x-signature`. |

### 2.7 Proteção contra Abuso e Recursos Opcionais
| Variável | Obrigatória em Prod | Padrão | Descrição |
|---|---|---|---|
| `RATE_LIMIT_STORE` | Não | `auto` | `auto` \| `postgres` \| `memory`. `auto` usa PostgreSQL (`rate_limit_buckets`) sempre que o banco estiver configurado. |
| `GEMINI_API_KEY` | Não | `""` | Chave opcional para recursos auxiliares; não utilizada no núcleo de segurança 3.2.2. |

---

## 3. Verificação Pós-Configuração
1. Rode `npm run db:check` para confirmar conexão PostgreSQL e plano de migrações sem alterações destrutivas.
2. Após subir o serviço, valide `GET /api/health/ready` (`HTTP 200`).
3. Faça login no console `/admin` e abra a aba **Saúde do Sistema** para conferir o status em tempo real de banco, sessão persistente, modo SMTP, blindagem Mercado Pago, bloqueio do `/claim` e pendências externas restantes.
