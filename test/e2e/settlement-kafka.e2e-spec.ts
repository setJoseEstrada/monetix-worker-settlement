import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kafka, logLevel } from 'kafkajs';
import request from 'supertest';
import { KafkaSettlementConsumer } from '../../src/infrastructure/kafka/kafka-settlement.consumer';
import { adminDb, auth, eventually, resetState, statusEvent } from './helpers';

/**
 * El worker con Kafka y PostgreSQL reales. Publica eventos v2 tal como lo hace
 * monetix-ms-payment-links y verifica saldo, ledger, duplicados, DLQ y traza.
 */
describe('Kafka -> worker de settlement (e2e)', () => {
  const SOURCE = process.env.KAFKA_SOURCE_TOPIC!;
  const DLQ = process.env.KAFKA_DLQ_TOPIC!;
  let app: INestApplication;
  const kafka = new Kafka({ clientId: 'e2e', logLevel: logLevel.NOTHING, brokers: process.env.KAFKA_BROKERS!.split(',') });
  const producer = kafka.producer();
  const dlqConsumer = kafka.consumer({ groupId: `e2e-dlq-${randomUUID()}` });
  const dlq: Array<{ value: string; headers: Record<string, string> }> = [];

  beforeAll(async () => {
    const admin = kafka.admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic: DLQ, numPartitions: 3, replicationFactor: 1 }], waitForLeaders: true });
    await admin.disconnect();

    process.env.KAFKA_GROUP_ID = `settlement-e2e-${randomUUID()}`;
    app = await bootWorkerReady();
    await resetState();

    await producer.connect();
    await dlqConsumer.connect();
    await dlqConsumer.subscribe({ topic: DLQ, fromBeginning: false });
    const joined = new Promise<void>((r) => dlqConsumer.on(dlqConsumer.events.GROUP_JOIN, () => r()));
    await dlqConsumer.run({
      eachMessage: async ({ message }) => {
        const headers = Object.fromEntries(Object.entries(message.headers ?? {}).map(([k, v]) => [k, String(v)]));
        dlq.push({ value: message.value?.toString() ?? '', headers });
      },
    });
    await joined;
  });

  async function bootWorkerReady() {
    const { bootWorker } = await import('./helpers');
    const a = await bootWorker();
    await a.get(KafkaSettlementConsumer).ready;
    return a;
  }

  afterAll(async () => {
    await dlqConsumer.disconnect();
    await producer.disconnect();
    await app.close();
  });

  const send = (evt: Record<string, unknown> | string, headers: Record<string, string> = {}) =>
    producer.send({
      topic: SOURCE,
      messages: [{ key: typeof evt === 'string' ? 'bad' : String(evt.paymentId), value: typeof evt === 'string' ? evt : JSON.stringify(evt), headers }],
    });
  const balance = async (merchant = 'm-42') => {
    const res = await request(app.getHttpServer()).get('/v1/merchants/me/balance').set('Authorization', auth(['auditor'], merchant)).expect(200);
    return res.body.balances.find((b: any) => b.currency === 'MXN')?.amount ?? 0;
  };

  it('APPROVED v2 -> saldo sube el neto con la comisión DEL EVENTO (150.00 - 3.5 % = 144.75)', async () => {
    await send(statusEvent());
    expect(await eventually(balance, (b) => b === 14475)).toBe(14475);
  });

  it('otra comisión en el evento (2.9 %) se respeta: no hay tabla de tarifas en el worker', async () => {
    await send(statusEvent({ merchantId: 'm-77', amount: 10000, feeBps: 290 }));
    expect(await eventually(() => balance('m-77'), (b) => b === 9710)).toBe(9710);
  });

  it('el MISMO evento dos veces abona una sola vez', async () => {
    const before = await balance();
    const evt = statusEvent({ amount: 10000 });
    await send(evt);
    await send(evt);
    await eventually(balance, (b) => b === before + 9650);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await balance()).toBe(before + 9650);
    const [{ n }] = await (await adminDb()).query(`SELECT count(*)::int AS n FROM ledger_entry WHERE event_id = $1`, [evt.eventId]);
    expect(n).toBe(1);
  });

  it('CANCELLED después de APPROVED resta lo abonado', async () => {
    const start = await balance();
    const paymentId = randomUUID();
    await send(statusEvent({ paymentId, amount: 20000 }));
    await eventually(balance, (b) => b === start + 19300);
    await send(statusEvent({ paymentId, amount: 20000, status: 'CANCELLED' }));
    expect(await eventually(balance, (b) => b === start)).toBe(start);
  });

  it('veneno y v1 van a la DLQ PROPIA del worker, con la traza, y el consumidor sigue', async () => {
    const start = await balance();
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    await send('{"esto": "no es un evento"', { traceparent: `00-${traceId}-00f067aa0ba902b7-01` });
    await send(statusEvent({ schemaVersion: 1, feeBps: undefined }));
    await send(statusEvent({ amount: 10000 }));

    await eventually(async () => dlq.length, (n) => n >= 2);
    expect(dlq[0].headers).toMatchObject({ 'x-error-type': 'POISON', 'x-original-topic': SOURCE });
    expect(dlq[0].headers.traceparent).toContain(traceId);
    expect(dlq.some((m) => m.headers['x-error'].includes('schemaVersion'))).toBe(true);
    expect(await eventually(balance, (b) => b === start + 9650)).toBe(start + 9650);
  });

  it('invariante: saldo = suma del ledger', async () => {
    const rows = await (await adminDb()).query(`
      SELECT b.merchant_id FROM merchant_balance b LEFT JOIN ledger_entry l USING (merchant_id, currency_code)
       GROUP BY b.merchant_id, b.balance_minor
      HAVING b.balance_minor <> coalesce(sum(CASE l.entry_type WHEN 'CREDIT' THEN l.net_minor ELSE -l.net_minor END), 0)`);
    expect(rows).toEqual([]);
  });

  it('seguridad: sin token 401; colaborador 403; health público', async () => {
    await request(app.getHttpServer()).get('/v1/merchants/me/balance').expect(401);
    await request(app.getHttpServer()).get('/v1/merchants/me/balance').set('Authorization', auth(['colaborador'])).expect(403);
    await request(app.getHttpServer()).get('/health').expect(200);
  });
});
