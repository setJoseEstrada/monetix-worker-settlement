import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { readFileSync } from 'fs';
import { AppConfig } from '../config/config';

/** Lo único sensible que el worker necesita. No tiene llave del adquirente: nunca habla con él. */
export interface AppSecrets {
  dbPassword: string;
  dbMigrationPassword?: string;
  jwtPublicKey: string;
}

/** Patrón Strategy: de dónde salen los secretos depende del ambiente. */
export interface SecretsProvider {
  load(): Promise<AppSecrets>;
}

export class EnvSecretsProvider implements SecretsProvider {
  constructor(private readonly config: AppConfig, private readonly env: NodeJS.ProcessEnv = process.env) {}
  async load(): Promise<AppSecrets> {
    return {
      dbPassword: this.env.DB_PASSWORD ?? '',
      dbMigrationPassword: this.env.DB_MIGRATION_PASSWORD || undefined,
      jwtPublicKey: this.env.JWT_PUBLIC_KEY ?? readFileSync(this.config.jwt.publicKeyPath, 'utf8'),
    };
  }
}

/** EKS: Secrets Manager con credenciales temporales de Pod Identity (sin access keys). */
export class AwsSecretsManagerProvider implements SecretsProvider {
  constructor(private readonly config: AppConfig, private readonly client = new SecretsManagerClient({ region: config.aws.region })) {}

  async load(): Promise<AppSecrets> {
    const out = await this.client.send(new GetSecretValueCommand({ SecretId: this.config.aws.secretId }));
    if (!out.SecretString) throw new Error('El secreto no tiene SecretString');
    const parsed = JSON.parse(out.SecretString) as Partial<AppSecrets>;
    for (const k of ['dbPassword', 'jwtPublicKey'] as const) if (!parsed[k]) throw new Error(`El secreto no contiene ${k}`);
    const secrets = parsed as AppSecrets;
    if (this.config.aws.migrationSecretId) {
      const mig = await this.client.send(new GetSecretValueCommand({ SecretId: this.config.aws.migrationSecretId }));
      secrets.dbMigrationPassword = (JSON.parse(mig.SecretString ?? '{}') as { dbPassword?: string }).dbPassword;
      if (!secrets.dbMigrationPassword) throw new Error('El secreto de migración no contiene dbPassword');
    }
    return secrets;
  }
}

export function secretsProviderFor(config: AppConfig): SecretsProvider {
  return config.secretsProvider === 'aws' ? new AwsSecretsManagerProvider(config) : new EnvSecretsProvider(config);
}
