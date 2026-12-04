import { PoisonMessageError } from '../domain/settlement-event';

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
}

export type RetryResult<T> = { ok: true; value: T; attempts: number } | { ok: false; error: Error; attempts: number; poison: boolean };

/**
 * Reintento con backoff exponencial dentro del consumidor.
 *  - PoisonMessageError: no tiene sentido reintentar -> falla al primer intento.
 *  - Otros errores (BD caída, evento fuera de orden): se reintentan hasta maxAttempts.
 * Quien llama decide qué hacer con un fallo (mandarlo a la DLQ).
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<RetryResult<T>> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let attempt = 0;
  for (;;) {
    attempt++;
    try {
      return { ok: true, value: await fn(), attempts: attempt };
    } catch (e) {
      const error = e as Error;
      const poison = error instanceof PoisonMessageError;
      if (poison || attempt >= opts.maxAttempts) return { ok: false, error, attempts: attempt, poison };
      await sleep(opts.baseDelayMs * 2 ** (attempt - 1));
    }
  }
}
