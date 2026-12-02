import { randomUUID } from 'crypto';
import { ApplySettlementUseCase } from '../../src/application/apply-settlement.use-case';
import { LedgerEntry, SettlementTx, SettlementUnitOfWork } from '../../src/application/ports';
import { withRetry } from '../../src/application/retry';
import { parseSettlementEvent, PoisonMessageError } from '../../src/domain/settlement-event';
import { SettlementMessageHandler } from '../../src/infrastructure/kafka/settlement-message-handler';

/** Ledger en memoria con "rollback": trabaja sobre una copia y solo la confirma si no hubo error. */
class MemoryLedger implements SettlementUnitOfWork {
  processed = new Set<string>();
  entries: LedgerEntry[] = [];
  balances = new Map<string, number>();

  async run<T>(work: (tx: SettlementTx) => Promise<T>): Promise<T> {
    const processed = new Set(this.processed);
    const entries = [...this.entries];
    const balances = new Map(this.balances);
    const tx: SettlementTx = {
      markProcessed: async (c, id) => (processed.has(`${c}:${id}`) ? false : (processed.add(`${c}:${id}`), true)),
      insertEntry: async (e) =>
        entries.some((x) => x.paymentId === e.paymentId && x.entryType === e.entryType) ? false : (entries.push(e), true),
      findEntry: async (p, t) => entries.find((x) => x.paymentId === p && x.entryType === t) ?? null,
      addToBalance: async (m, c, d) => void balances.set(`${m}:${c}`, (balances.get(`${m}:${c}`) ?? 0) + d),
    };
    const result = await work(tx);
    Object.assign(this, { processed, entries, balances });
    return result;
  }
  balance() { return this.balances.get('m-42:MXN') ?? 0; }
}

const event = (status: string, over: Record<string, unknown> = {}) =>
  Buffer.from(JSON.stringify({
    eventId: randomUUID(), eventType: 'payment.status-changed', schemaVersion: 2, feeBps: 350, paymentId: '11111111-1111-4111-8111-111111111111',
    merchantId: 'm-42', status, amount: 10_000, currency: 'MXN', occurredAt: new Date().toISOString(), ...over,
  }));

describe('ApplySettlementUseCase', () => {
  it('usa la comisión CONGELADA del evento, no una tarifa actual', async () => {
    const ledger = new MemoryLedger();
    await new ApplySettlementUseCase(ledger).handle(parseSettlementEvent(event('APPROVED', { feeBps: 290 })));
    expect(ledger.balance()).toBe(9_710); // 100.00 - 2.90 %
    expect(ledger.entries[0]).toMatchObject({ feeBps: 290, feeMinor: 290, netMinor: 9_710 });
  });

  it('CANCELLED debita lo abonado aunque el evento traiga otra comisión', async () => {
    const ledger = new MemoryLedger();
    const uc = new ApplySettlementUseCase(ledger);
    await uc.handle(parseSettlementEvent(event('APPROVED', { feeBps: 350 })));
    await uc.handle(parseSettlementEvent(event('CANCELLED', { feeBps: 999 })));
    expect(ledger.balance()).toBe(0);
  });

  it('APPROVED abona el neto (bruto - comisión)', async () => {
    const ledger = new MemoryLedger();
    expect(await new ApplySettlementUseCase(ledger).handle(parseSettlementEvent(event('APPROVED')))).toBe('CREDITED');
    expect(ledger.balance()).toBe(9_650); // 100.00 - 3.50 %
  });

  it('el MISMO evento dos veces abona una sola vez', async () => {
    const ledger = new MemoryLedger();
    const uc = new ApplySettlementUseCase(ledger);
    const raw = event('APPROVED');
    await uc.handle(parseSettlementEvent(raw));
    expect(await uc.handle(parseSettlementEvent(raw))).toBe('DUPLICATE');
    expect(ledger.balance()).toBe(9_650);
  });

  it('el mismo cobro re-publicado con OTRO eventId tampoco duplica (UNIQUE payment_id, entry_type)', async () => {
    const ledger = new MemoryLedger();
    const uc = new ApplySettlementUseCase(ledger);
    await uc.handle(parseSettlementEvent(event('APPROVED')));
    expect(await uc.handle(parseSettlementEvent(event('APPROVED')))).toBe('DUPLICATE');
    expect(ledger.balance()).toBe(9_650);
  });

  it('DECLINED y REVERSED no tocan el saldo', async () => {
    const ledger = new MemoryLedger();
    const uc = new ApplySettlementUseCase(ledger);
    expect(await uc.handle(parseSettlementEvent(event('DECLINED')))).toBe('IGNORED');
    expect(await uc.handle(parseSettlementEvent(event('REVERSED')))).toBe('IGNORED');
    expect(ledger.balance()).toBe(0);
  });

  it('CANCELLED después de APPROVED debita lo abonado: saldo vuelve a 0', async () => {
    const ledger = new MemoryLedger();
    const uc = new ApplySettlementUseCase(ledger);
    await uc.handle(parseSettlementEvent(event('APPROVED')));
    expect(await uc.handle(parseSettlementEvent(event('CANCELLED')))).toBe('DEBITED');
    expect(ledger.balance()).toBe(0);
    expect(ledger.entries.map((e) => e.entryType)).toEqual(['CREDIT', 'DEBIT']);
  });

  it('CANCELLED sin CREDIT previo falla y NO deja el evento marcado (se podrá reintentar)', async () => {
    const ledger = new MemoryLedger();
    const raw = event('CANCELLED');
    await expect(new ApplySettlementUseCase(ledger).handle(parseSettlementEvent(raw))).rejects.toThrow(/sin CREDIT/);
    expect(ledger.processed.size).toBe(0);
  });
});

describe('Mensajes veneno, reintentos y DLQ', () => {
  it.each([
    ['JSON roto', Buffer.from('{no es json')],
    ['sin eventId', event('APPROVED', { eventId: 'x' })],
    ['status desconocido', event('PAID')],
    ['monto con decimales', event('APPROVED', { amount: 10.5 })],
    ['versión 1 (sin comisión congelada)', event('APPROVED', { schemaVersion: 1 })],
    ['sin feeBps', event('APPROVED', { feeBps: undefined })],
    ['feeBps fuera de rango', event('APPROVED', { feeBps: 10_001 })],
  ])('detecta veneno: %s', (_, raw) => {
    expect(() => parseSettlementEvent(raw)).toThrow(PoisonMessageError);
  });

  it('withRetry: error transitorio que se recupera al 3er intento', async () => {
    let n = 0;
    const r = await withRetry(async () => { if (++n < 3) throw new Error('BD caída'); return 'ok'; }, { maxAttempts: 5, baseDelayMs: 1, sleep: async () => {} });
    expect(r).toEqual({ ok: true, value: 'ok', attempts: 3 });
  });

  it('withRetry: veneno no se reintenta', async () => {
    let n = 0;
    const r = await withRetry(async () => { n++; throw new PoisonMessageError('mal'); }, { maxAttempts: 5, baseDelayMs: 1, sleep: async () => {} });
    expect(n).toBe(1);
    expect(r).toMatchObject({ ok: false, poison: true, attempts: 1 });
  });

  function handlerWith(ledger: MemoryLedger) {
    const sent: any[] = [];
    const publisher = { publish: async (m: any[]) => void sent.push(...m) };
    const h = new SettlementMessageHandler(new ApplySettlementUseCase(ledger), publisher, { maxAttempts: 3, baseDelayMs: 1, dlqTopic: DLQ });
    return { h, sent };
  }
  const DLQ = 'settlement.payment.status-changed.DLQ';
  const msg = (value: Buffer) => ({ topic: 'payment.status-changed', partition: 0, offset: '41', key: null, value });

  it('mensaje veneno va a la DLQ con el error y el offset original', async () => {
    const { h, sent } = handlerWith(new MemoryLedger());
    const res = await h.handle(msg(Buffer.from('basura')));
    expect(res).toMatchObject({ deadLettered: true });
    expect(sent[0]).toMatchObject({ topic: DLQ, value: 'basura' });
    expect(sent[0].headers).toMatchObject({ 'x-error-type': 'POISON', 'x-original-offset': '41', 'x-attempts': '1' });
  });

  it('evento v1 (sin comisión) va directo a la DLQ: el worker ya no consulta tarifas', async () => {
    const { h, sent } = handlerWith(new MemoryLedger());
    await h.handle(msg(event('APPROVED', { schemaVersion: 1 })));
    expect(sent[0].headers['x-error-type']).toBe('POISON');
  });

  it('continúa la traza: la DLQ lleva un traceparent con el MISMO trace-id', async () => {
    const { h, sent } = handlerWith(new MemoryLedger());
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const res = await h.handle({ ...msg(Buffer.from('basura')), headers: { traceparent: Buffer.from(`00-${traceId}-00f067aa0ba902b7-01`) } });
    expect(res.traceId).toBe(traceId);
    expect(sent[0].headers.traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
  });

  it('error transitorio que no se recupera: 3 intentos y luego DLQ', async () => {
    const ledger = new MemoryLedger();
    const { h, sent } = handlerWith(ledger);
    await h.handle(msg(event('CANCELLED'))); // sin CREDIT: falla siempre
    expect(sent[0].headers).toMatchObject({ 'x-error-type': 'RETRIES_EXHAUSTED', 'x-attempts': '3' });
  });

  it('reprocesar desde la DLQ un evento ya aplicado no duplica', async () => {
    const ledger = new MemoryLedger();
    const { h } = handlerWith(ledger);
    const raw = event('APPROVED');
    await h.handle(msg(raw));
    expect(await h.handle(msg(raw))).toEqual({ outcome: 'DUPLICATE' });
    expect(ledger.balance()).toBe(9_650);
  });

  it('si publicar en la DLQ falla, el handler lanza (no se hace commit del offset)', async () => {
    const failing = { publish: async () => { throw new Error('Kafka caído'); } };
    const h = new SettlementMessageHandler(new ApplySettlementUseCase(new MemoryLedger()), failing, { maxAttempts: 1, baseDelayMs: 1, dlqTopic: DLQ });
    await expect(h.handle(msg(Buffer.from('basura')))).rejects.toThrow('Kafka caído');
  });
});
