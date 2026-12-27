# iBarbear Studio — `4.0.0-beta.9`

Plataforma SaaS multi-tenant para gestão de barbearias construída com **React + Vite + Tailwind CSS**, **Node.js 24.x + Express**, **TypeScript 6.0.3** e **Firebase Cloud Firestore** como banco de dados exclusivo (zero PostgreSQL em runtime).

> **Estado desta versão:** pronta para **homologação controlada** (`APP_ENV=homologation`, `ALLOW_PRODUCTION_FIRESTORE=false`). Não está liberada para produção comercial até concluir os portões do arquivo [`IBARBEAR_RELEASE_CHECKLIST.md`](./IBARBEAR_RELEASE_CHECKLIST.md).

## Arquitetura Oficial

| Camada | Configuração oficial |
| :--- | :--- |
| Aplicação | `ibarbear-studio` (`4.0.0-beta.9`) |
| Runtime Node.js | `>=24.12.0 <25` (Hostinger Node.js `24.x`) |
| Persistência exclusiva | Firebase Cloud Firestore (`DATABASE_PROVIDER=firestore`) |
| Projeto real (alvo oficial) | `ibarbear` / `(default)` / região esperada `southamerica-east1` / edição `standard` / plano `spark` |
| Projeto de emulador local/CI | `demo-ibarbear` / `(default)` (configurado em `.firebaserc`) |
| Build | `npm run build` (`vite build` + `esbuild` → `dist/` + `server.js`) |
| Start em produção/homologação | `npm start` (`node server.js`, escuta em `0.0.0.0:$PORT`) |
| Rotas HTTP preservadas | 124 rotas Express em 5 módulos + fallback JSON `404` para `/api/*` |

## Principais Módulos Preservados

- Landing page pública responsiva e identidade visual original
- Agendamentos online com prevenção atômica de conflito de horário (`slotReservations`)
- Clientes, profissionais, serviços e CRM
- PDV, comandas, split payment e estornos transacionais
- Controle de estoque com movimentações e rollback atômico
- Caixa (abertura, suprimento, sangria e fechamento com divergência justificada)
- Financeiro, metas, vales-presente e comissões
- Inteligência verificável (100% determinística — ver nota sobre `@google/genai` no checklist)
- Assinaturas e checkout Mercado Pago com webhook HMAC idempotente
- Super Admin, RBAC granular, MFA TOTP, auditoria e PWA

## Comandos Principais

```bash
# Instalação reprodutível (sem --force e sem --legacy-peer-deps)
npm ci

# Verificação de tipos (TypeScript 6.0.3) e regras Firestore
npm run lint
npm run rules:lint

# Build de produção (frontend + server.js sem source maps em dist/)
npm run build

# Testes locais (unitários, regressão transacional, trava de produção, HTTP e E2E vazio)
npm run test:unit
npm run test:admin-query
npm run test:production-gate
npm run test:phase2
npm run test:empty-firestore
npm run test:ct141-200

# Inicialização do servidor compilado
npm start
```

## Variáveis de Ambiente

- Desenvolvimento local: consulte [`.env.example`](./.env.example).
- Hostinger (homologação Firestore-only): consulte [`.env.hostinger.firestore.example`](./.env.hostinger.firestore.example).
- Nunca commite `.env`, `.env.*` reais, `service-account*.json`, `*-firebase-adminsdk-*.json` ou chaves privadas.

## Documentação da Release `4.0.0-beta.9`

- [`RESULTADOS.md`](./RESULTADOS.md) — evidências reais e honestas de build, lint, testes, auditoria e saúde do servidor
- [`IBARBEAR_HOSTINGER_BETA9.md`](./IBARBEAR_HOSTINGER_BETA9.md) — guia de implantação Hostinger Node.js `24.x`
- [`IBARBEAR_FIREBASE_BETA9.md`](./IBARBEAR_FIREBASE_BETA9.md) — arquitetura Firestore, transações corrigidas e tabela dos 25 índices compostos
- [`IBARBEAR_SECURITY_BETA9.md`](./IBARBEAR_SECURITY_BETA9.md) — travas de produção, chaves independentes, regras default-deny e auditoria `npm audit`
- [`IBARBEAR_RELEASE_CHECKLIST.md`](./IBARBEAR_RELEASE_CHECKLIST.md) — auditoria de riscos pré-lançamento e portões para Go-Live
