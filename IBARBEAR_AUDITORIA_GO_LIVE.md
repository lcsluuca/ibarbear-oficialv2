# Auditoria Técnica de Prontidão para Produção (Go-Live Readiness Assessment) — iBarbear Studio 3.2.1

**Data da Auditoria:** 23/12/2026  
**Escopo:** Análise estática completa do código-fonte, configurações, esquema de persistência, integrações e suítes de verificação do repositório atual (`iBarbear Studio 3.2.1`, marca de interface/configuração `Korte` / `IBarbear`).  
**Natureza da Auditoria:** Diagnóstico técnico somente leitura. Nenhuma alteração de código, configuração, migração de banco de dados, cobrança ou teste invasivo foi executado durante esta etapa.

---

## Sumário Executivo e Parecer Inicial (Go / No-Go)

| Cenário de Lançamento | Parecer | Justificativa Objetiva |
|---|---|---|
| **Comercialização aberta / SaaS automatizado em produção** | **NO-GO** | Existem bloqueadores `P0` críticos: ausência de `SESSION_SIGNING_SECRET` obrigatório no `.env.example` (com fallback aleatório em memória que derruba sessões a cada reinício), ausência de servidor SMTP (recuperação de senha não envia e-mail e código de verificação é exposto na API), ausência de assinatura recorrente automática no Mercado Pago (uso exclusivo de checkout avulso sem `preapproval` ativo), ausência de login real para membros de equipe (`team_members` sem fluxo de convite/acesso), ausência de endpoint `/health` e ausência de migrações SQL versionadas (`./drizzle`). |
| **Piloto fechado / validação assistida com poucas barbearias** | **GO CONDICIONAL** | O núcleo operacional (agendamento atômico com `pg_advisory_xact_lock`, PDV, comandas, caixa com fechamento e alertas, DRE, comissões, auditoria imutável, 40 checagens de integridade e isolamento por `barbershop_id`) está implementado e validado em código. Porém, exige obrigatoriamente a configuração prévia de variáveis de ambiente seguras (`SESSION_SIGNING_SECRET`, `SUPERADMIN_PASSCODE`, `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`), backups verificados no Cloud SQL e operação exclusiva pelo usuário proprietário (`owner`). |

---

## 1. Arquitetura

### 1.1 Arquitetura completa do projeto
O projeto segue uma arquitetura **monolítica full-stack em TypeScript** (SPA React + servidor HTTP Express no mesmo processo Node.js) conectada a um banco relacional **PostgreSQL** gerenciado e a serviços auxiliares externos:

```text
┌───────────────────────────────────────────────────────────────────────────┐
│ Cliente (Browser / PWA Instalável — Vite React 19 SPA)                    │
│ • Rotas SPA: /, /auth, /onboarding, /app, /admin (Superadmin), /b/:slug   │
│ • Offline / Cache estático: vite-plugin-pwa (Workbox)                     │
│ • Exportações locais: jsPDF + write-excel-file + Recharts                 │
│ • Auth OAuth client-side: Firebase Auth Web SDK (Google Sign-In popup)    │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ HTTPS / Fetch JSON (/api/*)
                                │ Auth: Cookie HttpOnly `korte_session`
                                │       ou Bearer (`kt.*` / Firebase ID Token)
                                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ Backend Unificado (server.ts — Node.js + Express 4 em 0.0.0.0:3000)       │
│ • Em dev: Vite Middleware Mode (HMR/WS desabilitado)                      │
│ • Em prod: Serve estáticos de dist/ + API REST /api/*                     │
│ • Módulos de rota: server.ts, financeRoutes.ts, studio32Routes.ts         │
│ • Middleware auth.ts: scrypt, HMAC-SHA256 tokens, Firebase Admin verify   │
│ • Regras puras compartilhadas: src/utils/*.ts (validadas via tsx --test)  │
└───────────┬───────────────────────────────┬───────────────────────────────┘
            │ Drizzle ORM + node-postgres   │ HTTPS REST
            │ (Pool max: 10 conexões)       │
            ▼                               ▼
┌───────────────────────────────┐ ┌─────────────────────────────────────────┐
│ PostgreSQL (Cloud SQL)        │ │ Serviços Externos                       │
│ • 27 tabelas multi-tenant     │ │ • Firebase Auth (verificação de tokens) │
│   isoladas por barbershop_id  │ │ • Mercado Pago API (Checkout/Webhooks)  │
│ • Fotos de corte (base64 text)│ │ • WhatsApp (apenas links wa.me client)  │
└───────────────────────────────┘ └─────────────────────────────────────────┘
```

### 1.2 Tecnologias utilizadas no Frontend
- **Core:** React `19.0.1`, TypeScript `7.0.2`, Vite `8.3.0`.
- **Estilização e Animação:** Tailwind CSS `4.3.3` (`@tailwindcss/vite`), `motion` `12.38.0`, `lucide-react`.
- **Gráficos e Exportação:** `recharts` `3.8.1`, `jspdf` `4.2.1`, `jspdf-autotable` `5.0.7`, `write-excel-file` `3.0.12`.
- **PWA e Roteamento:** `vite-plugin-pwa` `1.2.0` (Workbox com `navigateFallbackDenylist: [/^\/api\//]`), roteamento customizado via History API (`src/hooks/useRouter.ts`) sem `react-router`.
- **Autenticação Social:** `firebase` `13.5.1` (`firebase/auth`, `GoogleAuthProvider`, `signInWithPopup`).

### 1.3 Tecnologias utilizadas no Backend
- **Runtime e Framework:** Node.js com `tsx` `4.21.0`, Express `4.21.2`, `dotenv`.
- **Validação e Segurança:** `zod` `4.6.7`, `node:crypto` (`scrypt`, `timingSafeEqual`, HMAC-SHA256).
- **Persistência e Auth Admin:** `drizzle-orm` `0.45.4`, `pg` `8.23.1`, `drizzle-kit` `0.31.11`, `firebase-admin` `14.7.0`.
- **Dependência instalada sem uso ativo:** `@google/genai` `2.4.0` consta em `package.json`, mas não possui chamadas em produção.

### 1.4 Onde o Backend e o Frontend estão hospedados atualmente
- **Ambiente atual de desenvolvimento/preview:** Ambos rodam juntos no mesmo processo (`tsx server.ts` na porta `3000`, `0.0.0.0`) em containers gerenciados pelo ambiente **Google AI Studio / Cloud Run** (`us-east1`, conforme URLs de preview/dev do ambiente).
- **Build de produção previsto no código:** Em `NODE_ENV=production`, o script `npm run build` (`vite build`) gera a pasta `dist/` e o próprio `server.ts` (`IS_PROD`) serve `dist/` via `express.static` junto das rotas `/api/*` (`"start": "tsx server.ts"` em `package.json`).

### 1.5 Comunicação entre os componentes
- O frontend SPA realiza chamadas REST JSON via `fetch` (`src/lib/api.ts`) com timeout de `15s`, cabeçalho CSRF `X-Requested-With: KorteSPA`, suporte a `credentials: 'include'` (cookie `HttpOnly` `korte_session`) e fallback/override via `Authorization: Bearer` em memória (`memorySessionToken`, `memorySuperadminToken` ou `auth.currentUser.getIdToken()`).
- Requisições `GET` têm retry automático único em erros transitórios (`502/503/504` ou erro de rede).
- O backend valida sessão/token no middleware (`src/middleware/auth.ts`), consulta o PostgreSQL via Drizzle ORM, aplica locks transacionais (`FOR UPDATE` e `pg_advisory_xact_lock`) quando necessário e devolve JSON.

### 1.6 Dependências exclusivas do ambiente AI Studio
- Injeção automática de variáveis de conexão (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`) e runtime gerenciado do preview AI Studio.
- Configuração automática de projeto Firebase via `firebase-applet-config.json` (usado pelo `firebase-admin` apenas com `projectId` e pelo Web SDK para Google Sign-In).
- `metadata.json` declara `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API` e `.env.example` lista `GEMINI_API_KEY`, porém nenhuma funcionalidade atual consome essa capacidade.
- Bloqueio intencional de WebSocket/HMR em `server.ts:3452-3470` e `vite.config.ts` (`DISABLE_HMR === 'true'`) adaptado ao proxy de iframe do AI Studio.

### 1.7 Componentes necessários para implantação independente em produção
Para rodar fora do AI Studio (ex.: Cloud Run próprio, Fly.io, Render, ECS ou VPS):
1. Serviço Node.js (`npm run build && NODE_ENV=production npm start`) atrás de HTTPS/TLS reverso com `X-Forwarded-Proto` e `X-Forwarded-Host` corretos (`app.set('trust proxy', 1)` já configurado).
2. Instância **PostgreSQL 15+** (Cloud SQL, RDS ou Supabase/Neon) com SSL habilitado na string/pool de conexão e rotina de migrações SQL versionadas.
3. Projeto **Firebase** próprio (para Google Sign-In) com domínios autorizados configurados no Firebase Console, ou substituição por OAuth2 direto.
4. Conta **Mercado Pago** de produção com `MERCADOPAGO_ACCESS_TOKEN` e `MERCADOPAGO_WEBHOOK_SECRET` configurados e `APP_URL` apontando para o domínio público final.
5. **Segredos de runtime obrigatórios** (`SESSION_SIGNING_SECRET`, `SUPERADMIN_PASSCODE`).
6. **Provedor SMTP / E-mail Transacional** (atualmente ausente) para verificação de e-mail e recuperação de senha.
7. **Object Storage (GCS/S3)** (recomendado para retirar fotos binárias em base64 do PostgreSQL).

---

## 2. Banco de Dados

### 2.1 Banco utilizado e hospedagem
- **Engine:** **PostgreSQL** acessado via `pg.Pool` (`src/db/index.ts`) e Drizzle ORM (`src/db/schema.ts`).
- **Hospedagem:** **Cloud SQL (PostgreSQL)** provisionado no ambiente do projeto (conexão via variáveis `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`).
- **Observação importante sobre `firebase-applet-config.json`:** Embora o arquivo de configuração do Firebase exista e a plataforma mencione Firestore em metadados gerais, **o aplicativo não utiliza Firestore para dados operacionais**; 100% da persistência da aplicação reside no PostgreSQL.

### 2.2 Persistência permanente vs temporária
- Toda a persistência operacional (usuários, barbearias, profissionais, equipe, clientes, agendamentos, estoque, caixas, comandas, pagamentos, contas a pagar/receber, comissões, auditoria, relatórios de integridade e erros de cliente) é **permanente em PostgreSQL**.
- **Dados voláteis / locais:** Apenas tokens em memória JS (`memorySessionToken`), tema claro/escuro (`localStorage`), preferências do modal de cookies (`localStorage` chave `ibarbear_cookies`), cache offline PWA (Workbox) e o bucket in-memory de rate limit para `/api/diagnostics/client-error` (`errorLogRateBuckets` em `server.ts:276`).
- **Ambientes especiais no banco:** O tenant demo (`isDemo: true`, slug `studio-navalha`) e os tenants Sandbox (`isSandbox: true`, vinculados via `sandboxParentShopId`) são gravados no mesmo PostgreSQL, porém separados por `barbershop_id` e flags dedicadas.

### 2.3 Estrutura principal de tabelas e relacionamentos (`src/db/schema.ts`)
O schema possui **28 definições de tabela** em PostgreSQL com chaves estrangeiras e cascatas explícitas:
- **Núcleo SaaS e Acesso:** `users`, `barbershops` (`ownerId -> users.id`, `mpPreapprovalId`, `isSandbox`, `sandboxParentShopId`), `team_members` (`barbershopId`, `userId`, `professionalId`), `subscription_payments`, `support_tickets`, `platform_config`.
- **Operação e CRM:** `professionals`, `services`, `products`, `stock_movements`, `clients` (índices por `barbershopId` e `(barbershopId, normalizedPhone)`), `client_cut_photos`, `client_activity_notes`, `appointments` (`clientId ON DELETE SET NULL`, `professionalId`, `serviceId`, snapshots de preço/comissão/taxa).
- **Financeiro / ERP:** `cash_registers` (índice único parcial `cash_registers_one_open_per_shop_idx` garantindo no máximo 1 caixa aberto por barbearia), `cash_movements` (`idempotencyKey` unique), `orders` (`idempotencyKey` unique por loja), `order_items`, `order_payments` (`idempotencyKey` unique), `expense_categories`, `financial_entries` (índice único parcial `financial_entries_recurrence_seq_idx`), `commission_rules`, `commission_payouts`, `financial_goals`, `gift_cards`.
- **Governança e Diagnóstico:** `audit_logs`, `integrity_reports`, `client_error_logs`.

### 2.4 Isolamento entre barbearias (Multi-Tenant)
- **Implementado na camada de aplicação:** Todas as tabelas operacionais possuem `barbershop_id NOT NULL` com índice próprio, e as queries em `server.ts`, `financeRoutes.ts` e `studio32Routes.ts` filtram por `eq(tabela.barbershopId, shop.id)`.
- **Lacunas identificadas no isolamento:**
  1. **Ausência de Row-Level Security (RLS) no PostgreSQL:** O isolamento depende 100% da disciplina das queries no backend; uma query sem `where(barbershopId)` vazaria dados entre tenants.
  2. **Risco em `getOrCreateOwnerBarbershop` (`server.ts:347-374`) vs `team_members`:** A resolução de tenant atual procura apenas `eq(barbershops.ownerId, user.id)`. Não existe verificação de vínculo multi-usuário por `team_members` na entrada do workspace (detalhado na Seção 3).
  3. **`order_payments.idempotencyKey` e `cash_movements.idempotencyKey`:** Em `schema.ts`, são `unique()` globais e não compostos com `barbershopId` (enquanto `orders.idempotencyKey` usa unique composto `(barbershopId, idempotencyKey)`). Embora UUIDs não colidam na prática, chaves personalizadas enviadas por clientes poderiam colidir entre tenants distintos.

### 2.5 Estratégia de migrações
- **Lacuna crítica (`P0`):** `src/db/drizzle.config.ts` aponta `out: './drizzle'`, porém **não existe pasta `./drizzle/` com migrações SQL versionadas no repositório** (verificado no sistema de arquivos).
- Também `src/db/drizzle.config.ts:26` define `ssl: false`.
- Sem histórico versionado de migrações (`drizzle-kit generate` + `migrate`), deploys contínuos em produção dependem de `drizzle-kit push` manual, sem controle de rollback nem rastreabilidade de alterações de schema entre releases.

### 2.6 Backups automáticos e restauração
- **Não verificável com o acesso disponível:** O código-fonte não contém scripts de backup/restore, verificação de snapshots ou configuração Terraform/IaC do Cloud SQL. A existência de backups automáticos, PITR (Point-in-Time Recovery) e retenção depende exclusivamente da configuração do painel Cloud SQL no GCP, que não é acessível a partir do workspace.

### 2.7 Armazenamento de anexos e imagens
- **Fotos de cortes de clientes (`client_cut_photos`):** Comprimidas no navegador para JPEG/PNG/WebP (até ~1 MB) e gravadas **diretamente como strings Base64 dentro da coluna `image_data` (`text`) no PostgreSQL** (`server.ts:2383-2462`), sendo servidas via rota autenticada `/api/clients/:id/photos/:photoId/file`.
- **Logos, capas, galeria e fotos de profissionais/produtos:** Aceitam apenas URLs externas (`http/https` ou caminho relativo `/`) validadas por `safeOptionalUrl`; **não existe upload de arquivos para Cloud Storage (GCS) ou S3**.
- **Impacto:** Armazenar imagens Base64 dentro do banco relacional aumenta em ~33% o tamanho binário, infla backups, degrada I/O e encarece o armazenamento em SSD do PostgreSQL em escala.

---

## 3. Autenticação, Usuários e Permissões (RBAC)

### 3.1 Métodos de login disponíveis
1. **E-mail e senha locais:** Registro (`POST /api/auth/register`) e login (`POST /api/auth/login`) com senha validada (`evaluatePasswordStrength`: mín. 8 caracteres, maiúscula, minúscula e número) e hash via `crypto.scrypt` + salt aleatório de 16 bytes (`src/middleware/auth.ts`).
2. **Google Sign-In via Firebase Auth:** Fluxo popup no frontend (`signInWithGoogle`) enviando ID Token no header `Authorization: Bearer` para `POST /api/auth/firebase-sync`, validado no backend via `adminAuth.verifyIdToken` (`src/lib/firebase-admin.ts`).
3. **Sessão Demonstração (`POST /api/auth/demo`):** Emite token de 12h para o usuário demo `demo@studionavalha.korte.app`.
4. **Console Superadmin:** Autenticação isolada via `POST /api/superadmin/login` (ou `POST /api/superadmin/claim` no primeiro acesso sem env var).

### 3.2 Gestão de sessões, tokens e segredos (`src/middleware/auth.ts`)
- **Mecanismo duplo:** Cookie `HttpOnly` `korte_session` (`SameSite=None; Secure; Partitioned` em HTTPS) + token assinado `kt.<payloadBase64Url>.<hmacSha256>` (validade padrão de 7 dias; 8h para superadmin).
- **Falha crítica `P0` em `SESSION_SIGNING_SECRET`:**
  - `src/middleware/auth.ts:11-12` define `process.env['SESSION_SIGNING_SECRET'] || crypto.randomBytes(32).toString('hex')`.
  - A variável `SESSION_SIGNING_SECRET` **não está documentada em `.env.example`**.
  - **Consequência em produção:** Se não for configurada manualmente no ambiente, cada restart do servidor ou escalonamento horizontal (múltiplas instâncias Cloud Run) gera segredos diferentes por instância, **invalidando imediatamente todas as sessões de usuários logados**.
- **Ausência de revogação de sessão (`P1`):** Tokens `kt.*` são *stateless* e não possuem lista de revogação, `tokenVersion` na tabela `users` nem registro de sessão ativa. Se um token vazar antes de 7 dias (ou após redefinição de senha), ele permanece válido até expirar; o logout limpa apenas o cookie do navegador atual.

### 3.3 Fluxo de recuperação de senha e verificação de e-mail
- **Verificação de e-mail (`POST /api/auth/register` e `POST /api/auth/resend-verification`):** Como **não há provedor SMTP configurado**, o backend gera um código hexadecimal de 6 caracteres e **retorna `verificationCode` diretamente no JSON da resposta HTTP** (`server.ts:606, 720`), sendo exibido na interface (`AuthPage.tsx`) com aviso de ambiente sem SMTP. Em produção real, isso permite que qualquer pessoa crie conta com o e-mail de terceiros e confirme o e-mail sem jamais possuí-lo.
- **Recuperação de senha (`POST /api/auth/forgot-password`, `server.ts:727-757`):** Grava `resetToken` e `resetTokenExpiresAt` no banco e retorna mensagem genérica de sucesso, **mas não envia nenhum e-mail** (não existe integração com Nodemailer, Resend, SendGrid, Postmark ou SES). Logo, **a recuperação de senha por e-mail está inoperante em produção**.

### 3.4 MFA (Autenticação Multifator)
- **Não implementado** nem para proprietários de barbearias nem para o console Superadmin (`/admin`).

### 3.5 RBAC (Controle de Acesso Baseado em Papéis) e Lacuna Estrutural de Equipe
- **O que está implementado:**
  - Matriz completa de 18 permissões (`PermissionMatrix` em `src/utils/erpFinance.ts`) para 6 perfis (`owner`, `manager`, `financial`, `auditor`, `reception`, `barber`).
  - As rotas financeiras e de auditoria (`financeRoutes.ts`, `studio32Routes.ts`) invocam `resolveCallerRoleAndPerms(req, shop)` para validar permissões antes de executar mutações, com registros `auth.permission_denied` na trilha de auditoria e testes unitários cobrindo a matriz (`src/utils/studio32.test.ts`).
- **Lacuna Crítica (`P0`) na autenticação de colaboradores:**
  - `POST /api/team-members` (`src/server/financeRoutes.ts:959-1010`) cria registros na tabela `team_members` **apenas com `name`, `email` e `role`**, deixando `userId = null`.
  - Não existe fluxo de convite por e-mail, vínculo automático por e-mail no login/Google Sync, nem seletor de barbearia vinculada.
  - Além disso, `getOrCreateOwnerBarbershop` (`server.ts:347-397`) busca apenas `where(eq(barbershops.ownerId, user.id))` e cria uma nova barbearia vazia caso o usuário autenticado não seja `ownerId` de nenhuma loja.
  - **Resultado real hoje:** Se um gerente, recepcionista ou barbeiro cadastrado em `team_members` criar conta e fizer login com seu e-mail, o sistema criará uma **nova barbearia separada onde ele é `owner`**, e ele **não conseguirá acessar a barbearia que o cadastrou**. E em `resolveCallerRoleAndPerms` (`financeRoutes.ts:204-206`), se não houver linha em `team_members` ligada ao `userId`, o caller recebe `OWNER_PERMISSIONS` automaticamente porque `resolveTenant` já restringiu `shop` ao `ownerId`. Logo, **as permissões granulares estão prontas no motor e nas rotas, mas não são operáveis por logins reais de funcionários em produção**.

---

## 4. Cobranças, Planos e Assinaturas (Mercado Pago)

### 4.1 Planos e implementação atual
- **Preços no backend (`server.ts:68-71`):** `monthly` = `8900` centavos (R$ 89,00) e `annual` = `89000` centavos (R$ 890,00).
- **Fluxo implementado (`POST /api/subscription/checkout`, `server.ts:2896-3031`):**
  1. Bloqueia checkout no ambiente Sandbox (`403`).
  2. Previne cobrança pendente duplicada nos últimos 5 minutos para o mesmo plano reutilizando `checkoutUrl`.
  3. Insere registro em `subscription_payments` com `status: 'pending'` e `idempotencyKey`.
  4. Se `MERCADOPAGO_ACCESS_TOKEN` estiver definido, chama `POST https://api.mercadopago.com/checkout/preferences` (Checkout Pro avulso) com `external_reference: String(payment.id)` e `notification_url: ${appUrl}/api/webhooks/mercadopago`.

### 4.2 Cobrança recorrente automática vs pagamento avulso
- **Não existe cobrança recorrente automática real:** Embora a coluna `barbershops.mp_preapproval_id` exista em `src/db/schema.ts:89`, **ela nunca é gravada nem lida em `server.ts`**. O sistema usa exclusivamente `checkout/preferences` (pagamento único que concede +30 dias ou +365 dias ao `subscriptionExpiresAt`).
- **Implicação comercial:** Todo mês (ou ano), o cliente precisa clicar novamente em "Assinar plano" e pagar manualmente um novo link do Mercado Pago; não há débito automático mensal no cartão nem gestão de assinatura recorrente (`/preapproval`).

### 4.3 Webhooks e atualização automática de status
- **Implementado (`POST /api/webhooks/mercadopago`, `server.ts:3033-3172`):**
  - Valida assinatura HMAC-SHA256 do header `x-signature` **somente se `MERCADOPAGO_WEBHOOK_SECRET` estiver configurado**. Se a variável estiver vazia, o webhook segue sem validação criptográfica de assinatura (mitigado parcialmente pela consulta ativa `GET /v1/payments/{dataId}` na API do Mercado Pago).
  - Verifica se `record.status !== 'approved'` (idempotência), valida se `transaction_amount * 100 >= record.amountCents` e atualiza transacionalmente `subscription_payments` (`approved`) e `barbershops` (`subscriptionStatus: 'active'`, estendendo `subscriptionExpiresAt`).
- **Lacunas no ciclo de vida de assinaturas:**
  - Não há **job/cron** para transicionar automaticamente `subscription_status` de `trialing`/`active` para `expired`/`past_due` no banco quando a data vence (o bloqueio funciona em tempo de leitura via `isSubscriptionBlocked`, mas o banco mantém `active`/`trialing` até intervenção ou novo pagamento, o que pode distorcer métricas no Superadmin se `calculateSaaSMetrics` considerar apenas status — na prática `calculateSaaSMetrics` trata `trialing` vencido como `expired`, mas trata `active` com data vencida como `active`! Ver `src/utils/finance.ts:534-545`).
  - Não há fluxo de **cancelamento automático** pelo cliente integrado à API do Mercado Pago, nem e-mails de aviso pré-vencimento ou inadimplência (*dunning*).

### 4.4 Diagnóstico da cobrança pendente de R$ 89,00 ("Barbearia LC" em 22/12/2026)
- **Limitação explícita de acesso:** Não temos acesso ao banco de dados do ambiente onde a "Barbearia LC" está cadastrada, aos logs daquele runtime nem ao painel/conta Mercado Pago do lojista. Portanto, **não é possível auditar o registro específico da "Barbearia LC" diretamente**.
- **Explicação técnica exata baseada no código (`server.ts:2942-3026`):** Existem exatamente **duas causas possíveis** no código-fonte atual para um registro `pending` de `R$ 89,00` (`8900` centavos) na aba Assinatura:
  1. **Gateway não configurado naquele ambiente:** Quando `MERCADOPAGO_ACCESS_TOKEN` não está configurado nas variáveis de ambiente do servidor, o endpoint `POST /api/subscription/checkout` (`server.ts:2959-2969`) cria intencionalmente um registro `status: 'pending'` na tabela `subscription_payments` sem `checkoutUrl` e retorna `configured: false`, mantendo a cobrança pendente na tabela.
  2. **Checkout gerado e pagamento não concluído / webhook não recebido:** Quando `MERCADOPAGO_ACCESS_TOKEN` está configurado, o registro nasce `pending` antes da chamada ao Mercado Pago (`server.ts:2942`). Se o usuário gerou o link e fechou a janela sem pagar (ou pagou via Pix/Boleto e o webhook ainda não chegou / `APP_URL` estava apontando para URL interna/errada impedindo a entrega do webhook do Mercado Pago), o registro permanece `pending`.

---

## 5. Painel Superadmin (`/admin`)

### 5.1 Funcionalidades implementadas (`SuperadminPage.tsx` e `server.ts:3179-3433`)
- **Autenticação separada:** Via `SUPERADMIN_PASSCODE` (comparado com `timingSafeEqual`) ou senha definida no banco (`platform_config` chave `superadmin_password_hash`) via `POST /api/superadmin/claim`.
- **KPIs globais:** `MRR estimado`, `ARR estimado`, `Total de estabelecimentos`, `Ativas`, `Pagantes`, `Pendentes`, `A vencer`, `Vencidas`, `Canceladas` e `Agendamentos` globais + gráfico de distribuição por status.
- **Gestão de barbearias:** Busca por nome/slug/dono/cidade, filtros por status e plano, ocultação do tenant demo, ordenação por colunas e **gaveta de detalhes** (`GET/PATCH /api/superadmin/barbershops/:id`) permitindo visualizar dados do dono, últimos 12 pagamentos e alterar manualmente `plan`, `subscriptionStatus`, `isPublished` e `extendDays` (com registro em `audit_logs`).
- **Abas auxiliares:** Visualização somente leitura dos **últimos 25 `support_tickets`** e dos **últimos 30 `audit_logs`**.

### 5.2 Riscos e lacunas operacionais no Superadmin
1. **Risco de captura no primeiro acesso (`P0` se mal configurado):** Se o sistema subir em produção sem `SUPERADMIN_PASSCODE` definido no ambiente e antes de o administrador acessar `/admin`, qualquer visitante anônimo pode chamar `POST /api/superadmin/claim` e definir a senha mestra do SaaS.
2. **Inconsistência de MRR em `calculateSaaSMetrics` (`src/utils/finance.ts:534-537`):** Estabelecimentos com `subscriptionStatus === 'active'` e data `subscriptionExpiresAt` já expirada continuam somando no `MRR estimado` e na contagem de `Ativas`, pois a checagem de expiração dentro dessa função só ocorre para `trialing`.
3. **Sem paginação/escalabilidade:** `GET /api/superadmin/overview` carrega **todas** as barbearias e **todos** os usuários em memória (`server.ts:3268-3271`) e limita fixamente tickets (25) e logs (30), sem busca server-side nem paginação.
4. **Ausência de operação administrativa completa:** Não há gestão de tickets (responder, alterar status `open -> resolved`), não há visualização da tabela `client_error_logs`, não há taxa de churn/retenção SaaS real, não há feature flags por plano nem painel de custos/telemetria de infraestrutura.

---

## 6. Inteligência Artificial

- **Fato comprovado no código-fonte:** Embora `@google/genai` (`^2.4.0`) conste em `package.json`, `GEMINI_API_KEY` conste em `.env.example` e `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API` conste em `metadata.json`, **não existe nenhuma importação ou chamada ao SDK `@google/genai` nem a qualquer modelo de LLM em todo o projeto** (verificado via busca global em `server.ts` e `src/`).
- **Como a "Inteligência" funciona hoje:**
  - Dashboard (`src/utils/finance.ts` — `generateSmartInsights`)
  - Financeiro (`src/utils/erpFinance.ts` — `computeFinancialIntelligence`)
  - Central de Inteligência Verificável (`src/utils/verifiableIntelligence.ts` — `computeVerifiableInsights` servido em `GET /api/finance/intelligence`)
  - **100% dessas rotinas são motores determinísticos em TypeScript puro** que agregam números reais do PostgreSQL (DRE, caixa, estoque, recebíveis, comandas e agendamentos) com rastreabilidade matemática.
- **Implicações para Go-Live:**
  - **Custo variável de IA:** `R$ 0,00` (nenhum token consumido).
  - **Privacidade:** Nenhum dado pessoal (PII) ou financeiro de clientes é enviado para provedores externos de IA.
  - **Resiliência:** O sistema é 100% imune a falhas, latência ou cota de APIs externas de IA.
  - **Atenção comercial:** Caso o marketing ou materiais comerciais prometam "IA generativa / assistente conversacional LLM", isso **ainda não existe** no runtime — hoje existe apenas inteligência analítica determinística baseada em regras auditáveis.

---

## 7. Escalabilidade e Capacidade

> **Aviso Metodológico Obrigatório:** **Nenhum teste de carga, estresse ou benchmark de concorrência em produção foi executado nesta auditoria.** Os limites e gargalos abaixo são **estimativas técnicas analíticas** derivadas diretamente da inspeção do código-fonte e das premissas informadas.

### 7.1 Crescimento volumétrico teórico (Premissas: 5 profissionais, 30 agendamentos/dia/barbearia, 500 clientes/barbearia)

| Cenário | Barbearias | Profissionais | Clientes (`clients`) | Agendamentos / dia | Agendamentos / mês (~30d) | Agendamentos / ano (~365d) | Comandas + Pagamentos estimados / mês (1 ordem + 1 pagto/atend.) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **10 barbearias** | 10 | 50 | 5.000 | 300 | 9.000 | 109.500 | ~18.000 linhas |
| **100 barbearias** | 100 | 500 | 50.000 | 3.000 | 90.000 | 1.095.000 | ~180.000 linhas |
| **500 barbearias** | 500 | 2.500 | 250.000 | 15.000 | 450.000 | 5.475.000 | ~900.000 linhas |
| **1.000 barbearias** | 1.000 | 5.000 | 500.000 | 30.000 | 900.000 | 10.950.000 | ~1.800.000 linhas |
| **10.000 barbearias** | 10.000 | 50.000 | 5.000.000 | 300.000 | 9.000.000 | 109.500.000 | ~18.000.000 linhas |

### 7.2 Gargalos arquiteturais reais identificados no código
1. **`loadWorkspace` sem paginação nem corte temporal (`server.ts:399-494`):** A cada login, refresh ou chamada a `/api/workspace`, o backend executa `backfillClientsForBarbershop` e carrega **todo o histórico** de `appointments`, `clients`, `subscriptionPayments`, `services`, `products` e `professionals` da barbearia para a memória do Node.js e envia tudo em um único JSON para o navegador. Após 12 meses de uso intenso (~11.000 agendamentos por barbearia + ~500 clientes), o payload por workspace fica pesado e lento em dispositivos móveis.
2. **Rotas financeiras carregam 100% do histórico do tenant (`financeRoutes.ts:687-702` e `studio32Routes.ts:175-210`):** `GET /api/finance/overview`, `GET /api/finance/integrity` e `GET /api/finance/intelligence` buscam **todas** as linhas de `orders`, `order_items`, `order_payments`, `financial_entries`, `appointments` e `audit_logs` do tenant sem filtrar por intervalo de datas no SQL, fazendo toda a agregação em JavaScript na memória do processo.
3. **Pool de conexões fixo (`src/db/index.ts:16`):** `max: 10` conexões por processo Node.js. Em escala (500–10.000 barbearias) com múltiplas instâncias Cloud Run escalando horizontalmente, 20 instâncias já consomem até 200 conexões simultâneas — podendo esgotar o `max_connections` do Cloud SQL sem um pooler (PgBouncer / Cloud SQL Auth Proxy gerenciado) ou dimensionamento adequado.
4. **Fotos Base64 em `client_cut_photos.image_data`:** Com 500 clientes/barbearia e média de 1 foto (300 KB–1 MB), 1.000 barbearias somariam **150 GB a 500 GB** dentro do banco PostgreSQL, degradando backups, réplicas e IOPS.
5. **Ausência de paginação em `/api/superadmin/overview` (`server.ts:3264-3327`):** Carrega todas as linhas de `barbershops` e `users` em memória e executa agregação completa sobre `appointments` a cada abertura do painel.
6. **Rate limit em memória (`server.ts:276`):** `errorLogRateBuckets` fica em `Map` local do processo, não compartilhado entre múltiplas réplicas; além disso, **faltam rate limiters** em `/api/auth/login`, `/api/auth/forgot-password` e `/api/public/:slug/appointments`.

### 7.3 Leitura prática por faixa de escala
- **10 a 100 barbearias:** A arquitetura atual suporta operacionalmente com ajustes mínimos (`P0`), desde que `loadWorkspace` e `finance/overview` recebam monitoramento básico e o Cloud SQL tenha RAM adequada.
- **500 a 1.000 barbearias:** Exige obrigatoriamente **paginação e filtros SQL por data** em `appointments`, `orders`, `financial_entries` e `clients`, retirada de fotos Base64 para **Object Storage (GCS/S3)**, remoção do `backfillClientsForBarbershop` do hot-path de login e índices compostos adicionais.
- **10.000 barbearias (~300 mil agendamentos/dia):** Exige arquitetura preparada para alto volume: **connection pooling (PgBouncer)**, réplica de leitura para relatórios/Superadmin, particionamento ou arquivamento de tabelas históricas (`appointments`, `audit_logs`, `order_items`), filas assíncronas para webhooks/e-mails, cache Redis distribuído (disponibilidade pública e rate limiting) e CDN na frente de ativos/imagens.

---

## 8. Custos Estimados de Infraestrutura e Serviços

> **Nota sobre valores:** Não inventamos tabelas de preços ou limites gratuitos permanentes sem consulta aos consoles oficiais de faturamento (GCP, Firebase, Mercado Pago, provedor SMTP/WhatsApp). A tabela abaixo separa claramente **o que está integrado hoje** do **que precisará ser contratado** e indica a **estrutura de custo por componente**.

| Categoria | Situação Atual no Código | Modelo de Cobrança / Fatores de Custo | Observações de Otimização |
|---|---|---|---|
| **1. Hospedagem Frontend + Backend (Cloud Run / Node)** | **Integrado** (container único Node/Express servindo API + `dist/`) | Por vCPU/memória alocada, tempo de requisição e instâncias mínimas (`min-instances`). | Com `min-instances = 0` há *cold start* (~1–3s); em produção comercial recomenda-se `min-instances >= 1` + CDN (Cloudflare/Cloud CDN) para cachear estáticos `dist/`. |
| **2. Banco de Dados (Cloud SQL PostgreSQL)** | **Integrado** (instância única via `SQL_HOST`) | Por vCPU, RAM dedicada, disco SSD alocado (IOPS/GB) e alta disponibilidade (HA/réplica). | **Maior centro de custo fixo inicial.** Remover fotos Base64 do banco e paginar queries evita escalar vCPU/disco prematuramente. |
| **3. Armazenamento de Imagens (GCS / S3)** | **Não integrado** (fotos de corte vão para `text` no Postgres; capa/logo são URLs externas) | Por GB armazenado + operações Class A/B + egress (ou gratuito no egress via CDN compatível). | Migrar `client_cut_photos` para GCS/S3 com URLs assinadas reduz drasticamente o custo do disco SSD do Cloud SQL. |
| **4. Autenticação (Firebase Auth)** | **Integrado** (Google Sign-In + `verifyIdToken` no Admin SDK) | Cobrança por usuários ativos mensais (MAU) acima da faixa gratuita padrão de provedores padrão (Google/Email) no plano Blaze. | Verificar no console Firebase o plano atual (Spark vs Blaze) e cotas vigentes para MAU. |
| **5. Inteligência Artificial (Gemini)** | **Não utilizado em runtime** (`@google/genai` instalado mas sem chamadas) | **Custo atual: R$ 0,00.** Passa a ter custo por milhão de tokens (input/output) apenas se recursos generativos forem implementados no futuro. | Manter motor determinístico para KPIs/auditoria preserva margem e previsibilidade. |
| **6. E-mail Transacional (SMTP / Resend / Postmark / SES)** | **Não integrado** (fluxos de verificação e reset de senha sem envio real) | Assinatura mensal ou por volume de e-mails enviados (ex.: milhares de envios/mês). | Necessário já no `P0` para reset de senha, verificação de conta, alertas de vencimento e convites de equipe. |
| **7. WhatsApp** | **Somente link `wa.me` manual** (sem integração com API oficial) | **Custo atual: R$ 0,00.** Caso evolua para **WhatsApp Business Cloud API** (Meta/BSP), passa a incidir custo por conversa/template (utility/marketing) + eventual mensalidade de BSP. | Manter disparo manual via `wa.me` para CRM de baixo volume e cobrar WhatsApp automático como *add-on* ou plano superior protege a margem sobre R$ 89/mês. |
| **8. Pagamentos (Mercado Pago)** | **Parcialmente integrado** (`checkout/preferences` implementado; recorrente `preapproval` não usado) | Taxa percentual/fixa por transação aprovada (Pix, cartão, boleto) definida na conta Mercado Pago, conforme prazo de recebimento. | Sobre o plano de R$ 89,00/mês, a taxa do gateway (típica ~1%–5% dependendo do meio) deve ser considerada no cálculo de margem líquida unitária. |
| **9. Monitoramento e Logs (Sentry / Cloud Monitoring / Uptime)** | **Apenas `client_error_logs` no banco** (sem alerta nem APM externo) | Plano SaaS (ex.: Sentry) ou ingestão/retenção de logs por GB no Google Cloud Logging/Monitoring. | Configurar ao menos monitor de uptime (`/health`) e alertas de erros `5xx` e latência. |
| **10. Backups e Snapshots** | **Não visível no repo** (depende de política do Cloud SQL) | Custo por GB-mês de backups automatizados + logs binários/WAL para PITR. | Armazenar fotos no Postgres multiplica o custo mensal de backups incrementais. |
| **11. Rede / Egress / CDN** | **Servido direto do Node/Cloud Run** | Custo por GB de transferência de saída (egress) do Cloud Run / Cloud SQL. | Servir assets estáticos e fotos via CDN reduz egress direto do Cloud Run. |

---

## 9. Segurança, Privacidade e LGPD

### 9.1 Controles de Segurança Verificados
- **Pontos positivos implementados:**
  - Senhas com `crypto.scrypt` e salt único de 16 bytes + comparação em tempo constante (`timingSafeEqual`).
  - Cookie de sessão `HttpOnly`, `Secure`, `SameSite=None`, `Partitioned` em HTTPS (`src/middleware/auth.ts`).
  - Proteção CSRF explícita exigindo header `X-Requested-With: KorteSPA` ou validação estrita de `Origin`/`Referer` em requisições autenticadas por cookie (`src/middleware/auth.ts`).
  - Queries parametrizadas via Drizzle ORM (mitigação nativa contra SQL Injection).
  - Validação de entrada com `zod` na maioria das rotas e sanitização de URLs (`safeOptionalUrl`, `sanitizeExternalHref`) contra `javascript:`.
  - Cabeçalhos básicos `X-Content-Type-Options: nosniff` e `Referrer-Policy: strict-origin-when-cross-origin`.
  - Trilha de auditoria imutável (`audit_logs` sem endpoints `PATCH` ou `DELETE` expostos).
- **Vulnerabilidades e lacunas de segurança identificadas:**
  1. **`SESSION_SIGNING_SECRET` opcional (`P0`):** Fallback aleatório em memória quebra sessões e não consta em `.env.example`.
  2. **Webhook Mercado Pago sem exigência obrigatória de `MERCADOPAGO_WEBHOOK_SECRET` (`P0`):** Sem essa variável, o endpoint aceita notificações sem verificar `x-signature` (`server.ts:3042`).
  3. **Verificação de e-mail insegura (`P0`):** `POST /api/auth/register` e `resend-verification` retornam `verificationCode` na resposta JSON, permitindo autoativação de e-mail de terceiros.
  4. **Ausência de Rate Limiting em autenticação e rotas públicas (`P1`):** `/api/auth/login`, `/api/auth/forgot-password`, `/api/superadmin/login` e `/api/public/:slug/appointments` não possuem proteção contra força bruta ou spam automatizado (apenas `/api/diagnostics/client-error` possui bucket em memória).
  5. **Cabeçalhos de segurança incompletos (`P2`):** Ausência de `Content-Security-Policy (CSP)`, `Strict-Transport-Security (HSTS)` e `X-Frame-Options` / `frame-ancestors` explícito (atenção: no preview do AI Studio o app roda em `iframe`, portanto em produção independente deve-se aplicar `frame-ancestors 'self'`).
  6. **Risco de `claim` anônimo no Superadmin (`P0` se sem env var):** Endpoint `/api/superadmin/claim` aberto se `SUPERADMIN_PASSCODE` não estiver definido.

### 9.2 Conformidade LGPD (Lei nº 13.709/2018)
- **Pontos fortes implementados:**
  - **Consentimentos granulares:** Tabela `clients` separa `appointmentRemindersConsent`, `promoConsent` (com `promoConsentAt`, `promoConsentSource`, `promoConsentBy`) e `photoConsent` (com `photoConsentAt`, `photoConsentSource`, `photoConsentBy`).
  - **Fotos privadas:** Upload de foto do corte exige `consentGranted: true` na validação Zod (`server.ts:2400`) e é servido apenas atrás de autenticação do tenant.
  - **Exclusão com preservação fiscal (`DELETE /api/clients/:id`):** Remove dados pessoais do cliente, notas e fotos em cascata, mantendo os snapshots históricos financeiros e agendamentos com `client_id = NULL` (`server.ts:2315-2318`).
  - **Alertas na interface WhatsApp:** `WhatsAppComposerModal.tsx` sinaliza explicitamente quando o cliente não autorizou mensagens promocionais.
- **Lacunas LGPD para Go-Live (`P1`):**
  1. **Política de Privacidade resumida e ausência de Termos de Uso:** `LandingPage.tsx:685-705` exibe apenas 4 parágrafos genéricos; faltam **Termos de Uso / Contrato SaaS (B2B + DPA)**, identificação da empresa controladora/operadora, **canal e e-mail do Encarregado (DPO)**, bases legais detalhadas e prazos de retenção de dados.
  2. **Preferências de Cookies sem aplicação efetiva:** O modal salva `ibarbear_cookies` no `localStorage`, mas não bloqueia nem condiciona nenhum script (hoje não há analytics externo, mas o controle é puramente declarativo).
  3. **Consentimento no agendamento público:** `POST /api/public/:slug/appointments` cria clientes automaticamente com `appointmentRemindersConsent: true` e `promoConsent: false`, mas não exibe aviso/aceite explícito vinculado aos Termos/Privacidade da barbearia na página pública.
  4. **Ausência de exportação de portabilidade (DSAR) e encerramento de conta do lojista:** Não existe botão/endpoint para o titular dos dados exportar seus dados em formato estruturado nem fluxo para o dono encerrar e expurgar/anonimizar sua conta da barbearia.

---

## 10. Confiabilidade, Monitoramento e Continuidade

- **Confiabilidade transacional implementada:**
  - Agendamento atômico com `pg_advisory_xact_lock(shop.id, dateKeyToInt(date))` impedindo *double booking* concorrente.
  - Fechamento de caixa, pagamentos de comandas e movimentações de estoque utilizam `db.transaction` + `.for('update')` + chaves de idempotência (`idempotencyKey`) e índice único parcial para impedir dois caixas abertos simultaneamente.
  - **Testes automatizados existentes no projeto:** 41 testes unitários puros (`npx --yes tsx --test src/utils/*.test.ts`) e 58 casos funcionais de homologação documentados anteriormente (`CT-023` a `CT-080`).
- **Lacunas graves de observabilidade e continuidade:**
  1. **Ausência de endpoint de Health Check (`P0`):** Não existe rota `/health`, `/api/health` ou `/readyz` verificando conectividade com o PostgreSQL para probes de *liveness/readiness* de Load Balancers / Cloud Run.
  2. **Logs de erro do cliente sem visualização (`P1`):** `ErrorBoundary.tsx` e `main.tsx` capturam erros React/JS e enviam para `POST /api/diagnostics/client-error`, gravando na tabela `client_error_logs`, porém **não existe nenhuma rota `GET` nem tela no Superadmin para consultar esses erros**.
  3. **Ausência de APM, alertas e logs estruturados (`P1`):** Backend registra erros apenas com `console.error(...)` em texto livre, sem correlação por `requestId`, sem integração com Sentry/Datadog/Cloud Error Reporting e sem alertas automáticos de queda ou aumento de erros `5xx`.
  4. **Continuidade e Rollback (`P0`):** Sem migrações SQL versionadas nem pipeline de CI/CD automatizado no repositório, a reversão de um deploy com alteração de schema torna-se manual e arriscada.

---

## 11. Integrações Externas e Dependências

| Integração / Biblioteca | Finalidade | Modo de Operação Atual | Criticidade em Produção |
|---|---|---|---|
| **PostgreSQL (`pg` + `drizzle-orm`)** | Banco de dados principal | Ativo via `SQL_HOST/USER/PASSWORD/DB_NAME` | **Crítica** (indisponibilidade derruba 100% do app) |
| **Firebase Auth (`firebase` + `firebase-admin`)** | Login com Google OAuth + verificação JWT | Ativo usando `firebase-applet-config.json` | **Alta** (falha impede login Google; e-mail/senha local continua operando) |
| **Mercado Pago REST API** | Checkout avulso de planos (`preferences`) e consulta/webhook (`v1/payments`) | Ativo apenas se `MERCADOPAGO_ACCESS_TOKEN` presente; sem cobrança recorrente | **Crítica para monetização** (se fora, checkout registra apenas `pending`) |
| **WhatsApp (`https://wa.me/...`)** | Envio manual de lembretes e mensagens pelo navegador | Deep link client-side (`WhatsAppComposerModal.tsx`) | **Baixa** (sem dependência de API ou servidor) |
| **Google Gemini (`@google/genai`)** | Listada no `package.json` e `.env.example` | **Inativa / não utilizada em código** | **Nula hoje** |
| **jsPDF / write-excel-file** | Exportação de DRE, auditoria, caixa e integridade | Execução 100% no browser | **Baixa** (sem dependência externa) |
| **Workbox / `vite-plugin-pwa`** | Cache de estáticos e instalabilidade PWA | Service Worker gerado no build | **Baixa/Média** (atenção à estratégia `autoUpdate` em releases com quebra de API) |

---

## 12. Lacunas Críticas para Produção (Resumo Go / No-Go)

### Bloqueadores `P0` (Impedem Go-Live comercial seguro)
1. **Segredo de sessão obrigatório (`SESSION_SIGNING_SECRET`):** Sem ele no ambiente e em `.env.example`, reinícios ou múltiplas réplicas invalidam todas as sessões.
2. **Fluxo de e-mail transacional (SMTP):** Necessário para tornar funcional a recuperação de senha (`forgot-password`) e remover a exposição do `verificationCode` na resposta JSON da API.
3. **Autenticação real de equipe (`team_members`):** Hoje apenas o `owner` consegue logar e acessar sua barbearia; colaboradores cadastrados não possuem fluxo de convite/acesso à loja do empregador.
4. **Hardening de Billing e Webhook Mercado Pago:** Exigir `MERCADOPAGO_WEBHOOK_SECRET` em produção (sem bypass silencioso), implementar assinatura recorrente real (`preapproval` ou gestão de ciclos) e job de expiração/inadimplência + dunning.
5. **Hardening do Superadmin:** Garantir `SUPERADMIN_PASSCODE` obrigatório em produção para neutralizar o endpoint `/api/superadmin/claim` contra captura inicial.
6. **Migrações SQL versionadas (`drizzle-kit generate` + `migrate`)** e **`GET /api/health`** verificando o PostgreSQL.
7. **Confirmação de Backups/PITR e SSL no banco** no console Cloud SQL (fora do acesso do repositório).

### Riscos Altos `P1` (Necessários antes de escalar > 50–100 barbearias)
- Paginação e filtro temporal em `loadWorkspace`, `finance/overview`, `finance/integrity` e `superadmin/overview`, além de retirar `backfillClientsForBarbershop` do hot-path de login.
- Migrar `client_cut_photos` de Base64 no PostgreSQL para Object Storage (GCS/S3).
- Rate limiting em login, recuperação de senha, superadmin e agendamento público.
- Revogação de sessão (`tokenVersion` em `users`).
- Adequação LGPD completa (Termos de Uso, DPO, política de retenção, aceite no agendamento público, portabilidade/encerramento de conta).
- Painel/consulta de `client_error_logs`, logs estruturados, Sentry/Cloud Monitoring e alerta de `5xx`.

---

## 13. Matriz Completa de Prontidão para Produção e Plano de Ação

### 13.1 Matriz Consolidada de Requisitos e Lacunas

| ID | Categoria | Requisito | Situação atual | Evidência | Arquivo ou serviço responsável | Risco | Prioridade | Recomendação |
|---|---|---|---|---|---|---|---|---|
| **AUD-01** | Arquitetura | Build e execução unificada SPA + API em Node/Express | Implementado e comprovado | `IS_PROD` serve `dist/` + `/api/*` na porta 3000; `npm run build` configurado | `server.ts`, `package.json`, `vite.config.ts` | Baixo | P3 | Configurar CDN para estáticos e `min-instances >= 1` em produção |
| **AUD-02** | Infraestrutura | Endpoint de Health Check (`/health` / `/api/health`) com checagem de DB | Não implementado | Busca global por `/health` retornou zero ocorrências | `server.ts` | Alto | **P0** | Criar `GET /api/health` executando `SELECT 1` com timeout curto |
| **AUD-03** | Banco de Dados | Persistência permanente em PostgreSQL multi-tenant | Implementado e comprovado | 28 tabelas relacionais via Drizzle ORM + `pg.Pool` | `src/db/schema.ts`, `src/db/index.ts` | Médio | P1 | Ativar SSL gerenciado e dimensionar pooler (PgBouncer) antes de escalar |
| **AUD-04** | Banco de Dados | Migrações SQL versionadas e reversíveis (`./drizzle`) | Não implementado | Diretório `./drizzle` inexistente no repositório; `ssl: false` em `drizzle.config.ts` | `src/db/drizzle.config.ts` | Crítico | **P0** | Gerar migração inicial baseline (`drizzle-kit generate`) e versionar no Git |
| **AUD-05** | Banco de Dados | Backups automáticos, PITR e teste de restauração | Não verificável com o acesso disponível | Sem scripts IaC/backup no repositório; depende do painel Cloud SQL | Console GCP / Cloud SQL | Crítico | **P0** | Ativar backups automáticos diários + PITR e validar restore em ambiente de teste |
| **AUD-06** | Armazenamento | Armazenamento escalável de imagens/fotos de clientes | Parcialmente implementado | Fotos até 1 MB em Base64 gravadas na coluna `image_data` do PostgreSQL | `server.ts`, `src/db/schema.ts`, `ClientProfileView.tsx` | Alto | **P1** | Migrar upload para GCS/S3 com URL assinada e remover Base64 do banco |
| **AUD-07** | Segurança | Segredo persistente de assinatura de sessão (`SESSION_SIGNING_SECRET`) | Parcialmente implementado | Fallback `crypto.randomBytes(32)` derruba sessões no restart e falta no `.env.example` | `src/middleware/auth.ts`, `.env.example` | Crítico | **P0** | Tornar `SESSION_SIGNING_SECRET` obrigatório em produção e documentar no `.env.example` |
| **AUD-08** | Segurança | Revogação ativa de sessões / `tokenVersion` | Não implementado | Tokens `kt.*` válidos por 7 dias sem lista de revogação nem invalidação ao trocar senha | `src/middleware/auth.ts`, `src/db/schema.ts`, `server.ts` | Alto | **P1** | Adicionar `tokenVersion` em `users` e invalidar tokens no logout global/reset |
| **AUD-09** | Autenticação | Provedor SMTP real para verificação de e-mail e recuperação de senha | Não implementado | `verificationCode` devolvido na resposta JSON; `forgot-password` não envia e-mail | `server.ts`, `src/components/auth/AuthPage.tsx` | Crítico | **P0** | Integrar SMTP/Resend/SES, remover código da resposta API e enviar link seguro |
| **AUD-10** | Autenticação | Proteção contra força bruta (Rate Limiting) em auth e agendamento público | Não implementado | Apenas `/api/diagnostics/client-error` possui rate limit em memória | `server.ts` | Alto | **P1** | Aplicar rate limiter (preferencialmente Redis em escala) em login, reset e booking |
| **AUD-11** | Autenticação | Autenticação multifator (MFA) para proprietários e superadmin | Não implementado | Sem TOTP/2FA em `users` ou console `/admin` | `server.ts`, `SuperadminPage.tsx` | Médio | P2 | Implementar MFA (TOTP) obrigatório para `/admin` e opcional para lojistas |
| **AUD-12** | RBAC / Equipe | Acesso real por login individual de colaboradores (`team_members`) | Parcialmente implementado | Matriz de 18 permissões testada, porém `team_members.userId` fica `null` e falta fluxo de convite/login | `financeRoutes.ts`, `server.ts`, `FinanceSettingsTab.tsx` | Crítico | **P0** | Criar fluxo de convite/vínculo por e-mail e resolução de tenant via `team_members` |
| **AUD-13** | Pagamentos | Assinatura recorrente automática via Mercado Pago | Parcialmente implementado | Usa apenas `checkout/preferences` (avulso); coluna `mpPreapprovalId` não é usada | `server.ts`, `src/db/schema.ts`, `AssinaturaView.tsx` | Crítico | **P0** | Integrar API `/preapproval` (ou cobrança automática) + ciclo de renovação e cancelamento |
| **AUD-14** | Pagamentos | Validação obrigatória de assinatura de webhook Mercado Pago | Implementado sem validação suficiente | `if (webhookSecret)` permite bypass se `MERCADOPAGO_WEBHOOK_SECRET` não estiver definido | `server.ts` | Crítico | **P0** | Recusar webhooks sem assinatura válida quando `NODE_ENV=production` |
| **AUD-15** | Pagamentos | Ciclo automático de inadimplência, avisos e atualização de status vencido | Parcialmente implementado | Bloqueio em leitura funciona (`isSubscriptionBlocked`), mas status no DB e dunning não rodam por cron | `src/utils/finance.ts`, `server.ts` | Alto | **P1** | Criar worker/cron diário para atualizar status expirado e disparar lembretes |
| **AUD-16** | Superadmin | Segurança do acesso inicial (`/api/superadmin/claim`) | Implementado sem validação suficiente | Se `SUPERADMIN_PASSCODE` faltar no ambiente, primeiro visitante assume senha mestra | `server.ts`, `SuperadminPage.tsx` | Crítico | **P0** | Definir `SUPERADMIN_PASSCODE` via Secret Manager e desabilitar `/claim` público em prod |
| **AUD-17** | Superadmin | Métricas SaaS precisas (MRR considerando expiração de `active`, churn, tickets) | Parcialmente implementado | `calculateSaaSMetrics` soma `active` expirado no MRR; tickets sem resposta/status | `src/utils/finance.ts`, `SuperadminPage.tsx`, `server.ts` | Médio | P1 | Filtrar vencidos do MRR ativo, calcular churn real e permitir gerenciar tickets |
| **AUD-18** | Inteligência Artificial | Motor de insights sem custo/vazamento de LLM | Implementado e comprovado | 100% determinístico em TypeScript (`verifiableIntelligence.ts`); `@google/genai` não chamado | `src/utils/verifiableIntelligence.ts`, `studio32Routes.ts` | Baixo | P3 | Manter determinístico; caso habilite LLM futuro, criar proxy servidor e consentimento |
| **AUD-19** | Escalabilidade | Paginação em workspace, financeiro e integridade | Não implementado | `loadWorkspace`, `finance/overview` e `finance/integrity` carregam 100% do histórico | `server.ts`, `financeRoutes.ts`, `studio32Routes.ts` | Alto | **P1** | Paginar listagens e aplicar janela de datas nas queries SQL de dashboard/DRE |
| **AUD-20** | Escalabilidade | Testes de carga / estresse para 100–10.000 barbearias | Não implementado | Nenhum script k6/Artillery/benchmark no repositório | — | Alto | **P1** | Executar bateria de carga simulando picos simultâneos antes de campanhas de tráfego |
| **AUD-21** | Privacidade / LGPD | Consentimentos granulares, fotos privadas e exclusão de cliente | Implementado e comprovado | Timestamps/origem de consentimento + `DELETE /api/clients/:id` mantendo snapshots | `server.ts`, `ClientProfileView.tsx`, `src/db/schema.ts` | Baixo | P2 | Manter e auditar periodicamente |
| **AUD-22** | Privacidade / LGPD | Termos de Uso, DPO, prazo de retenção, aceite público e portabilidade DSAR | Parcialmente implementado | Política de privacidade com 4 parágrafos; sem Termos de Uso, DPO ou exportação de dados do titular | `LandingPage.tsx`, `PublicBookingPage.tsx` | Alto | **P1** | Publicar Termos + Política completa com DPO, aceite no agendamento e exportação JSON |
| **AUD-23** | Segurança Web | Cabeçalhos CSP, HSTS e `frame-ancestors` | Não implementado | Apenas `X-Content-Type-Options` e `Referrer-Policy` configurados | `server.ts` | Médio | P2 | Adicionar `helmet` ou middleware com HSTS, CSP e `frame-ancestors 'self'` |
| **AUD-24** | Observabilidade | Captura de erros do cliente + visualização e alertas de servidor | Parcialmente implementado | Erros gravados em `client_error_logs`, mas sem tela/rota de consulta nem Sentry/APM | `ErrorBoundary.tsx`, `server.ts`, `src/db/schema.ts` | Alto | **P1** | Expor consulta de `client_error_logs` no `/admin` e integrar Sentry + alertas `5xx` |
| **AUD-25** | Confiabilidade | Atomicidade financeira, estoque, agenda e suíte de testes unitários/funcionais | Implementado e comprovado | `pg_advisory_xact_lock`, `FOR UPDATE`, `idempotencyKey`, 41 testes unitários e 58 casos funcionais | `server.ts`, `financeRoutes.ts`, `src/utils/*.test.ts` | Baixo | P2 | Integrar execução automática de testes e lint em pipeline CI/CD |

---

### Subseções de Consolidação Executiva (`A` a `J`)

#### A. Arquitetura atual
Monólito modular em TypeScript (React 19 + Vite SPA servida por Express 4 na porta `3000`) conectado ao PostgreSQL (Cloud SQL) via Drizzle ORM (`pg.Pool` max 10), usando Firebase Auth apenas para Google Sign-In/validação de JWT e API REST do Mercado Pago para checkout de assinatura avulsa. Não utiliza Firestore nem chamadas a LLMs em runtime.

#### B. Pontos fortes comprovados
1. **Confiabilidade transacional acima da média:** Agendamento protegido contra concorrência por `pg_advisory_xact_lock`; PDV, comandas, caixa e estoque protegidos por transações PostgreSQL, bloqueios pessimistas (`FOR UPDATE`), índice único parcial de caixa aberto e `idempotencyKey`.
2. **Núcleo ERP e auditoria maduros:** Separação clara de regimes caixa vs competência no DRE, controle de troco/desconto/estorno auditado, trilha imutável em `audit_logs`, Sandbox isolado por flag `isSandbox` e 40 verificações matemáticas na Central de Integridade.
3. **Inteligência sem custo variável nem alucinações:** Análises 100% determinísticas e auditáveis em TypeScript puro.
4. **Base de testes sólida para regras de negócio:** 41 testes unitários executáveis localmente e 58 cenários de homologação cobrindo defeitos financeiros reais.

#### C. Riscos críticos que impedem Go-Live imediato (`P0`)
1. Ausência de `SESSION_SIGNING_SECRET` obrigatório no ambiente (queda de sessões em restart/escala).
2. Ausência de servidor SMTP real (recuperação de senha não envia e-mail e verificação de e-mail devolve código no JSON).
3. Login real de membros da equipe (`team_members`) não operacional — apenas o proprietário acessa a barbearia.
4. Cobrança Mercado Pago sem assinatura recorrente automática (`preapproval`) e bypass possível de webhook se `MERCADOPAGO_WEBHOOK_SECRET` não estiver configurado.
5. Endpoint `/api/superadmin/claim` suscetível a captura inicial caso `SUPERADMIN_PASSCODE` não seja configurado previamente.
6. Ausência de migrações SQL versionadas (`./drizzle`) e ausência de endpoint `/api/health`.
7. Backups/PITR do Cloud SQL ainda não auditados/comprovados externamente.

#### D. Riscos médios que precisam de correção no curto prazo (`P1`)
1. Carregamento integral sem paginação em `loadWorkspace`, `finance/overview`, `finance/integrity` e `superadmin/overview`.
2. Armazenamento de fotos de clientes em Base64 dentro da coluna `image_data` do PostgreSQL.
3. Ausência de rate limiting em login, reset de senha, superadmin e booking público.
4. Ausência de revogação de tokens (`tokenVersion`), visualizador de `client_error_logs`, APM/alertas `5xx` e job agendado de vencimento/inadimplência de assinaturas.
5. Lacunas documentais e operacionais de LGPD (Termos de Uso, contato do DPO, retenção, aceite público e exportação DSAR) e correção do cálculo de MRR para assinaturas `active` com data expirada.

#### E. Melhorias recomendadas para escalabilidade (`P2`)
1. Migração de fotos para GCS/S3 + CDN.
2. PgBouncer / Cloud SQL Auth Proxy para multiplexação de conexões acima de 100–500 barbearias.
3. Rate limiting distribuído e cache de disponibilidade pública via Redis.
4. Cabeçalhos CSP, HSTS e `frame-ancestors 'self'`, além de MFA (TOTP) no console Superadmin e fila assíncrona para webhooks/e-mails.

#### F. Requisitos de ambiente e configuração para produção
Variáveis obrigatórias para subida segura (nomes apenas, sem valores):
- **Banco de Dados:** `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` (com SSL habilitado em produção).
- **Aplicação & Segurança:** `NODE_ENV=production`, `PORT=3000`, `APP_URL` (domínio HTTPS público oficial), `SESSION_SIGNING_SECRET` (mínimo 32 bytes aleatórios persistentes), `SUPERADMIN_PASSCODE`.
- **Pagamentos:** `MERCADOPAGO_ACCESS_TOKEN` (credencial de produção), `MERCADOPAGO_WEBHOOK_SECRET`.
- **E-mail Transacional (a adicionar):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (ou chave de provedor HTTP como `RESEND_API_KEY`).
- **Firebase Auth:** Configuração pública do projeto em `firebase-applet-config.json` + domínios de produção autorizados no Firebase Authentication.

#### G. Mudanças necessárias para rodar fora do AI Studio
1. Remover dependência implícita de runtime do AI Studio garantindo `APP_URL`, `SESSION_SIGNING_SECRET` e `SUPERADMIN_PASSCODE` no Secret Manager do provedor escolhido (ex.: Cloud Run).
2. Versionar as migrações Drizzle (`./drizzle/*.sql`), habilitar SSL na conexão PostgreSQL conforme exigido pelo provedor gerenciado e rodar `drizzle-kit migrate` como etapa pré-deploy.
3. Desabilitar ou condicionar qualquer comportamento legado de preview em iframe e configurar políticas CORS/CSP para o domínio oficial.

#### H. Parecer sobre o uso de Inteligência Artificial
O iBarbear Studio 3.2.1 **não utiliza IA generativa (LLMs) nem consome a API Gemini em produção**, apesar de listar `@google/genai` no `package.json`. Todos os alertas e insights são calculados localmente de forma determinística a partir dos dados reais do PostgreSQL. Recomenda-se remover a dependência não utilizada caso não haja plano imediato de uso ou mantê-la apenas atrás de proxy servidor futuro com consentimento explícito e orçamento controlado.

#### I. Veredito final: **Pronto ou Não Pronto para Go-Live**
- **Para lançamento comercial aberto (autoatendimento + cobrança recorrente + múltiplas equipes):** **NÃO PRONTO (NO-GO)**.
- **Para piloto controlado (com poucas barbearias parceiras operando apenas com conta de proprietário):** **PRONTO COM CONDIÇÕES (GO CONDICIONAL)** — desde que configurados imediatamente `SESSION_SIGNING_SECRET`, `SUPERADMIN_PASSCODE`, credenciais oficiais do Mercado Pago (`ACCESS_TOKEN` + `WEBHOOK_SECRET`), backups no Cloud SQL, endpoint `/api/health` e suporte manual para eventual redefinição de senha até o SMTP entrar no ar.

#### J. Plano de implementação organizado por prioridade

| Fase | Prioridade | Entregas Objetivas | Critério de Pronto |
|---|---|---|---|
| **Fase 1 — Bloqueadores Críticos (Pré-Go-Live)** | **P0** | 1. Exigir `SESSION_SIGNING_SECRET` em produção e atualizar `.env.example`.<br>2. Implementar `GET /api/health` com `SELECT 1`.<br>3. Gerar migrações SQL versionadas (`./drizzle`) e habilitar SSL configurável.<br>4. Integrar SMTP real para verificação de e-mail e `forgot-password` (removendo código do JSON).<br>5. Exigir `MERCADOPAGO_WEBHOOK_SECRET` em produção e implementar assinatura recorrente (`/preapproval`) ou política explícita de renovação.<br>6. Garantir `SUPERADMIN_PASSCODE` no ambiente e travar `/claim` público em produção.<br>7. Implementar convite e autenticação real para `team_members` vinculados à loja.<br>8. Validar backups/PITR no Cloud SQL. | Checklist `P0` 100% verificado em staging antes de abrir produção. |
| **Fase 2 — Segurança, LGPD e Escala Inicial (Primeiras semanas)** | **P1** | 1. Paginar `loadWorkspace`, `finance/overview`, `finance/integrity` e `superadmin/overview` por janela de datas/cursor.<br>2. Migrar `client_cut_photos` para GCS/S3.<br>3. Adicionar rate limiting em auth/booking e `tokenVersion` para revogação de sessões.<br>4. Criar cron diário de transição de status vencido/inadimplência + correção do MRR.<br>5. Expor `client_error_logs` no Superadmin + integrar Sentry e alertas `5xx`.<br>6. Publicar Termos de Uso, DPO, prazo de retenção, aceite no agendamento público e exportação DSAR.<br>7. Executar teste de carga para 100–500 barbearias. | App testado sob carga simulada sem degradação nem vazamento de erro silencioso. |
| **Fase 3 — Maturidade SaaS e Alta Escala (Crescimento)** | **P2 / P3** | 1. Adicionar MFA (TOTP) no Superadmin e lojistas.<br>2. Adicionar CSP, HSTS e `frame-ancestors 'self'`.<br>3. Implantar PgBouncer, réplica de leitura e Redis para escala > 1.000 barbearias.<br>4. Gestão completa de tickets de suporte e feature flags no Superadmin.<br>5. Pipeline CI/CD automatizado (`lint`, testes unitários, migração e deploy com rollback). | Operação pronta para escala de milhares de estabelecimentos com SLA previsível. |
