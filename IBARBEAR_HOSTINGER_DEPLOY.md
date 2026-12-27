# Guia de Implantação na Hostinger — iBarbear Studio `4.0.0-beta.6`

## 1. Configurações no Painel Hostinger (Node.js)
- **Framework:** `Express`
- **Branch:** `main`
- **Node.js:** `22.x` (declarado em `package.json -> engines.node`)
- **Root directory:** `./`
- **Package manager:** `npm`
- **Install command:** `npm ci`
- **Build command:** `npm run build`
- **Start command:** `npm start` (executa `node server.js`)
- **Entry file:** `server.js` (gerado na raiz pelo `esbuild`)
- **Static assets:** `dist/` (gerado pelo `vite build`)

## 2. O que `npm run build` executa
1. `npm run build:client` → `vite build` → gera frontend SPA otimizado em `dist/` **sem source maps**.
2. `npm run build:server` → `esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=server.js` → gera `server.js` ESM compatível com Node.js 22.

Não há dependência de `tsx` nem do servidor de desenvolvimento `vite` em produção (`server.ts` importa `vite` dinamicamente apenas fora de modo estático/produção).

## 3. Ambientes Recomendados
- **Homologação futura:** `https://hml.ibarbear.com` (`APP_ENV=homologation`, `APP_URL=https://hml.ibarbear.com`, `ALLOWED_ORIGINS=https://hml.ibarbear.com`, `COOKIE_SAMESITE=lax`).
- **Produção futura:** `https://ibarbear.com` (`APP_ENV=production`, `APP_URL=https://ibarbear.com`, `ALLOWED_ORIGINS=https://ibarbear.com`, `COOKIE_SAMESITE=lax`, `STRICT_ENV_VALIDATION=true`).

## 4. Banco de Dados & Firebase
- **Provedor ativo mantido:** `DATABASE_PROVIDER=postgres`. Execute `npm run db:migrate` antes da primeira subida usando `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD`.
- **Firebase independente (`ibarbear` / `(default)`):**
  - Variáveis `FIREBASE_PROJECT_ID` e `FIRESTORE_DATABASE_ID` **não** são suficientes sozinhas para autenticar o Firebase Admin SDK fora do Google Cloud.
  - Em ambiente externo como a Hostinger, não há metadata server do Google Cloud. A autenticação requer credenciais explícitas de uma conta de serviço dedicada (`roles/datastore.user`) configuradas exclusivamente no painel secreto da Hostinger (via arquivo fora do repositório em `GOOGLE_APPLICATION_CREDENTIALS` ou `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`), ou execução em Cloud Run via Workload Identity.
  - **Nunca** conceda permissões à conta compartilhada `ais-sandbox`, `Owner` ou `Editor`, e **nunca** envie arquivos JSON para o GitHub.

## 5. Verificação Pós-Deploy (Read-Only)
- `GET /api/health/live` → HTTP `200`, `version: "4.0.0-beta.6"`
- `GET /api/health/ready` → HTTP `200` (ou `503` se DB/schema pendente)
- `GET /api/rota-inexistente` → HTTP `404` JSON (`{"error":"Endpoint de API não encontrado."}`), **nunca HTML**
- `GET /`, `/auth`, `/app`, `/admin` → HTTP `200` servindo `dist/index.html`

> **Nota honesta:** este build foi testado localmente em Node.js 22 (`npm run build && node server.js`). A validação final na infraestrutura real da Hostinger depende da configuração das variáveis de ambiente e do banco PostgreSQL no painel da hospedagem.
