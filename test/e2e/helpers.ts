import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { configureHttp } from '../../src/shared/http/bootstrap';
import { mintToken } from '../../scripts/token-factory';

export async function bootWorker(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = configureHttp(moduleRef.createNestApplication({ bufferLogs: true }));
  await app.init();
  return app;
}

/** Conexión de administración SOLO para pruebas (limpiar y verificar). */
let adminDs: DataSource | null = null;
export async function adminDb(): Promise<DataSource> {
  if (!adminDs) {
    adminDs = await new DataSource({
      type: 'postgres', host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME,
      username: process.env.TEST_ADMIN_DB_USER, password: process.env.TEST_ADMIN_DB_PASSWORD, extra: { max: 2 },
    }).initialize();
  }
  return adminDs;
}
afterAll(async () => {
  await adminDs?.destroy();
  adminDs = null;
});

export async function resetState(): Promise<void> {
  await (await adminDb()).query(`TRUNCATE processed_event, ledger_entry, merchant_balance`);
}

export const auth = (roles: string[], merchantId = 'm-42') => `Bearer ${mintToken({ merchantId, roles })}`;

/** Evento v2 como lo publica monetix-ms-payment-links. */
export const statusEvent = (over: Record<string, unknown> = {}) => ({
  eventId: randomUUID(),
  eventType: 'payment.status-changed',
  schemaVersion: 2,
  paymentId: randomUUID(),
  merchantId: 'm-42',
  status: 'APPROVED',
  amount: 15000,
  currency: 'MXN',
  feeBps: 350,
  occurredAt: new Date().toISOString(),
  ...over,
});

export async function eventually<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`Condición no cumplida en ${timeoutMs} ms. Último valor: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
