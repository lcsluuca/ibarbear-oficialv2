# Legacy PostgreSQL Archive — iBarbear Studio

Este diretório preserva os módulos, schemas Drizzle e scripts de migração/recuperação do **PostgreSQL legado** (usado até a versão `4.0.0-beta.7`), **isolados do runtime principal** da versão `4.0.0-beta.8` (100% Firebase Firestore).

## Garantias de Preservação
- **Nenhum banco PostgreSQL foi excluído.**
- **Nenhum `DROP`, `TRUNCATE` ou `DELETE` foi executado.**
- **Nenhum registro histórico foi modificado.**
- Os arquivos abaixo **não são importados** por `server.ts`, `src/` ou `server.js` e não fazem parte do build da Hostinger.

## Conteúdo Arquivado
- `db/index.ts` — conexão lazy Drizzle/pg.
- `db/schema.ts` — schema relacional PostgreSQL (33 tabelas).
- `db/drizzle.config.ts` — configuração do Drizzle Kit.
- `providers/postgres/index.ts` — implementação legada dos repositórios PostgreSQL.
- `migrations/postgresToFirestore.ts` — script legado de migração PG → Firestore.
- `migrations/reconciler.ts` — reconciliador legado PG ↔ Firestore (`CT-199` legado opcional).
- `scripts/migrate.ts` — executor legado de migrations SQL.
- `scripts/migration-cli.ts` — CLI legado de análise/migração.
- `scripts/verify-322.ts` — suíte legada da versão 3.2.2 acoplada a Drizzle/PG.

## Como executar ferramentas legadas (opcional / recuperação)
As dependências SQL (`pg`, `@types/pg`, `drizzle-orm`, `drizzle-kit`) foram removidas do `package.json` principal para manter o runtime leve e livre de SQL na Hostinger. Caso precise rodar uma ferramenta legada de leitura/recuperação no futuro, instale-as em um ambiente temporário isolado fora da aplicação de produção (`npm install --no-save pg @types/pg drizzle-orm drizzle-kit`) ou em uma cópia separada do repositório com as variáveis `SQL_*` do banco legado.
