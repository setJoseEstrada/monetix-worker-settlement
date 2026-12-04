import { Inject, Injectable } from '@nestjs/common';
import { SettlementEvent } from '../domain/settlement-event';
import { SETTLEMENT_UOW, SettlementUnitOfWork } from './ports';

export const CONSUMER_NAME = 'settlement';

/** El evento llegó antes de lo que necesita (p. ej. CANCELLED sin el CREDIT). Es transitorio: se reintenta. */
export class OutOfOrderEventError extends Error {}

export type SettlementOutcome = 'CREDITED' | 'DEBITED' | 'IGNORED' | 'DUPLICATE';

/**
 * Consumidor idempotente (patrón Inbox). Todo en UNA transacción:
 *   1. registrar eventId en processed_event (si ya estaba -> DUPLICATE, no se toca el saldo)
 *   2. asiento en el ledger (CREDIT al aprobar, DEBIT al cancelar) con la comisión DEL EVENTO
 *   3. saldo += neto con UPDATE atómico
 * Si algo falla, se revierte todo, incluido el registro del evento, y se puede reintentar.
 */
@Injectable()
export class ApplySettlementUseCase {
  constructor(@Inject(SETTLEMENT_UOW) private readonly uow: SettlementUnitOfWork) {}

  handle(event: SettlementEvent): Promise<SettlementOutcome> {
    return this.uow.run(async (tx) => {
      if (!(await tx.markProcessed(CONSUMER_NAME, event.eventId))) return 'DUPLICATE';

      switch (event.status) {
        case 'APPROVED': {
          const fee = event.amount.percentage(event.feeBps);
          const net = event.amount.minus(fee);
          const inserted = await tx.insertEntry({
            merchantId: event.merchantId,
            paymentId: event.paymentId,
            eventId: event.eventId,
            entryType: 'CREDIT',
            grossMinor: event.amount.amountMinor,
            feeBps: event.feeBps,
            feeMinor: fee.amountMinor,
            netMinor: net.amountMinor,
            currency: event.amount.currency,
          });
          if (!inserted) return 'DUPLICATE'; // mismo cobro con otro eventId (re-publicación)
          await tx.addToBalance(event.merchantId, event.amount.currency, net.amountMinor);
          return 'CREDITED';
        }
        case 'CANCELLED': {
          // Se debita EXACTAMENTE lo que se abonó (misma comisión), aunque el evento traiga otra.
          const credit = await tx.findEntry(event.paymentId, 'CREDIT');
          if (!credit) throw new OutOfOrderEventError(`CANCELLED sin CREDIT previo para ${event.paymentId}`);
          const inserted = await tx.insertEntry({ ...credit, eventId: event.eventId, entryType: 'DEBIT' });
          if (!inserted) return 'DUPLICATE';
          await tx.addToBalance(credit.merchantId, credit.currency, -credit.netMinor);
          return 'DEBITED';
        }
        default:
          // DECLINED y REVERSED nunca sumaron saldo: solo se registran como procesados.
          return 'IGNORED';
      }
    });
  }
}
