import { Money } from '../shared/domain/money';

/** Mensaje que nunca va a poder procesarse. No se reintenta: va directo a la DLQ. */
export class PoisonMessageError extends Error {}

export type SettlementStatus = 'APPROVED' | 'DECLINED' | 'REVERSED' | 'CANCELLED';

export interface SettlementEvent {
  eventId: string;
  paymentId: string;
  merchantId: string;
  status: SettlementStatus;
  amount: Money;
  /** Comisión congelada por el productor al momento del cobro. El worker no consulta tarifas. */
  feeBps: number;
  occurredAt: Date;
}

export const SUPPORTED_SCHEMA_VERSION = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: readonly string[] = ['APPROVED', 'DECLINED', 'REVERSED', 'CANCELLED'];

/**
 * Valida el contrato v2 (contracts/payment-status-changed.v2.schema.json).
 * Tolerant reader: ignora campos que no conoce (el productor puede agregar campos opcionales
 * sin romper a nadie). Rechaza lo que falte o venga mal: nunca confíes en lo que llega por la cola.
 */
export function parseSettlementEvent(raw: Buffer | string | null): SettlementEvent {
  if (raw === null) throw new PoisonMessageError('Mensaje vacío');
  let data: any;
  try {
    data = JSON.parse(raw.toString());
  } catch {
    throw new PoisonMessageError('JSON inválido');
  }
  if (data?.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    throw new PoisonMessageError(`schemaVersion no soportada: ${data?.schemaVersion} (este worker consume v${SUPPORTED_SCHEMA_VERSION})`);
  }
  if (!UUID.test(data.eventId ?? '') || !UUID.test(data.paymentId ?? '')) throw new PoisonMessageError('eventId/paymentId inválidos');
  if (typeof data.merchantId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(data.merchantId)) throw new PoisonMessageError('merchantId inválido');
  if (!STATUSES.includes(data.status)) throw new PoisonMessageError(`status inválido: ${data.status}`);
  if (!Number.isInteger(data.feeBps) || data.feeBps < 0 || data.feeBps > 10_000) throw new PoisonMessageError(`feeBps inválido: ${data.feeBps}`);
  let amount: Money;
  try {
    amount = Money.of(data.amount, data.currency);
  } catch (e) {
    throw new PoisonMessageError(`Monto inválido: ${(e as Error).message}`);
  }
  return {
    eventId: data.eventId,
    paymentId: data.paymentId,
    merchantId: data.merchantId,
    status: data.status,
    amount,
    feeBps: data.feeBps,
    occurredAt: new Date(data.occurredAt),
  };
}
