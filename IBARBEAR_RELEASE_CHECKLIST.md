# IBARBEAR_RELEASE_CHECKLIST — Auditoria de Riscos & Go-Live

Checklist obrigatório antes de alterar `APP_ENV=production` e `ALLOW_PRODUCTION_FIRESTORE=true` na Hostinger.

## 1. Auditoria de Riscos Pré-Lançamento

| Área | Status atual (`4.0.0-beta.9`) | Risco | Ação necessária antes do Go-Live |
| :--- | :--- | :--- | :--- |
| **Persistência de fotos / uploads** | `src/database/storage/storageProvider.ts` usa disco local (`STORAGE_LOCAL_DIR`) | **ALTO** em containers efêmeros (arquivos podem ser perdidos em redeploy) | Montar volume persistente na Hostinger ou migrar uploads para Firebase Storage / S3 |
| **Backups e restauração** | Exportação/importação lógica SHA-256 validada localmente (`CT-198`) | **MÉDIO** | Configurar rotina automática de backup diário fora da Hostinger e testar restauração em projeto de homologação |
| **Isolamento multi-tenant** | Validado localmente (`CT-147`..`CT-154`, `assertTenantOwnership`) | **BAIXO** (requer validação em emulador real) | Executar `CT-156` no emulador oficial via GitHub Actions |
| **Mercado Pago — assinaturas** | Checkout via preferência + webhook HMAC idempotente (`CT-196`/`197`) | **ALTO** para cobrança recorrente comercial | Implementar engine de renovação recorrente automática, cancelamento e política automatizada de estorno antes de vender planos recorrentes |
| **Google Auth (login social)** | Integrado no código, depende de `VITE_FIREBASE_*` antes do build | **MÉDIO** | Configurar `VITE_FIREBASE_*` antes de `npm run build`, ativar provedor Google no Firebase Console e cadastrar domínios autorizados |
| **SMTP transacional** | Suporte via variáveis `SMTP_*` (sem servidor configurado no ambiente local) | **MÉDIO** | Configurar provedor SMTP real e validar envio de recuperação de senha / notificações |
| **Integração Gemini (IA)** | **`@google/genai` está no `package.json`, mas NÃO há chamadas LLM no runtime.** A aba "Inteligência" é 100% determinística/estatística | **INFORMATIVO** (não prometer IA generativa até implementar) | Remover `@google/genai` se não for usado, ou implementar proxy server-side real quando desejado |
| **Vulnerabilidades npm** | `0 critical`, `0 high`, **`4 moderate`** (`vite-plugin-pwa` / `workbox-build` / `glob` / `minimatch`, build-time) | **BAIXO** em runtime | Planejar upgrade para `vite-plugin-pwa@1.1.0` em branch dedicada com teste completo do PWA |
| **Performance do bundle frontend** | `dist/assets/index-sCEd5tC9.js` = `2,15 MB` bruto (`541 kB` gzip) | **MÉDIO** (tempo de carga inicial mobile) | Aplicar *code-splitting* por rota (`React.lazy` para Admin, Super Admin, Financeiro e Landing) |
| **Runtime Node.js** | Container local rodou em Node `v22.24.0` (com `EBADENGINE`); `package.json` exige `>=24.12.0 <25` | **MÉDIO** até rodar no alvo real | Executar CI e Hostinger obrigatoriamente em **Node.js `24.x`** |

## 2. Portões Obrigatórios Antes de Liberar Produção

- [ ] CI `.github/workflows/firebase-tests.yml` verde no GitHub Actions (Node `24.24.0`, Java `25`, `firebase-tools@15.39.0`, `CT-156` passando no emulador oficial).
- [ ] Região efetiva do banco `projects/ibarbear/databases/(default)` confirmada no Firebase Console (`southamerica-east1`).
- [ ] Service Account dedicada criada com privilégio mínimo (`roles/datastore.user`), configurada exclusivamente na Hostinger.
- [ ] Regras e 25 índices compostos publicados manualmente no projeto `ibarbear`:
  - `firebase deploy --project ibarbear --only firestore:rules,firestore:indexes`
- [ ] Todas as variáveis de [`.env.hostinger.firestore.example`](./.env.hostinger.firestore.example) preenchidas com segredos fortes e distintos (`SESSION_SIGNING_SECRET` !== `ADMIN_MFA_ENCRYPTION_KEY`).
- [ ] Homologação na Hostinger validada com `APP_ENV=homologation`:
  - `/api/health/live` = `200` (`4.0.0-beta.9`)
  - `/api/health/ready` = `200` (`database: "ok"`)
  - Fluxos reais ponta a ponta (cadastro, agendamento concorrente, PDV, caixa, comissão, estorno, MFA) testados no `ibarbear/(default)`
- [ ] Volume persistente configurado para uploads (`STORAGE_LOCAL_DIR`) ou storage externo habilitado.
- [ ] Plano de backup diário testado com restauração real.
- [ ] Decisão comercial documentada sobre renovação recorrente Mercado Pago e envio SMTP.
- [ ] Somente após todos os itens acima: alterar `APP_ENV=production` e `ALLOW_PRODUCTION_FIRESTORE=true`.
