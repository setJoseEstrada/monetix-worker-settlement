import { Module } from '@nestjs/common';
import { ApplySettlementUseCase } from './application/apply-settlement.use-case';
import { MESSAGE_PUBLISHER, SETTLEMENT_UOW } from './application/ports';
import { BalanceController, HealthController } from './infrastructure/http/balance.controller';
import { KafkaMessagePublisher } from './infrastructure/kafka/kafka-message-publisher';
import { KafkaSettlementConsumer } from './infrastructure/kafka/kafka-settlement.consumer';
import { HANDLER_OPTIONS, SettlementMessageHandler } from './infrastructure/kafka/settlement-message-handler';
import { PgSettlementUnitOfWork } from './infrastructure/persistence/pg-settlement.uow';
import { AppConfig } from './shared/config/config';
import { APP_CONFIG } from './shared/infrastructure/tokens';

/** Composition root: qué adaptador implementa cada puerto. */
@Module({
  controllers: [BalanceController, HealthController],
  providers: [
    ApplySettlementUseCase,
    SettlementMessageHandler,
    KafkaSettlementConsumer,
    { provide: SETTLEMENT_UOW, useClass: PgSettlementUnitOfWork },
    { provide: MESSAGE_PUBLISHER, useClass: KafkaMessagePublisher },
    {
      provide: HANDLER_OPTIONS,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) => ({ ...c.retry, dlqTopic: c.kafka.dlqTopic }),
    },
  ],
})
export class SettlementModule {}
