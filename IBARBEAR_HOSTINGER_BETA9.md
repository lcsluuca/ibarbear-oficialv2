# IBARBEAR_HOSTINGER_BETA9 — Guia de Implantação (Node.js `24.x`)

Este documento descreve a implantação segura do **iBarbear Studio `4.0.0-beta.9`** na hospedagem Node.js da **Hostinger**, utilizando exclusivamente **Firebase Cloud Firestore** (`ibarbear` / `(default)`).

## 1. Requisitos na Hostinger

| Configuração | Valor recomendado |
| :--- | :--- |
| Runtime | **Node.js `24.x`** (`>=24.12.0 <25`) |
| Framework | Express |
| Branch | `main` |
| Root directory | `./` |
| Package manager | `npm` |
| Install command | `npm ci` (não usar `--force` nem `--legacy-peer-deps`) |
| Build command | `npm run build` |
| Start command | `npm start` |
| Entry file | `server.js` (gerado em `./server.js` pelo build) |
| Assets estáticos | `dist/` (servido pelo Express com fallback SPA fora de `/api/*`) |
| Bind / Porta | `0.0.0.0:$PORT` (lido automaticamente de `process.env.PORT`) |

> **Atenção:** se utilizar autenticação Google no frontend, configure as variáveis públicas `VITE_FIREBASE_*` **antes** de executar `npm run build`, pois o Vite incorpora valores `VITE_*` em tempo de build.

## 2. Homologação vs. Produção

| Modo | `NODE_ENV` | `APP_ENV` | `ALLOW_PRODUCTION_FIRESTORE` | Comportamento esperado |
| :--- | :--- | :--- | :--- | :--- |
| **Homologação** (atual) | `production` | `homologation` | `false` | Sobe o servidor, responde `/api/health/live` = `200`, e `/api/health/ready` = `200` somente quando conectado ao Firestore real (ou `503` se sem credenciais) |
| **Produção autorizada** (futuro) | `production` | `production` | `true` | Exige `ibarbear/(default)`, credenciais válidas, `SESSION_SIGNING_SECRET` (>= 32), `ADMIN_MFA_ENCRYPTION_KEY` (>= 32 e distinta), sem emulador e sem memória |
| **Produção não autorizada** | `production` | `production` | `false` | **Bloqueia inicialização (`exit code 1`)**, mesmo com `STRICT_ENV_VALIDATION=false` |

## 3. Variáveis de Ambiente

Copie o modelo [`.env.hostinger.firestore.example`](./.env.hostinger.firestore.example) para o painel de variáveis da Hostinger.

Principais blocos obrigatórios:
1. **Aplicação & Persistência:** `NODE_ENV=production`, `APP_ENV=homologation`, `DATABASE_PROVIDER=firestore`, `ALLOW_PRODUCTION_FIRESTORE=false`.
2. **Firebase Admin (exclusivo backend):** `FIREBASE_PROJECT_ID=ibarbear`, `FIRESTORE_DATABASE_ID=(default)`, `FIREBASE_REGION=southamerica-east1`, `FIREBASE_PLAN_MODE=spark`, `FIREBASE_EDITION=standard` + credenciais via `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` (ou `FIREBASE_SERVICE_ACCOUNT_JSON` / `GOOGLE_APPLICATION_CREDENTIALS`).
3. **Criptografia & Sessão:** `SESSION_SIGNING_SECRET` (>= 32 chars aleatórios) e `ADMIN_MFA_ENCRYPTION_KEY` (>= 32 chars aleatórios e **diferente** da chave de sessão).
4. **Integrações opcionais para homologação:** SMTP transacional (`SMTP_*`), Mercado Pago (`MP_*`), variáveis públicas `VITE_FIREBASE_*` (apenas para Google Sign-In).
5. **Persistência de uploads (`STORAGE_LOCAL_DIR`):** configure um diretório em volume persistente da Hostinger (ou migre para storage externo antes de produção comercial — arquivos salvos em disco efêmero se perdem em redeploys).

**Não** configure nenhuma variável `SQL_*`, `PG*`, `DATABASE_URL`, `VITE_GEMINI_API_KEY`, `GOOGLE_API_KEY`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST` ou `ALLOW_IN_MEMORY_FIRESTORE_TEST=true`.

## 4. Verificação Pós-Deploy

1. `GET /api/health/live` → deve retornar HTTP `200` com `"version":"4.0.0-beta.9"`.
2. `GET /api/health/ready` → deve retornar HTTP `200` (`"status":"ready"`) quando credenciais e conectividade Firestore estiverem ativas; caso contrário, `503` (`"database":"unavailable"`).
3. `GET /api/rota-inexistente` → deve retornar HTTP `404` com JSON (`application/json`).
4. Confirmar que não há `.map` servido publicamente em `/assets/*.map`.
5. Confirmar que o servidor iniciou **sem** nenhuma mensagem de fallback para memória ou PostgreSQL.
