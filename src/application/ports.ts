export interface LedgerEntry {
  merchantId: string;
  paymentId: string;
  eventId: string;
  entryType: 'CREDIT' | 'DEBIT';
  grossMinor: number;
  feeBps: number;
  feeMinor: number;
  netMinor: number;
  currency: string;
}

export interface SettlementTx {
  /** INSERT INTO processed_event ... ON CONFLICT DO NOTHING. false = evento repetido. */
  markProcessed(consumer: string, eventId: string): Promise<boolean>;
  /** false = ya existía un asiento de ese tipo para ese cobro (UNIQUE(payment_id, entry_type)). */
  insertEntry(entry: LedgerEntry): Promise<boolean>;
  findEntry(paymentId: string, entryType: 'CREDIT' | 'DEBIT'): Promise<LedgerEntry | null>;
  /** UPDATE atómico (balance = balance + delta): sin lost update aunque haya consumidores en paralelo. */
  addToBalance(merchantId: string, currency: string, deltaMinor: number): Promise<void>;
}

export const SETTLEMENT_UOW = Symbol('SETTLEMENT_UOW');
export interface SettlementUnitOfWork {
  run<T>(work: (tx: SettlementTx) => Promise<T>): Promise<T>;
}

/** Puerto de salida para la DLQ (Kafka en producción, memoria en pruebas). */
export interface OutgoingMessage {
  topic: string;
  key: string;
  value: string;
  headers?: Record<string, string>;
}
export const MESSAGE_PUBLISHER = Symbol('MESSAGE_PUBLISHER');
export interface MessagePublisher {
  publish(messages: OutgoingMessage[]): Promise<void>;
}
