-- Rollback controlado exclusivo da migração 0001_security_322.sql
-- ATENÇÃO: usar apenas em caso de reversão explícita da versão 3.2.2 em ambiente autorizado.
-- Não remove nenhuma tabela ou dado comercial da versão 3.2.1.

DROP TABLE IF EXISTS system_logs;
DROP TABLE IF EXISTS rate_limit_buckets;
DROP TABLE IF EXISTS auth_tokens;
DROP TABLE IF EXISTS user_sessions;
DROP TABLE IF EXISTS admin_accounts;

ALTER TABLE client_error_logs
  DROP COLUMN IF EXISTS correlation_id,
  DROP COLUMN IF EXISTS severity;

ALTER TABLE users
  DROP COLUMN IF EXISTS password_changed_at,
  DROP COLUMN IF EXISTS locked_until,
  DROP COLUMN IF EXISTS failed_login_attempts,
  DROP COLUMN IF EXISTS token_version;
