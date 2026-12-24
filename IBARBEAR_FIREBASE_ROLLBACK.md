# iBarbear Studio 4.0.0-beta.1 — Plano de Rollback e Contingência

## 1. Rollback Imediato para PostgreSQL (Tempo Estimado < 1 Minuto)

Como nenhuma tabela PostgreSQL foi removida e os dados originais permanecem intactos, o retorno integral para o banco relacional exige apenas alterar a variável de ambiente:

1. No servidor (Hostinger / `.env` / painel de variáveis):
   ```env
   DATABASE_PROVIDER=postgres
   ```
2. Reiniciar o processo Node.js / PM2:
   ```bash
   pm2 restart ibarbear
   # ou systemctl restart ibarbear
   ```
3. Confirmar via endpoint de prontidão:
   ```bash
   curl -s https://<seu-dominio>/api/health/ready
   ```
   A resposta esperada deve conter `"databaseProvider": "postgres"`, `"database": "ok"` e `"schema": "ok"`.

---

## 2. Backup Lógico e Restauração Spark (`src/database/migrations/backupRestore.ts`)

Para evitar dependência de bucket pago do Google Cloud Storage (exigido pelo `gcloud firestore export` nativo), o iBarbear 4.0 fornece backup lógico portável em JSON com hash de integridade **SHA-256** (`scripts/backup-cli.ts`).

### 2.1 Gerar Backup Completo ou por Barbearia
```bash
# Backup completo do ambiente de homologação
npm run backup:export -- --out=.backups/homolog-full.json

# Backup isolado de uma única barbearia (ex.: shopId = 1)
npm run backup:export -- --shop=1 --out=.backups/shop-1.json
```

### 2.2 Simular Restauração (Dry-Run)
```bash
npm run backup:restore -- --file=.backups/homolog-full.json --dry-run
```

### 2.3 Executar Restauração Isolada (Somente Não-Produção)
```bash
npm run backup:restore -- --file=.backups/homolog-full.json --confirm-nonprod
```
> Se o arquivo JSON sofrer qualquer alteração após a geração, o verificador **SHA-256** aborta a restauração automaticamente (`CT-137`), impedindo corrupção de registros financeiros.

---

## 3. Contingência por Esgotamento de Cota Spark

Caso o projeto de homologação atinja próximo de 80–100% de leituras (50k/dia) ou escritas (20k/dia) no plano Spark:
1. O `QuotaTracker` sinaliza no `/api/superadmin/system-health` o percentual exato por operação e barbearia (`barbershopId`).
2. Alterne imediatamente `DATABASE_PROVIDER=postgres` e reinicie o servidor para restaurar operação sem perda de disponibilidade.
3. Os dados de produção em PostgreSQL permanecem 100% preservados.
