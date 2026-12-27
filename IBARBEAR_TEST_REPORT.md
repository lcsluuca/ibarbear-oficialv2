# iBarbear Studio 4.0.0-beta.8 — Relatório de Testes e Verificação

**Data**: 2026-12-27  
**Versão testada**: `4.0.0-beta.8`  
**Banco alvo**: Firebase Cloud Firestore (`ibarbear` / `(default)` / `southamerica-east1` / `standard` / `spark`)

---

## 1. Resumo Executivo (Honestidade Estrita)

| Camada | Status | Resultado Exato |
|---|---|---|
| TypeScript (`tsc --noEmit` / `lint_applet`) | `TESTADO_LOCALMENTE` | **APROVADO** (0 erros) |
| Build servidor (`npm run build:server`) | `TESTADO_LOCALMENTE` | **APROVADO** (`server.js` — `781.8kb`) |
| Build cliente (`vite build --bypass-lock`) | `TESTADO_LOCALMENTE` | **APROVADO** (`dist/`, `MAPS=0`) |
| Regras Firestore estático (`npm run rules:lint`) | `TESTADO_LOCALMENTE` | **APROVADO** (`eslint firestore.rules`) |
| Testes unitários (`npm run test:unit`) | `TESTADO_LOCALMENTE` | **51 / 51 aprovados** (`0` falhas) |
| Integração HTTP Firestore (`npm run test:phase2`) | `TESTADO_LOCALMENTE` | **8 / 8 aprovados** (`0` falhas) |
| Ciclo completo em Firestore vazio (`npm run test:empty-firestore`) | `TESTADO_LOCALMENTE` | **7 / 7 aprovados** (`0` falhas) |
| Matriz `CT-141..CT-200` (`npm run test:ct141-200`) | `TESTADO_LOCALMENTE` | **58 `EXECUTED_LOCAL_ACID` \| 0 falhas \| 1 `BLOCKED` (`CT-156`) \| 1 `LEGACY_OPTIONAL` (`CT-199`)** |
| Boot isolado `node server.js` sem `SQL_*` (4 cenários) | `TESTADO_LOCALMENTE` | **4 / 4 aprovados** |
| Servidor preview reiniciado (`/api/health/live` e `/ready`) | `TESTADO_LOCALMENTE` | `/live` **`200`** (`4.0.0-beta.8`); `/ready` **`503`** honesto (`database: unavailable`) |
| Auditoria de pacotes prod (`npm audit --omit=dev --audit-level=high`) | `TESTADO_LOCALMENTE` | **0 altas/críticas** (4 moderadas transitivas) |
| **Emulador oficial Firebase (Auth + Firestore + Rules)** | **`NAO_EXECUTADO_LOCALMENTE`** | Java JDK ausente no container (`javaInstalled: false`). Workflow pronto em `.github/workflows/firebase-tests.yml` (Temurin Java JDK 25). |
| **Firestore real (`ibarbear` / `southamerica-east1`)** | **`NAO_EXECUTADO`** | Conta de serviço dedicada (`roles/datastore.user`) ainda não configurada no ambiente. |

> **Declaração explícita**: nenhum teste foi executado contra o projeto real `ibarbear`, contra o banco Korte (`continual-quill-37cdj`), contra ELECE ou contra o emulador oficial Firebase com JVM neste container. Todos os testes locais acima rodaram com o motor transacional Firestore isolado em memória (`LOCAL_ACID_TEST`).

---

## 2. Detalhamento dos Testes Executados Localmente

### 2.1 Boot Isolado de Produção (`node server.js`) com ZERO `SQL_*`

Executado removendo explicitamente `SQL_*`, `FIREBASE_*`, `FIRESTORE_*` e `GOOGLE_APPLICATION_CREDENTIALS` do processo:

1. **`CASE_A_HOMOL_NO_CREDS`** (`NODE_ENV=production APP_ENV=homologation DATABASE_PROVIDER=firestore`):
   - `/api/health/live` → HTTP `200`, `version: "4.0.0-beta.8"`, `status: "ok"`.
   - `/api/health/ready` → HTTP **`503`**, `status: "degraded"`, `databaseProvider: "firestore"`, `checks.database: "unavailable"`, `checks.configuration: "incomplete"`.
2. **`CASE_B_PROD_BLOCKED`** (`NODE_ENV=production APP_ENV=production DATABASE_PROVIDER=firestore` sem `ALLOW_PRODUCTION_FIRESTORE`):
   - Processo encerrou com **`exit code 1`** bloqueando produção conforme trava de segurança.
3. **`CASE_C_POSTGRES_REJECTED`** (`DATABASE_PROVIDER=postgres`):
   - Processo encerrou com **`exit code 1`** rejeitando explicitamente o provedor legado.
4. **`CASE_D_TEST_INMEM_READY`** (`NODE_ENV=production APP_ENV=test ALLOW_IN_MEMORY_FIRESTORE_TEST=true DATABASE_PROVIDER=firestore`):
   - `/api/health/ready` → HTTP `200`.
   - `POST /api/superadmin/claim` → HTTP **`403`** (`PUBLIC_CLAIM_DISABLED`).
   - `POST /api/auth/demo` → HTTP `200`.
   - `GET /api/clients` → HTTP `200`.
   - `GET /` (SPA estática de `dist/`) → HTTP `200`.

### 2.2 Ciclo Completo em Firestore Vazio (`npm run test:empty-firestore`) — 7/7 OK

1. Sobe com Firestore vazio e zero `SQL_*`; bloqueia `/api/superadmin/claim` (`403`).
2. Cadastra primeiro dono + barbearia sem elevar a Super Admin.
3. Cadastra segunda barbearia e valida isolamento multi-tenant.
4. Cria profissionais, serviços, produtos, agenda e agendamento inicial.
5. Executa abertura de caixa, venda PDV com baixa atômica de estoque (`10 → 8`), fechamento de caixa, repasse de comissão e webhook Mercado Pago simulado (ativação do plano `monthly`).
6. Confirma que `scripts/provision-admin.ts` rejeita execução sem `--confirm-owner`.
7. Exporta e reimporta snapshot completo simulando persistência após reinício sem SQL.

### 2.3 Integração HTTP (`npm run test:phase2`) — 8/8 OK

1. Health endpoints reportam `firestore` e `4.0.0-beta.8` sem vazar segredos.
2. Demo auth, sessão persistida, `/api/clients` e revogação no logout.
3. CRUD de clientes e `sharedPhoneFlag=true` automático.
4. Upload/leitura/exclusão de foto via `StorageProvider` (`imageData=null`).
5. Prevenção de double-booking concorrente no agendamento público.
6. Sandbox enter/seed/reset/isolamento.
7. Invariantes transacionais (caixa, PDV split/desconto/estoque/estorno, duplo pagamento de comissão, webhook MP).
8. Telemetria e reset de cotas Firestore no `/api/superadmin/firestore/quota`.

### 2.4 Matriz `CT-141..CT-200` — 58/60 `EXECUTED_LOCAL_ACID`

- **58 aprovados localmente** (`CT-141` a `CT-155`, `CT-157` a `CT-198`, `CT-200`).
- **1 `BLOCKED`**: `CT-156` (negação de acesso direto por SDK cliente exige runtime do emulador oficial Firebase com JVM).
- **1 `LEGACY_OPTIONAL`**: `CT-199` (reconciliação legada PG ↔ Firestore arquivada em `/legacy/postgres/migrations/reconciler.ts`, não obrigatória para início limpo Firestore-only).
- **0 falhas**.

---

## 3. Verificações Pendentes (Emulador Oficial e Homologação Real)

1. **GitHub Actions (`.github/workflows/firebase-tests.yml`)**: executar após push para `main` para validar Auth + Firestore Emulator + `firestore.rules` (`CT-156`) + persistência de restart com Temurin Java JDK 25.
2. **Homologação Real (`hml.ibarbear.com` + projeto `ibarbear`)**: após configurar a conta de serviço dedicada `roles/datastore.user` na Hostinger, validar `/api/health/ready` (`200`), Login e-mail/Google, criação da primeira barbearia, agendamento, PDV, caixa, comissões, SMTP e Mercado Pago em modo sandbox/real.
