import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { readFileSync } from 'fs';
import { parseSettlementEvent, PoisonMessageError } from '../../src/domain/settlement-event';

/**
 * Prueba de contrato del CONSUMIDOR: el esquema es copia del que publica el productor
 * (monetix-ms-payment-links/contracts). Si alguien cambia la copia sin acordarlo, esta prueba
 * y la del productor dejan de coincidir y el CI lo detecta.
 */
const schema = JSON.parse(readFileSync('contracts/payment-status-changed.v2.schema.json', 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);

const valid = {
  eventId: '0b8e6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
  eventType: 'payment.status-changed',
  schemaVersion: 2,
  paymentId: '11111111-1111-4111-8111-111111111111',
  merchantId: 'm-42',
  status: 'APPROVED',
  amount: 15000,
  currency: 'MXN',
  feeBps: 350,
  occurredAt: '2026-12-01T23:54:25.161Z',
};

describe('Contrato payment.status-changed v2 (consumidor)', () => {
  it('el ejemplo válido cumple el esquema y el worker lo acepta', () => {
    expect(validate(valid)).toBe(true);
    expect(parseSettlementEvent(JSON.stringify(valid)).feeBps).toBe(350);
  });

  it('tolerant reader: un campo NUEVO opcional no rompe al consumidor', () => {
    const extended = { ...valid, channel: 'PAYMENT_LINK' };
    expect(validate(extended)).toBe(true);
    expect(() => parseSettlementEvent(JSON.stringify(extended))).not.toThrow();
  });

  it.each(['feeBps', 'amount', 'currency', 'eventId', 'merchantId'])('si falta %s, esquema y worker lo rechazan', (field) => {
    const broken: Record<string, unknown> = { ...valid };
    delete broken[field];
    expect(validate(broken)).toBe(false);
    expect(() => parseSettlementEvent(JSON.stringify(broken))).toThrow(PoisonMessageError);
  });

  it('el esquema es idéntico al del productor (si está en el mismo workspace)', () => {
    let producer: string;
    try {
      producer = readFileSync('../monetix-ms-payment-links/contracts/payment-status-changed.v2.schema.json', 'utf8');
    } catch {
      return; // en el CI de este repo el productor no está: lo cubre la prueba de su lado
    }
    expect(JSON.parse(producer)).toEqual(schema);
  });
});
