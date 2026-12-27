# Checklist de Implantação Hostinger — iBarbear Studio `4.0.0-beta.6`

## A. Antes de Publicar em Homologação (`https://hml.ibarbear.com`)
- [ ] Confirmar Node.js **22.x**, Framework **Express**, Branch **main**, Build **`npm run build`**, Start **`npm start`**, Entry file **`server.js`**.
- [ ] Remover **`VITE_GEMINI_API_KEY`** e **`GOOGLE_API_KEY`** do painel da Hostinger.
- [ ] Definir `NODE_ENV=production`, `APP_ENV=homologation`, `APP_URL=https://hml.ibarbear.com`, `ALLOWED_ORIGINS=https://hml.ibarbear.com`, `COOKIE_SAMESITE=lax`.
- [ ] Configurar PostgreSQL de homologação (`SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_SSL=true`).
- [ ] Gerar `SESSION_SIGNING_SECRET` e `ADMIN_MFA_ENCRYPTION_KEY` (>= 32 chars aleatórios).
- [ ] Executar `npm run db:migrate` em janela controlada (se schema novo).
- [ ] Validar `/api/health/live`, `/api/health/ready`, `/`, `/auth`, `/app`, `/admin` e `/api/inexistente` (404 JSON).
- [ ] Confirmar HTTPS, login, logout, atualização F5 nas rotas React e ausência de erros 500/CORS no console.

## B. Antes de Publicar em Produção (`https://ibarbear.com`)
- [ ] Homologação integral aprovada sem regressões financeiras.
- [ ] Definir `APP_ENV=production`, `APP_URL=https://ibarbear.com`, `ALLOWED_ORIGINS=https://ibarbear.com`, `STRICT_ENV_VALIDATION=true`, `SUPERADMIN_ALLOW_PUBLIC_CLAIM=false`.
- [ ] Configurar SMTP real (`SMTP_HOST`, `SMTP_FROM_EMAIL`, credenciais) e testar recuperação de senha.
- [ ] Configurar Mercado Pago (`MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`, `MERCADOPAGO_COLLECTOR_ID`) e validar webhook HMAC apontando para `https://ibarbear.com`.
- [ ] Manter `DATABASE_PROVIDER=postgres` até homologação completa da migração Firebase no emulador oficial e projeto `ibarbear`.
- [ ] Confirmar backup diário do PostgreSQL e do diretório `STORAGE_LOCAL_DIR`.
- [ ] Revisar `firestore.rules` e `firestore.indexes.json` manualmente antes de qualquer publicação no projeto `ibarbear`.
