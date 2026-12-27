# IBARBEAR_SECURITY_BETA9 — Hardening de Segurança & Controle de Acesso

## 1. Travas de Produção Invioláveis (`src/config/env.ts`)

A função `assertStartupEnvironment()` foi endurecida para que **`STRICT_ENV_VALIDATION=false` nunca contorne o bloqueio de produção**. Quando `APP_ENV=production` (ou `NODE_ENV=production` fora de `homologation`/`test`), a inicialização é abortada com `exit code 1` se qualquer condição falhar:

- `ALLOW_PRODUCTION_FIRESTORE !== 'true'`
- `FIRESTORE_EMULATOR_HOST` ou `FIREBASE_AUTH_EMULATOR_HOST` definidos
- `ALLOW_IN_MEMORY_FIRESTORE_TEST=true`
- `FIREBASE_PROJECT_ID !== 'ibarbear'`
- `FIRESTORE_DATABASE_ID !== '(default)'`
- Credenciais de Service Account / ADC ausentes
- `SESSION_SIGNING_SECRET` ausente ou `< 32` caracteres
- `ADMIN_MFA_ENCRYPTION_KEY` ausente ou `< 32` caracteres
- `ADMIN_MFA_ENCRYPTION_KEY === SESSION_SIGNING_SECRET`
- `readiness.productionReady === false`

Em modo `homologation`, o servidor inicia sem derrubar o `/api/health/live`, mas reporta `/api/health/ready` = `503` se não houver conexão real ao Firestore — **zero fallback silencioso para memória**.

## 2. Chaves Criptográficas Independentes

| Variável | Propósito | Requisito mínimo |
| :--- | :--- | :--- |
| `SESSION_SIGNING_SECRET` | Assinatura de tokens/cookies de sessão | >= 32 caracteres aleatórios |
| `ADMIN_MFA_ENCRYPTION_KEY` | Cifragem AES-256-GCM de segredos MFA TOTP | >= 32 caracteres aleatórios e **diferente** de `SESSION_SIGNING_SECRET` |

## 3. Banco de Dados, Regras e Privilégio Mínimo

- **`firestore.rules`:** política *default-deny* para todas as coleções canônicas; acesso de cliente direto bloqueado; escritas sensíveis passam exclusivamente pelo backend com Firebase Admin SDK. Validação sintática via `npm run rules:lint` aprovada sem erros.
- **IAM recomendado (Service Account da Hostinger):** atribuir apenas `roles/datastore.user` no projeto `ibarbear` (evitar `roles/owner` ou `roles/editor`).
- **`/api/superadmin/claim`:** mantido permanentemente bloqueado (`403`) contra escalação pública de privilégio.
- **Allowlist em `connection.ts` e `firebase-admin.ts`:**
  - Emulador: aceita **apenas** `demo-ibarbear / (default)`.
  - Runtime real: aceita **apenas** `ibarbear / (default)`.
- **Proteção contra vazamento no Git (`.gitignore`):** ignora `.env`, `.env.*`, `service-account*.json`, `*-firebase-adminsdk-*.json`, `credentials*.json`, `firebase-applet-config.json`, `*.backup.json`, `/storage/`, `/backups/`, `dist/`, `server.js` — preservando `src/database/storage/storageProvider.ts` graças à ancoragem `/storage/`.
- **Smoke test real (`scripts/firebase-smoke-test.ts`):** direcionado a `ibarbear / (default)` e protegido por trava dupla (`--authorize-real-write` + `ALLOW_REAL_FIREBASE_SMOKE_TEST=true`).

## 4. Higiene de Dependências (`npm audit --omit=dev`)

- **Critical:** `0`
- **High:** `0`
- **Moderate:** `4` (`vite-plugin-pwa` → `workbox-build` → `glob` → `minimatch` — todas dependências de **build-time** para geração do Service Worker PWA, não executadas em requisições HTTP de produção).
- **Low / Info:** `0`

## 5. Validação de Credenciais & Exemplos

- Varredura nos arquivos `.env.example` e `.env.hostinger.firestore.example`: nenhuma chave privada (`BEGIN PRIVATE KEY`), token `AIza`, `APP_USR-`, `TEST-`, `SG.` ou `sk_` presente.
- `server.js` validado em modo homologação e produção não autorizada sem nenhuma variável `SQL_*`.
