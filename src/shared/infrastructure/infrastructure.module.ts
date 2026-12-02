import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Kafka, logLevel } from 'kafkajs';
import { DataSource } from 'typeorm';
import { AppConfig, loadConfig } from '../config/config';
import { AppSecrets, secretsProviderFor } from '../secrets/secrets';
import { initDataSource } from './database';
import { APP_CONFIG, APP_SECRETS, DATA_SOURCE, KAFKA } from './tokens';

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    { provide: APP_SECRETS, inject: [APP_CONFIG], useFactory: (c: AppConfig) => secretsProviderFor(c).load() },
    { provide: DATA_SOURCE, inject: [APP_CONFIG, APP_SECRETS], useFactory: (c: AppConfig, s: AppSecrets) => initDataSource(c, s) },
    {
      provide: KAFKA,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) => new Kafka({ clientId: c.kafka.clientId, brokers: c.kafka.brokers, logLevel: logLevel.WARN }),
    },
  ],
  exports: [APP_CONFIG, APP_SECRETS, DATA_SOURCE, KAFKA],
})
export class InfrastructureModule implements OnApplicationShutdown {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}
  async onApplicationShutdown(): Promise<void> {
    if (this.ds.isInitialized) await this.ds.destroy();
  }
}
