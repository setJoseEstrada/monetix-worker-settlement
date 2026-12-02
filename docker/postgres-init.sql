-- SOLO DESARROLLO LOCAL. En AWS los roles los crea infraestructura (db/worker-settlement/create-roles.sql en monetix-platform-deploy)
-- y las contraseñas viven en Secrets Manager.
CREATE ROLE settlement_migrator LOGIN PASSWORD 'migrator_local_only';      -- dueño del esquema (DDL)
CREATE ROLE ms_settlement_app LOGIN PASSWORD 'app_local_only' CONNECTION LIMIT 50; -- el worker
CREATE ROLE settlement_readonly LOGIN PASSWORD 'readonly_local_only';      -- conciliación, reportes

CREATE DATABASE monetix_settlement_test OWNER settlement;

\connect monetix_settlement
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO settlement_migrator;

\connect monetix_settlement_test
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO settlement_migrator;
