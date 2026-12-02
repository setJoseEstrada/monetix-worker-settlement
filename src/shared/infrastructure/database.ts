import { DataSource } from 'typeorm';
import { SettlementSchema1734000000000 } from '../../../migrations/1734000000000-SettlementSchema';
import { AppConfig } from '../config/config';
import { AppSecrets } from '../secrets/secrets';

export const MIGRATIONS = [SettlementSchema1734000000000];

export function buildDataSource(config: AppConfig, credentials: { user: string; password: string; host?: string }): DataSource {
  return new DataSource({
    type: 'postgres',
    host: credentials.host ?? config.db.host,
    port: config.db.port,
    database: config.db.name,
    username: credentials.user,
    password: credentials.password,
    migrations: MIGRATIONS,
    migrationsTransactionMode: 'each',
    synchronize: false,
    logging: false,
    extra: { max: config.db.poolMax, statement_timeout: 5_000, idle_in_transaction_session_timeout: 10_000 },
  });
}

/** Distinto al de payments: cada servicio tiene su base y su propio lock. */
const MIGRATION_LOCK_ID = 7_340_002;

export async function runMigrations(config: AppConfig, secrets: AppSecrets): Promise<string[]> {
  const ds = await buildDataSource(config, {
    host: config.db.migrationHost,
    user: config.db.migrationUser,
    password: secrets.dbMigrationPassword ?? secrets.dbPassword,
  }).initialize();
  const runner = ds.createQueryRunner();
  try {
    await runner.connect();
    await runner.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    return (await ds.runMigrations()).map((m) => m.name);
  } finally {
    await runner.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => undefined);
    await runner.release();
    await ds.destroy();
  }
}

export async function initDataSource(config: AppConfig, secrets: AppSecrets): Promise<DataSource> {
  if (config.db.migrationsOnStart) await runMigrations(config, secrets);
  return buildDataSource(config, { user: config.db.user, password: secrets.dbPassword }).initialize();
}
