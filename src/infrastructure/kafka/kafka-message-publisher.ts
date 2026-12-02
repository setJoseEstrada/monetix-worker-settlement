import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Kafka, Producer } from 'kafkajs';
import { KAFKA } from '../../shared/infrastructure/tokens';
import { MessagePublisher, OutgoingMessage } from '../../application/ports';

/** Productor idempotente, solo para la DLQ propia del worker. */
@Injectable()
export class KafkaMessagePublisher implements MessagePublisher, OnModuleDestroy {
  private producer: Producer | null = null;
  constructor(@Inject(KAFKA) private readonly kafka: Kafka) {}

  async publish(messages: OutgoingMessage[]): Promise<void> {
    if (messages.length === 0) return;
    if (!this.producer) {
      const p = this.kafka.producer({ idempotent: true, maxInFlightRequests: 1, allowAutoTopicCreation: false });
      await p.connect();
      this.producer = p;
    }
    for (const m of messages) {
      await this.producer.send({ topic: m.topic, acks: -1, messages: [{ key: m.key, value: m.value, headers: m.headers }] });
    }
  }

  async onModuleDestroy() {
    await this.producer?.disconnect();
  }
}
