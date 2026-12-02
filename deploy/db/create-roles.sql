-- Producción (RDS PostgreSQL PROPIO de settlement). BORRADOR: lo ejecuta infraestructura una vez
-- con el usuario maestro. Las contraseñas las genera Secrets Manager.
CREATE ROLE settlement_migrator LOGIN PASSWORD '<desde Secrets Manager: monetix/worker-settlement/production/migrator>';
CREATE ROLE ms_settlement_app   LOGIN PASSWORD '<desde Secrets Manager: monetix/worker-settlement/production>' CONNECTION LIMIT 100;
CREATE ROLE settlement_readonly LOGIN PASSWORD '<desde Secrets Manager: monetix/worker-settlement/readonly>';

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE monetix_settlement FROM PUBLIC;
GRANT CONNECT ON DATABASE monetix_settlement TO settlement_migrator, ms_settlement_app, settlement_readonly;
GRANT USAGE, CREATE ON SCHEMA public TO settlement_migrator;
-- Los permisos por tabla los da la migración 1734000000000-SettlementSchema (versionados con el esquema).
