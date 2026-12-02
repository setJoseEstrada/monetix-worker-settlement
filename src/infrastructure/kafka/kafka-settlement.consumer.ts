import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Consumer, Kafka } from 'kafkajs';
import { AppConfig } from '../../shared/config/config';
import { APP_CONFIG, KAFKA } from '../../shared/infrastructure/tokens';
import { SettlementMessageHandler } from './settlement-message-handler';

/**
 * Consumidor con commit MANUAL: el offset se confirma solo después del commit en PostgreSQL
 * (o de dejar el mensaje en la DLQ). Si el proceso muere a la mitad, Kafka reentrega y
 * processed_event evita el doble abono.
 */
@Injectable()
export class KafkaSettlementConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(KafkaSettlementConsumer.name);
  private consumer: Consumer | null = null;
  private joined!: () => void;
  /** Se resuelve cuando el consumidor ya tiene particiones asignadas (útil en pruebas). */
  readonly ready = new Promise<void>((r) => (this.joined = r));

  constructor(
    @Inject(KAFKA) private readonly kafka: Kafka,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly handler: SettlementMessageHandler,
  ) {}

  async onApplicationBootstrap() {
    const k = this.config.kafka;
    if (!k.consumerEnabled) return;
    const consumer = this.kafka.consumer({ groupId: k.groupId, allowAutoTopicCreation: false });
    consumer.on(consumer.events.GROUP_JOIN, () => this.joined());
    await consumer.connect();
    await consumer.subscribe({ topic: k.sourceTopic, fromBeginning: k.fromBeginning });
    await consumer.run({
      autoCommit: false,
      partitionsConsumedConcurrently: 3, // orden garantizado dentro de cada partición (key = paymentId)
      eachMessage: async ({ topic, partition, message }) => {
        await this.handler.handle({ topic, partition, offset: message.offset, key: message.key, value: message.value, headers: message.headers });
        await consumer.commitOffsets([{ topic, partition, offset: (BigInt(message.offset) + 1n).toString() }]);
      },
    });
    this.consumer = consumer;
    this.logger.log(`Consumiendo ${k.sourceTopic} (grupo ${k.groupId}); DLQ ${k.dlqTopic}`);
  }

  async onApplicationShutdown() {
    await this.consumer?.disconnect();
  }
}
