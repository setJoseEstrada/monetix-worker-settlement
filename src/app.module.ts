import { Module } from '@nestjs/common';
import { SettlementModule } from './settlement.module';
import { AuthModule } from './shared/auth/auth.module';
import { AppLoggerModule } from './shared/http/logging.module';
import { InfrastructureModule } from './shared/infrastructure/infrastructure.module';

@Module({ imports: [AppLoggerModule, InfrastructureModule, AuthModule, SettlementModule] })
export class AppModule {}
