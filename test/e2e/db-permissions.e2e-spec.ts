import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../../src/shared/infrastructure/tokens';
import { adminDb, bootWorker } from './helpers';

/** El worker entra con ms_settlement_app: solo lo indispensable sobre SUS tablas. */
describe('Permisos de base de datos del worker (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;

  beforeAll(async () => {
    process.env.KAFKA_CONSUMER_ENABLED = 'false';
    app = await bootWorker();
    ds = app.get(DATA_SOURCE);
  });
  afterAll(async () => {
    process.env.KAFKA_CONSUMER_ENABLED = 'true';
    await app.close();
  });

  it('la app se conecta como ms_settlement_app y las tablas son del migrador', async () => {
    expect((await ds.query('SELECT current_user AS u'))[0].u).toBe('ms_settlement_app');
    const owners = await (await adminDb()).query(`SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'`);
    expect(owners).toEqual([{ tableowner: 'settlement_migrator' }]);
  });

  it.each([
    ['borrar del ledger', `DELETE FROM ledger_entry`],
    ['vaciar el saldo', `TRUNCATE merchant_balance`],
    ['crear tablas', `CREATE TABLE x (id int)`],
    ['alterar el ledger', `ALTER TABLE ledger_entry ADD COLUMN x int`],
    ['borrar el inbox', `DELETE FROM processed_event`],
  ])('NO puede %s', async (_, sql) => {
    await expect(ds.query(sql)).rejects.toThrow(/permission denied|must be owner/);
  });

});
