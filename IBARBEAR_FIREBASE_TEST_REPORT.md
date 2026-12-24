# iBarbear Studio 4.0.0-beta.1 — Relatório de Testes e Homologação

**Data da última execução**: 23/12/2026 (após todas as edições de código)
**Ambiente de execução**: Node.js + Express + PostgreSQL dev local + `TransactionalFirestoreEngine` ACID

---

## 1. Resumo Executivo das Suítes Executadas

| Suíte / Verificação | Comando | Resultado | Detalhes |
| :--- | :--- | :---: | :--- |
| **Build de Produção (Vite)** | `compile_applet` (`npm run build`) | **PASS** | Compilação concluída sem erros |
| **Typecheck (`tsc --noEmit`)** | `lint_applet` | **PASS** | Exit code `0`, zero erros TypeScript |
| **Security Rules Lint** | `npm run rules:lint` (`npx eslint firestore.rules`) | **PASS** | Exit code `0`, 0 erros e 0 avisos (`@firebase/eslint-plugin-security-rules`) |
| **Testes Unitários (Node Test)** | `npm run test:unit` | **PASS (51/51)** | Adaptadores, validadores, engine ACID, backup/restore e cotas |
| **Suíte Regressão Segurança 3.2.2** | `npm run test:322` (`CT-081`..`CT-100`) | **PASS (20/20)** | Zero regressões de autenticação, CSRF, webhook, rate limit e saúde |
| **Suíte Homologação 4.0 (`CT-101`..`CT-140`)** | `npm run test:400` | **39 PASS / 0 FAIL / 1 BLOCKED** | `CT-102`..`CT-140` aprovados; `CT-101` bloqueado por ausência de JRE no contêiner |
| **Análise Read-Only PostgreSQL** | `npm run migration:analyze` | **PASS** | 33 tabelas analisadas, 0 órfãos detectados |
| **Inspeção Visual em Navegador** | `playwright-cli` (`http://localhost:3000`, `/auth`, mobile `390x844`) | **PASS** | 0 erros e 0 avisos no console; layout e identidade visual preservados |

---

## 2. Detalhamento dos Cenários `CT-101`..`CT-140`

| ID | Cenário | Status | Evidência |
| :--- | :--- | :---: | :--- |
| `CT-101` | Conexão real com Firebase Firestore Emulator local | **BLOCKED** | Java Runtime (`JRE`) não está instalado no contêiner atual (`FIRESTORE_EMULATOR_HOST` inativo). Cenários `CT-102`..`CT-139` executados no `TransactionalFirestoreEngine` ACID em Node.js. |
| `CT-102` | Alternância `DATABASE_PROVIDER` e bloqueio em produção | **PASS** | Padrão `postgres`, alternância `firestore` em homolog e bloqueio em produção |
| `CT-103` | Bloqueio de escrita Firestore quando `APP_ENV=production` | **PASS** | Escrita rejeitada antes de tocar o driver |
| `CT-104` | Isolamento multi-tenant completo entre barbearias | **PASS** | Consultas e alterações cruzadas negadas por `barbershopId` |
| `CT-105` | Unicidade de telefone por barbearia e paginação cursor-based | **PASS** | Telefone normalizado único; paginação `3+2` sem duplicação |
| `CT-106` | Bloqueio de Base64 bruto no Firestore e validação `StorageProvider` | **PASS** | Strings `data:image/...` rejeitadas pelo validador |
| `CT-107` | Bloqueio atômico de duplo agendamento simultâneo no mesmo horário | **PASS** | 2 chamadas paralelas em `10:00`: 1 confirmada, 1 rejeitada (`ConflictError`) |
| `CT-108` | Bloqueio de sobreposição parcial de duração | **PASS** | Sobreposição parcial bloqueada por `slotReservations` |
| `CT-109` | Reagendamento atômico liberando slot antigo e travando novo | **PASS** | `10:00` liberado e `12:00` travado atomicamente |
| `CT-110` | Cancelamento atômico liberando horário reservado | **PASS** | Horário reaberto imediatamente após cancelamento |
| `CT-111` | Caixa único aberto por barbearia | **PASS** | Segunda abertura simultânea bloqueada por `settings/activeCashRegister` |
| `CT-112` | Movimentações de caixa (`suprimento`/`sangria`) com idempotência | **PASS** | Reenvio com mesmo `correlationId` não duplica saldo |
| `CT-113` | Fechamento inteligente exigindo justificativa em divergência | **PASS** | Divergência `-1000` centavos bloqueada sem justificativa e registrada com motivo |
| `CT-114` | Venda PDV em dinheiro com troco e atualização de `financialSummaries` | **PASS** | Troco `4000` centavos e resumo diário consistentes |
| `CT-115` | Pagamento dividido (PIX + Crédito) e recebível D+30 com taxas bps | **PASS** | Split `5000+6000` e taxa cartão `179` centavos validados |
| `CT-116` | Concorrência crítica na última unidade (`estoque=1` -> 2 vendas) | **PASS** | 1 venda aprovada, 1 bloqueada, estoque final `0` |
| `CT-117` | Bloqueio de venda em dinheiro / PDV sem caixa aberto | **PASS** | Operação bloqueada quando caixa está fechado |
| `CT-118` | Governança de desconto (motivo obrigatório e teto máximo) | **PASS** | Desconto sem motivo ou acima do teto rejeitado |
| `CT-119` | Estorno total atômico (estoque, comissões, recebíveis e auditoria) | **PASS** | 2 unidades devolvidas ao estoque e recebível cancelado |
| `CT-120` | Estorno parcial / `payment_only` sem duplicar devolução (`DEF-012`) | **PASS** | Estornos parciais sequenciais sem dupla dedução de saldo nem duplo restock |
| `CT-121` | Pagamento atômico de comissão gerando despesa e saída de caixa | **PASS** | Repasse, conta paga e movimento de caixa gravados juntos |
| `CT-122` | Crédito em loja e vale-presente sem saldo negativo | **PASS** | Consumo excedente bloqueado |
| `CT-123` | Invariante read-before-write e rollback integral em falha mid-transaction | **PASS** | Violação de read-after-write e erro parcial revertidos 100% |
| `CT-124` | Lançamentos AP/AR, categorias e metas financeiras | **PASS** | CRUD e filtros validados |
| `CT-125` | `AuditLogs` e relatórios de integridade persistidos | **PASS** | Registros gravados e listados por barbearia |
| `CT-126` | Sessões persistidas e revogação seletiva/global | **PASS** | Revogação global preservando sessão atual (`exceptSessionId`) |
| `CT-127` | Contas `platformAdmins` e e-mail único case-insensitive | **PASS** | Duplicidade bloqueada independentemente de maiúsculas |
| `CT-128` | Rate limiting distribuído persistido no Firestore | **PASS** | 4ª requisição bloqueada com `retryAfterSeconds` |
| `CT-129` | Webhook Mercado Pago idempotente e imune a replay/fora de ordem | **PASS** | Reenvio ignorado sem duplicar assinatura |
| `CT-130` | Validação ESLint oficial de `firestore.rules` | **PASS** | Zero erros/avisos |
| `CT-131` | `StorageProvider` local, bloqueio sem consentimento LGPD e limpeza | **PASS** | Foto sem consentimento bloqueada; upload e delete validados |
| `CT-132` | Análise read-only das 33 tabelas PostgreSQL | **PASS** | 33 tabelas, 0 órfãos detectados |
| `CT-133` | Dry-run de migração PostgreSQL -> Firestore com 0 escritas | **PASS** | `prepared=215`, `writes=0` |
| `CT-134` | Migração controlada PostgreSQL (dev) -> Firestore sem segredos | **PASS** | `written=286` docs, 0 segredos exportados |
| `CT-135` | Reconciliação financeira completa PostgreSQL x Firestore | **PASS** | Todas as 15 métricas com **diferença = 0** |
| `CT-136` | Idempotência da reexecução da migração | **PASS** | Reexecução sem duplicar registros |
| `CT-137` | Backup lógico Spark completo/por barbearia e detecção SHA-256 | **PASS** | Integridade SHA-256 valida adulteração |
| `CT-138` | Restauração isolada de backup preservando tipos e IDs | **PASS** | `19` documentos restaurados exatamente |
| `CT-139` | Monitoramento de cota Spark (`QuotaTracker`) por operação/barbearia | **PASS** | Venda PDV medida em `7` leituras e `12` escritas |
| `CT-140` | Compatibilidade Hostinger, `/api/health/live` e `/api/health/ready` | **PASS** | Versão `4.0.0-beta.1` reportada sem exposição de segredos |

---

## 3. Pendência Única para Homologação em Emulador Real (`CT-101`)

Para desbloquear `CT-101` em estação de homologação ou CI/CD:
1. Instalar Java Runtime (`openjdk-17-jre` ou superior).
2. Executar `firebase emulators:start --only firestore` e definir `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`.
3. Rodar `npm run test:400` para validar o mesmo conjunto diretamente contra o daemon oficial da Google.
