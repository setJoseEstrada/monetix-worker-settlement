import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './shared/config/config';
import { configureHttp } from './shared/http/bootstrap';

/** Modo `worker`: consumidor de Kafka + HTTP mínimo (salud para Kubernetes y consulta de saldo). */
async function bootstrap() {
  const config = loadConfig();
  const app = configureHttp(await NestFactory.create(AppModule, { bufferLogs: true }));
  await app.listen(config.port, config.host);
}
void bootstrap();
