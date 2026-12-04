import { Inject, Injectable, Logger } from '@nestjs/common';
import { ApplySettlementUseCase, SettlementOutcome } from '../../application/apply-settlement.use-case';
import { MESSAGE_PUBLISHER, MessagePublisher } from '../../application/ports';
import { withRetry } from '../../application/retry';
import { parseSettlementEvent } from '../../domain/settlement-event';
import { childTraceparent, parseTraceparent } from '../../shared/observability/trace-context';

export interface IncomingMessage {
  topic: string;
  partition: number;
  offset: string;
  key: Buffer | null;
  value: Buffer | null;
  headers?: Record<string, unknown>;
}

export type HandleResult = { outcome: SettlementOutcome; traceId?: string } | { deadLettered: true; reason: string; traceId?: string };

export const HANDLER_OPTIONS = Symbol('HANDLER_OPTIONS');
export interface HandlerOptions {
  maxAttempts: number;
  baseDelayMs: number;
  dlqTopic: string;
}

const headerText = (h: Record<string, unknown> | undefined, name: string): string | undefined => {
  const v = h?.[name];
  return v === undefined || v === null ? undefined : Buffer.isBuffer(v) ? v.toString() : String(v);
};

/**
 * Un mensaje: parsear -> aplicar con reintentos -> si se agotan, a la DLQ.
 * Solo regresa cuando el mensaje quedó RESUELTO (aplicado, duplicado o en la DLQ);
 * entonces el consumidor confirma el offset.
 * El traceparent (W3C) del header continúa la traza de la petición HTTP original.
 */
@Injectable()
export class SettlementMessageHandler {
  private readonly logger = new Logger(SettlementMessageHandler.name);

  constructor(
    private readonly apply: ApplySettlementUseCase,
    @Inject(MESSAGE_PUBLISHER) private readonly publisher: MessagePublisher,
    @Inject(HANDLER_OPTIONS) private readonly opts: HandlerOptions,
  ) {}

  async handle(msg: IncomingMessage): Promise<HandleResult> {
    const incoming = headerText(msg.headers, 'traceparent');
    const traceId = parseTraceparent(incoming)?.traceId;
    const result = await withRetry(async () => this.apply.handle(parseSettlementEvent(msg.value)), this.opts);
    if (result.ok) {
      this.logger.log({ traceId, partition: msg.partition, offset: msg.offset, outcome: result.value }, 'Evento aplicado');
      return { outcome: result.value, traceId };
    }

    // Si publicar en la DLQ falla, esto lanza: NO se hace commit y Kafka volverá a entregar el mensaje.
    await this.publisher.publish([
      {
        topic: this.opts.dlqTopic,
        key: msg.key?.toString() ?? '',
        value: msg.value?.toString() ?? '',
        headers: {
          traceparent: childTraceparent(incoming),
          'x-error': result.error.message.slice(0, 500),
          'x-error-type': result.poison ? 'POISON' : 'RETRIES_EXHAUSTED',
          'x-attempts': String(result.attempts),
          'x-original-topic': msg.topic,
          'x-original-partition': String(msg.partition),
          'x-original-offset': msg.offset,
        },
      },
    ]);
    this.logger.error({ traceId, offset: msg.offset, partition: msg.partition, reason: result.error.message }, 'Mensaje enviado a DLQ');
    return { deadLettered: true, reason: result.error.message, traceId };
  }
}
