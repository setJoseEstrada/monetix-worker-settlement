/**
 * Crea la DLQ propia del worker (idempotente). El tópico de origen lo crea su dueño
 * (monetix-ms-payment-links). En AWS los tópicos se crean con IaC (Terraform/MSK), no desde la app.
 */
import { Kafka, logLevel } from 'kafkajs';
import { loadConfig } from '../src/shared/config/config';

async function main() {
  const { kafka } = loadConfig();
  const admin = new Kafka({ clientId: 'topics-admin', brokers: kafka.brokers, logLevel: logLevel.NOTHING }).admin();
  await admin.connect();
  const created = await admin.createTopics({ topics: [{ topic: kafka.dlqTopic, numPartitions: 3, replicationFactor: 1 }], waitForLeaders: true });
  console.log(created ? `Tópico creado: ${kafka.dlqTopic}` : `Ya existía: ${kafka.dlqTopic}`);
  await admin.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
