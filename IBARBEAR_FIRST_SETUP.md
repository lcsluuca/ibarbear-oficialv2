# iBarbear Studio 4.0.0-beta.8 — Guia de Primeiro Uso (Firestore Vazio)

Como o banco **`ibarbear` (`(default)`, `southamerica-east1`, Standard, Spark)** inicia **completamente vazio**, siga esta ordem exata para colocar o sistema em operação pela primeira vez com segurança.

---

## Passo 1 — Conferências Manuais no Firebase Console (`ibarbear`)

1. Confirme que você está no projeto **`ibarbear`** (nunca `continual-quill-37cdj`/Korte ou ELECE).
2. **Firestore Database**:
   - Confirme o ID **`(default)`**, modo **Native**, edição **Standard**, região efetiva **`southamerica-east1`** e plano **Spark**.
   - Publique as regras `firestore.rules` (default-deny).
3. **Authentication → Sign-in method**:
   - Habilite **E-mail/senha**.
   - Habilite **Google** (somente se desejar Login Google na tela `/auth`).
4. **Authentication → Settings → Authorized domains**:
   - Adicione `hml.ibarbear.com` (homologação) e `ibarbear.com` (produção).
5. **IAM**:
   - Confirme a conta de serviço dedicada com apenas **`roles/datastore.user`**.
6. **Não ative faturamento (Blaze)** durante esta fase — mantenha o projeto no plano Spark gratuito.

---

## Passo 2 — Provisionar o Primeiro Superadministrador (CLI Exclusiva do Proprietário)

O endpoint público `/api/superadmin/claim` está **permanentemente desabilitado** (`403 PUBLIC_CLAIM_DISABLED`). Nenhuma conta criada pelo site recebe privilégio de Super Admin.

Execute localmente (com as variáveis `FIREBASE_PROJECT_ID=ibarbear`, `FIRESTORE_DATABASE_ID=(default)` e credenciais da SA ou ADC configuradas no ambiente):

```bash
npm run admin:provision -- \
  --confirm-owner \
  --email seu-email@dominio.com \
  --name "Seu Nome" \
  --enable-mfa
```

- A senha pode ser informada via variável temporária `PROVISION_ADMIN_PASSWORD` (recomendado para não ficar no histórico do terminal) ou via flag `--password`.
- Requisitos mínimos de senha: **10+ caracteres**, contendo **maiúscula**, **minúscula** e **número**.
- Não existe senha padrão.
- Se o e-mail já existir como Super Admin, o comando é idempotente e não duplica.
- Para criar um segundo Super Admin no futuro, é obrigatório passar explicitamente `--allow-additional`.
- Guarde os **códigos de recuperação MFA** exibidos uma única vez em cofre de senhas seguro.
- Toda criação registra um evento imutável em `auditLogs`.

---

## Passo 3 — Criar a Primeira Barbearia (Proprietário Comum)

1. Acesse `/auth` na aplicação publicada (`https://hml.ibarbear.com/auth`).
2. Clique em **Criar conta** e cadastre o e-mail do proprietário da barbearia (distinto da conta Super Admin, recomendado por separação de privilégios).
3. Conclua o fluxo de **Onboarding (`/onboarding`)**:
   - Nome da barbearia e **slug** do link público (`/b/seu-slug`).
   - Endereço, telefone/WhatsApp e fuso horário (`America/Sao_Paulo`).
   - Horários semanais de atendimento.

---

## Passo 4 — Configuração Operacional Inicial

Dentro do painel administrativo (`/app`):

1. **Profissionais**: cadastre os barbeiros/profissionais, apelidos de exibição e horários individuais.
2. **Serviços**: cadastre nome, duração em minutos e valor (armazenado internamente em **centavos inteiros**).
3. **Produtos**: cadastre itens de revenda/consumo com preço e **saldo de estoque inteiro inicial**.
4. **Financeiro → Configurações**:
   - Defina regras de taxas de cartão por bandeira/parcelas.
   - Configure modo de fechamento de caixa (cego ou aberto) e limites de desconto.
   - Revise categorias padrão de despesas/receitas (criadas automaticamente na primeira consulta).
5. **Comissões**: cadastre regras percentuais/escalonadas por serviço, produto ou profissional.
6. **Equipe (opcional)**: adicione recepção/gerência/financeiro com papéis RBAC mínimos.
7. **Clientes**: cadastre manualmente ou deixe o agendamento público (`/b/seu-slug`) criar automaticamente com detecção de telefone compartilhado.
8. **Assinatura**: configure `MERCADOPAGO_ACCESS_TOKEN` e `MERCADOPAGO_WEBHOOK_SECRET` na Hostinger quando desejar cobrar planos automaticamente.

---

## Passo 5 — Backup Inicial de Segurança

No painel de gestão/operações ou via utilitário `src/database/migrations/backupRestore.ts`, exporte periodicamente um snapshot JSON assinado com **SHA-256** e armazene fora do servidor.

---

## Checklist Rápido Pós-Implantação

- [ ] `/api/health/live` retorna `200` com `version: "4.0.0-beta.8"`.
- [ ] `/api/health/ready` retorna `200` com `databaseProvider: "firestore"` e `checks.database: "ok"`.
- [ ] `/api/superadmin/claim` retorna `403`.
- [ ] Super Admin consegue entrar com MFA em `/superadmin`.
- [ ] Primeira barbearia cria agendamento, abre caixa, faz venda PDV e fecha caixa sem erros.
- [ ] Segunda barbearia de teste não enxerga nenhum dado da primeira.
- [ ] Painel de cotas Spark em `/superadmin` permanece dentro dos limites gratuitos.
