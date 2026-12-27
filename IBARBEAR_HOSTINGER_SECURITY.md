# Auditoria de Segurança Hostinger — iBarbear Studio `4.0.0-beta.6`

## 1. Auditoria de Chaves de IA (Gemini / Google)
- **`VITE_GEMINI_API_KEY`:** **0 ocorrências** no código-fonte. **Remover do painel da Hostinger** (qualquer variável `VITE_*` pode ser embutida no bundle público do navegador).
- **`GOOGLE_API_KEY`:** **0 ocorrências** no código-fonte. **Remover do painel da Hostinger**.
- **`GEMINI_API_KEY`:** declarada apenas no validador server-side (`src/config/env.ts`). **0 chamadas ou imports** de `@google/genai` em `server.ts` ou `src/`. Se mantida no futuro, deve existir exclusivamente no servidor.
- **`vite.config.ts`:** zero blocos `define`, zero exposição de `process.env` ou `import.meta.env`, e `build.sourcemap: false` explícito.

## 2. Cookies, CORS e Proxy Reverso
- `app.set('trust proxy', 1)` habilitado para HTTPS atrás do proxy da Hostinger.
- Cabeçalhos de segurança padrão: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`.
- **CORS restrito por allowlist** (`ALLOWED_ORIGINS`): nunca emite `Access-Control-Allow-Origin: *`.
- **Cookies de sessão (`HttpOnly`):** configuráveis via `COOKIE_SAMESITE=lax` na Hostinger (`Secure; SameSite=Lax` sob HTTPS), mantendo compatibilidade `SameSite=None; Partitioned` apenas no modo `auto` para preview em iframe.
- **Endpoints `/api` inexistentes:** retornam sempre HTTP `404` em JSON, nunca HTML da SPA.

## 3. Banco de Dados, Segredos e Firebase
- `.gitignore` bloqueia `.env*` (permitindo apenas `.env.example` e `.env.hostinger.example`), `dist/` e `server.js`.
- Firebase Admin SDK nunca contém chaves hardcoded nem enfraquece `firestore.rules`.
- Não utilizar `ais-sandbox`, `Owner` ou `Editor` no projeto `ibarbear`.
- `DATABASE_PROVIDER=firestore` continua bloqueado em `NODE_ENV=production` / `APP_ENV=production`.
