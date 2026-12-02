/**
 * Configuración tipada, leída una vez al arrancar (fail fast si falta algo).
 * Lo sensible (contraseñas, llaves) llega por SecretsProvider, no por aquí.
 */
export interface AppConfig {
  nodeEnv: string;
  host: string;
  port: number;
  secretsProvider: 'env' | 'aws';
  aws: { region: string; secretId: string; migrationSecretId?: string };
  db: {
    host: string;
    /** Host para migrar: en AWS el endpoint directo de RDS (el advisory lock fija la conexión en RDS Proxy). */
    migrationHost: string;
    port: number;
    name: string;
    user: string;
    migrationUser: string;
    poolMax: number;
    migrationsOnStart: boolean;
  };
  kafka: {
    brokers: string[];
    clientId: string;
    groupId: string;
    /** Tópico que consume (dueño: monetix-ms-payment-links). */
    sourceTopic: string;
    /** DLQ propia de este consumidor (dueño: este servicio). */
    dlqTopic: string;
    fromBeginning: boolean;
    consumerEnabled: boolean;
  };
  retry: { maxAttempts: number; baseDelayMs: number };
  jwt: { issuer: string; audience: string; publicKeyPath: string };
}

function required(name: string, env: NodeJS.ProcessEnv): string {
  const v = env[name];
  if (v === undefined || v === '') throw new Error(`Falta la variable de entorno ${name}`);
  return v;
}

function int(name: string, env: NodeJS.ProcessEnv, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} debe ser un entero positivo`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const provider = (env.SECRETS_PROVIDER ?? 'env') as AppConfig['secretsProvider'];
  if (provider !== 'env' && provider !== 'aws') throw new Error('SECRETS_PROVIDER debe ser env o aws');
  if (env.NODE_ENV === 'production' && provider !== 'aws') throw new Error('En producción los secretos vienen de AWS Secrets Manager');
  const host = required('DB_HOST', env);
  const sourceTopic = env.KAFKA_SOURCE_TOPIC ?? 'payment.status-changed';
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    host: env.HOST ?? '0.0.0.0',
    port: int('PORT', env, 3101),
    secretsProvider: provider,
    aws: {
      region: env.AWS_REGION ?? 'us-east-1',
      secretId: env.AWS_SECRET_ID ?? 'monetix/worker-settlement',
      migrationSecretId: env.AWS_MIGRATION_SECRET_ID || undefined,
    },
    db: {
      host,
      migrationHost: env.DB_MIGRATION_HOST || host,
      port: int('DB_PORT', env, 5432),
      name: required('DB_NAME', env),
      user: required('DB_USER', env),
      migrationUser: env.DB_MIGRATION_USER || required('DB_USER', env),
      poolMax: int('DB_POOL_MAX', env, 10),
      migrationsOnStart: env.MIGRATIONS_ON_START === 'true',
    },
    kafka: {
      brokers: required('KAFKA_BROKERS', env).split(','),
      clientId: 'monetix-worker-settlement',
      groupId: env.KAFKA_GROUP_ID ?? 'settlement',
      sourceTopic,
      dlqTopic: env.KAFKA_DLQ_TOPIC ?? `settlement.${sourceTopic}.DLQ`,
      fromBeginning: env.KAFKA_FROM_BEGINNING !== 'false',
      consumerEnabled: env.KAFKA_CONSUMER_ENABLED !== 'false',
    },
    retry: { maxAttempts: int('RETRY_MAX_ATTEMPTS', env, 3), baseDelayMs: int('RETRY_BASE_DELAY_MS', env, 200) },
    jwt: {
      issuer: required('JWT_ISSUER', env),
      audience: required('JWT_AUDIENCE', env),
      publicKeyPath: env.JWT_PUBLIC_KEY_PATH ?? './keys/jwt-public.pem',
    },
  };
}
