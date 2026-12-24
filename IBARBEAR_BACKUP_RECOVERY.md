# iBarbear Studio 3.2.2 — Plano de Backup e Recuperação

Este documento define os procedimentos operacionais de cópia de segurança e recuperação para o banco **PostgreSQL / Cloud SQL** do iBarbear Studio.

> **Nota de transparência**: A criação e o agendamento de backups automáticos gerenciados dependem da infraestrutura externa (Google Cloud SQL / provedor PostgreSQL) e não são executados automaticamente pelo código da aplicação.

## 1. Objetivos de Recuperação Recomendados
- **RPO (Recovery Point Objective)**: até **5 minutos** em produção utilizando backups automáticos diários + **Point-in-Time Recovery (PITR)** via logs WAL.
- **RTO (Recovery Time Objective)**: até **30 minutos** para restauração de instância ou clone pontual em produção.

## 2. Configuração Recomendada no Cloud SQL (Produção)
1. **Backups automáticos diários**: Habilitar janela diária fora do horário de pico comercial (ex.: `03:00–04:00 America/Sao_Paulo`), com retenção mínima de **14 a 30 dias**.
2. **Point-in-Time Recovery (PITR)**: Habilitar logs binários/WAL contínuos com retenção mínima de **7 dias** para permitir recuperação até o segundo anterior a uma falha operacional ou incidente.
3. **Proteção contra exclusão acidental**: Ativar *Deletion Protection* na instância de produção do Cloud SQL.
4. **Cópia externa periódica (opcional recomendada)**: Exportar snapshots lógicos criptografados para bucket Cloud Storage com versionamento e acesso restrito.

## 3. Backup Lógico Manual (Antes de Migrações)
Execute antes de qualquer alteração estrutural em homologação ou produção:

```bash
export PGPASSWORD="$SQL_ADMIN_PASSWORD"
pg_dump \
  --host="$SQL_HOST" \
  --port="${SQL_PORT:-5432}" \
  --username="$SQL_ADMIN_USER" \
  --dbname="$SQL_DB_NAME" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="ibarbear_backup_$(date +%Y%m%d_%H%M%S).dump"
```

## 4. Procedimento de Restauração Controlada
Em caso de incidente de dados:
1. **Interrompa mutações**: Coloque o serviço Cloud Run com tráfego pausado ou em manutenção se houver risco de gravação concorrente inconsistente.
2. **Restaure em instância/banco de validação primeiro** (nunca sobrescreva a produção às cegas):
   ```bash
   pg_restore \
     --host="$RESTORE_HOST" \
     --port="${SQL_PORT:-5432}" \
     --username="$SQL_ADMIN_USER" \
     --dbname="$RESTORE_DB_NAME" \
     --clean \
     --if-exists \
     --no-owner \
     ibarbear_backup_YYYYMMDD_HHMMSS.dump
   ```
3. **Valide a integridade**:
   - Execute `npm run db:check` contra o banco restaurado.
   - Verifique contagem de registros em `users`, `barbershops`, `appointments`, `orders`, `clients`, `audit_logs` e execute a **Central de Integridade Financeira (40 verificações)** via painel/API.
4. **Promova ou reconecte a aplicação** e valide `/api/health/ready` (`HTTP 200`).

## 5. Rotina de Simulado de Recuperação (Drill)
- Realizar ao menos **1 teste trimestral** de restauração do backup mais recente em ambiente isolado de homologação, registrando data, tempo total até `/api/health/ready` (`RTO observado`) e integridade das últimas transações gravadas.
