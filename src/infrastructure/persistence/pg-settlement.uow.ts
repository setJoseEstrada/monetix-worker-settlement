import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { DATA_SOURCE } from '../../shared/infrastructure/tokens';
import { LedgerEntry, SettlementTx, SettlementUnitOfWork } from '../../application/ports';

class PgSettlementTx implements SettlementTx {
  constructor(private readonly m: EntityManager) {}

  async markProcessed(consumer: string, eventId: string): Promise<boolean> {
    const rows = await this.m.query(
      `INSERT INTO processed_event (consumer, event_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING event_id`,
      [consumer, eventId],
    );
    return rows.length === 1;
  }

  async insertEntry(e: LedgerEntry): Promise<boolean> {
    const rows = await this.m.query(
      `INSERT INTO ledger_entry (merchant_id, payment_id, event_id, entry_type, gross_minor, fee_bps, fee_minor, net_minor, currency_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (payment_id, entry_type) DO NOTHING RETURNING ledger_entry_id`,
      [e.merchantId, e.paymentId, e.eventId, e.entryType, e.grossMinor, e.feeBps, e.feeMinor, e.netMinor, e.currency],
    );
    return rows.length === 1;
  }

  async findEntry(paymentId: string, entryType: 'CREDIT' | 'DEBIT'): Promise<LedgerEntry | null> {
    const rows = await this.m.query(`SELECT * FROM ledger_entry WHERE payment_id = $1 AND entry_type = $2`, [paymentId, entryType]);
    const r = rows[0];
    if (!r) return null;
    return {
      merchantId: r.merchant_id,
      paymentId: r.payment_id,
      eventId: r.event_id,
      entryType: r.entry_type,
      grossMinor: Number(r.gross_minor),
      feeBps: Number(r.fee_bps),
      feeMinor: Number(r.fee_minor),
      netMinor: Number(r.net_minor),
      currency: r.currency_code,
    };
  }

  /** La suma la hace PostgreSQL en una sola sentencia: no hay "leer, sumar en JS, guardar". */
  async addToBalance(merchantId: string, currency: string, deltaMinor: number): Promise<void> {
    await this.m.query(
      `INSERT INTO merchant_balance (merchant_id, currency_code, balance_minor) VALUES ($1,$2,$3)
       ON CONFLICT (merchant_id, currency_code)
       DO UPDATE SET balance_minor = merchant_balance.balance_minor + EXCLUDED.balance_minor, updated_at = now()`,
      [merchantId, currency, deltaMinor],
    );
  }
}

@Injectable()
export class PgSettlementUnitOfWork implements SettlementUnitOfWork {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}
  run<T>(work: (tx: SettlementTx) => Promise<T>): Promise<T> {
    return this.ds.transaction((m) => work(new PgSettlementTx(m)));
  }
}
