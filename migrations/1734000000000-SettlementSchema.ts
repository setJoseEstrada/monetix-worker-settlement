import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Esquema propio de settlement (base monetix_settlement). No hay llaves foráneas hacia
 * payments: son bases distintas y la única forma de comunicarse es el evento.
 */
export class SettlementSchema1734000000000 implements MigrationInterface {
  name = 'SettlementSchema1734000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      -- Inbox: un evento se aplica una sola vez por consumidor.
      CREATE TABLE processed_event (
        consumer      varchar(40) NOT NULL,
        event_id      uuid NOT NULL,
        processed_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (consumer, event_id)
      );

      -- Libro contable: inmutable. Un CREDIT y, si se cancela, un DEBIT por cobro.
      CREATE TABLE ledger_entry (
        ledger_entry_id  bigserial PRIMARY KEY,
        merchant_id      varchar(40) NOT NULL,
        payment_id       uuid NOT NULL,
        event_id         uuid NOT NULL,
        entry_type       varchar(10) NOT NULL CHECK (entry_type IN ('CREDIT','DEBIT')),
        gross_minor      bigint NOT NULL CHECK (gross_minor > 0),
        fee_bps          integer NOT NULL CHECK (fee_bps BETWEEN 0 AND 10000),
        fee_minor        bigint NOT NULL CHECK (fee_minor >= 0),
        net_minor        bigint NOT NULL,
        currency_code    char(3) NOT NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        UNIQUE (payment_id, entry_type),
        CHECK (net_minor = gross_minor - fee_minor)
      );
      CREATE INDEX ledger_by_merchant ON ledger_entry (merchant_id, created_at DESC);
      COMMENT ON COLUMN ledger_entry.fee_bps IS 'Comisión congelada que trajo el evento (puntos base)';

      CREATE FUNCTION forbid_update_delete() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION '% es solo de inserción', TG_TABLE_NAME; END $$;
      CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger_entry
        FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

      -- Saldo materializado: debe ser igual a la suma del ledger (npm run verify).
      CREATE TABLE merchant_balance (
        merchant_id    varchar(40) NOT NULL,
        currency_code  char(3) NOT NULL,
        balance_minor  bigint NOT NULL DEFAULT 0,
        updated_at     timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (merchant_id, currency_code)
      );

      -- Mínimo privilegio. Los roles los crea infraestructura; aquí solo los permisos sobre tablas.
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ms_settlement_app') THEN
          GRANT SELECT, INSERT ON processed_event, ledger_entry TO ms_settlement_app;
          GRANT SELECT, INSERT, UPDATE ON merchant_balance TO ms_settlement_app;
          GRANT USAGE ON SEQUENCE ledger_entry_ledger_entry_id_seq TO ms_settlement_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'settlement_readonly') THEN
          GRANT SELECT ON processed_event, ledger_entry, merchant_balance TO settlement_readonly;
        END IF;
      END $$;
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS merchant_balance, ledger_entry, processed_event; DROP FUNCTION IF EXISTS forbid_update_delete();`);
  }
}
