# monetix-worker-settlement

Worker de **settlement** (liquidación) de Monetix. Consume el evento `payment.status-changed` que publica [`monetix-ms-payment-links`](https://github.com/setJoseEstrada/monetix-ms-payment-links) y abona el saldo de cada comercio, neto de comisión, **exactamente una vez**.

```
monetix-ms-payment-links                       monetix-worker-settlement
  POST /v1/payments                              (este repositorio)
  payment + outbox_event (misma tx)
  relay --> Kafka: payment.status-changed v2 --> consumidor (grupo "settlement")
                   key = paymentId                 inbox + ledger + saldo (UNA tx, SU base)
                   header traceparent              commit del offset después del commit en BD
                                                   veneno / reintentos agotados --> settlement.payment.status-changed.DLQ
                                                 GET /v1/merchants/me/balance (auditor, gerente)
```

## Por qué es un servicio aparte

| Razón | Qué significa |
|---|---|
| El cliente no espera la contabilidad | La API responde "aprobado" sin calcular comisiones ni saldos |
| Aislamiento de fallas | Si el worker cae, los cobros siguen; los eventos esperan en Kafka |
| Base propia | `monetix_settlement`. No lee tablas de payments: todo lo que necesita viene en el evento |
| Escala distinta | Réplicas ≤ particiones del tópico (3). La API escala por HTTP |
| Permisos mínimos | Su rol IAM solo lee `payment.status-changed`, solo escribe su DLQ y solo usa el grupo `settlement` |
| Equipo y ritmo propios | Contabilidad puede cambiar reglas y desplegar sin tocar la API |

## El contrato: `payment.status-changed` v2

Esquema: [`contracts/payment-status-changed.v2.schema.json`](contracts/payment-status-changed.v2.schema.json). Es **copia idéntica** del que publica el productor; las dos pruebas de contrato (una en cada repo) lo verifican.

```json
{
  "eventId": "0b8e6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
  "eventType": "payment.status-changed",
  "schemaVersion": 2,
  "paymentId": "11111111-1111-4111-8111-111111111111",
  "merchantId": "m-42",
  "status": "APPROVED",
  "amount": 15000,
  "currency": "MXN",
  "feeBps": 350,
  "occurredAt": "2026-12-01T23:54:25.161Z"
}
```

| Decisión | Por qué |
|---|---|
| **`feeBps` en el evento** | La comisión se **congela** al crear el cobro (es parte de lo pactado en ese momento). Si el comercio cambia de tarifa mañana, los cobros de hoy no cambian. Además el worker no necesita la tabla de comercios: no hay acoplamiento de bases |
| **`traceparent` en los headers** (W3C Trace Context) | Es metadato de transporte, no dato de negocio. Permite seguir un cobro de la petición HTTP hasta el abono con OpenTelemetry, X-Ray o Datadog. El worker conserva el trace-id y genera su propio span |
| **key = `paymentId`** | Kafka garantiza el orden por llave: `APPROVED` llega antes que `CANCELLED` del mismo cobro |
| **Tolerant reader** | Campos nuevos opcionales se ignoran: el productor puede agregarlos sin romper al worker |
| **v1 va a la DLQ** | Un evento sin comisión congelada no se puede liquidar correctamente |

**Regla de despliegue para cambios del evento:** cambio compatible (campo opcional nuevo) se despliega en cualquier orden. Cambio incompatible: versión nueva del esquema, **primero el consumidor** (que acepte la versión vieja y la nueva), después el productor, y al final se retira la versión vieja.

## Requisitos

**Instala antes:** [Git](https://git-scm.com/), [Node.js 22 LTS](https://nodejs.org/) y [Docker Desktop](https://www.docker.com/products/docker-desktop/) (en Windows, con el backend WSL 2). Abre Docker Desktop y espera a que diga *Engine running*.

| Herramienta | Versión |
|---|---|
| Node.js | 22+ |
| Docker Compose | v2 |
| Kafka | El de `monetix-ms-payment-links` (`docker compose up -d` allá, en `127.0.0.1:59094`) |
| Puertos libres | `55433` (su PostgreSQL, cambiable con `MONETIX_SETTLEMENT_PG_PORT`), `3101` (`PORT` en `.env`) |

## Arranque local

> ¿Evaluando el caso completo? Sigue el **Inicio rápido** del README de [monetix-ms-payment-links](https://github.com/setJoseEstrada/monetix-ms-payment-links#0-inicio-rápido-para-evaluar-windows-macos-o-linux): levanta los dos servicios en orden.


```bash
# 1. Kafka compartido (en el repo de payments)
cd ../monetix-ms-payment-links && docker compose up -d --wait && docker compose run --rm kafka-init

# 2. Este worker
cd ../monetix-worker-settlement
npm install
cp .env.desarrollo .env
docker compose up -d --wait        # su propia base en 127.0.0.1:55433
npm run kafka:topics               # crea su DLQ (idempotente)
npm start                          # migra al arrancar y escucha en :3101
```

Para consultar el saldo usa un token de la API de pagos (mismo IdP, misma llave pública):

```bash
TOKEN=$(cd ../monetix-ms-payment-links && npm run -s token -- --roles auditor)
curl -s localhost:3101/v1/merchants/me/balance -H "Authorization: Bearer $TOKEN"
```

## Pruebas

```bash
npm run test:unit   # 34: caso de uso, veneno, reintentos, DLQ, traza, contrato y OpenAPI
npm run test:e2e    # 13: Kafka y PostgreSQL reales (base de pruebas monetix_settlement_test)
npm test            # 47
npm run verify      # invariantes del ledger en la base local: saldo = suma del ledger, sin duplicados
```

Las e2e usan `./keys`: copia las llaves de payments (`cp ../monetix-ms-payment-links/keys/*.pem keys/`) o genera unas propias con `npm run keys:generate`.

| Suite | Garantiza |
|---|---|
| `settlement.spec.ts` | Neto con la comisión del evento, duplicados, CANCELLED debita lo abonado, veneno y v1 a la DLQ, traza continua |
| `contract.spec.ts` | El ejemplo cumple el esquema, campos nuevos no rompen, campos faltantes se rechazan, esquema idéntico al del productor |
| `settlement-kafka.e2e-spec.ts` | Kafka real: saldo, otra comisión, duplicados, cancelación, DLQ con traza, invariante saldo = ledger, 401/403 |
| `db-permissions.e2e-spec.ts` | El worker no puede borrar el ledger, vaciar saldos ni cambiar el esquema |

## Base de datos (propia)

| Tabla | Para qué |
|---|---|
| `processed_event` | Inbox: `(consumer, event_id)` PK. Un evento se aplica una vez |
| `ledger_entry` | Libro contable *append-only* (trigger). `UNIQUE(payment_id, entry_type)`, `fee_bps` congelado, `CHECK net = gross - fee` |
| `merchant_balance` | Saldo materializado por comercio y moneda; se actualiza con `balance = balance + Δ` atómico |

| Usuario | Puede |
|---|---|
| `settlement_migrator` | Dueño del esquema (DDL). Solo migra |
| `ms_settlement_app` | SELECT/INSERT en inbox y ledger, SELECT/INSERT/UPDATE en saldo. Sin DELETE ni DDL |
| `settlement_readonly` | Lectura para conciliación y reportes |

## Modos de la imagen

| Modo | Qué hace |
|---|---|
| `migrate` | Aplica migraciones de su base (advisory lock) y termina. En EKS lo corre un Job con ServiceAccount propia |
| `worker` | Consumidor + HTTP de salud y saldo |

## Despliegue (borrador, valores ficticios)

- **Manifiestos de Kubernetes, IAM y roles de base de datos:** en el repo de despliegue [monetix-platform-deploy](https://github.com/setJoseEstrada/monetix-platform-deploy) (`apps/worker-settlement/`, `aws/worker-settlement/`, `db/worker-settlement/`). Allí el worker migra con un initContainer `migrate`, igual que la API.
- `.github/workflows/`: CI (tipos, unitarias + contrato, e2e con broker efímero, gitleaks, Trivy) y release: OIDC -> imagen a ECR -> PR con la etiqueta nueva en el repo de despliegue (hoy apagado).

## Operación

- **Alertas:** lag del grupo `settlement`, mensajes en `settlement.payment.status-changed.DLQ`, `npm run verify` distinto de vacío.
- **Reprocesar la DLQ:** volver a publicar el mensaje en el tópico de origen; el inbox evita duplicados.
- **Escalar:** más réplicas solo sirven hasta el número de particiones; para más, aumentar particiones del tópico (lo decide su dueño, payments).

## Ramas

Flujo **Git Flow**:

| Rama | Para qué | ¿Corre el CI? |
|---|---|---|
| `main` | Lo entregado y desplegable. Solo recibe merges desde `develop` (o `hotfix/*`) | Sí: en cada push y en cada pull request hacia `main` |
| `develop` | Integración del trabajo diario | No |
| `feature/<tema>` | Un cambio; sale de `develop` y vuelve a `develop` | No |

```bash
git switch develop && git pull
git switch -c feature/mi-cambio      # trabajar, commit
git push -u origin feature/mi-cambio # PR hacia develop (sin CI)
# cuando develop está listo: PR develop -> main (aquí sí corre el CI)
```

## Documentación

- [`docs/api/openapi.yaml`](docs/api/openapi.yaml): contrato HTTP (OpenAPI 3.1), validado contra las rutas del código.
- [`docs/api/README.md`](docs/api/README.md): endpoints, roles y códigos de error.
- [`contracts/payment-status-changed.v2.schema.json`](contracts/payment-status-changed.v2.schema.json): contrato del evento (copia del productor).
- Caso completo, decisiones y explicación interactiva: [monetix-ms-payment-links](https://github.com/setJoseEstrada/monetix-ms-payment-links).

## Uso de IA

Usé un asistente de IA (Claude) para generar partes del código, las pruebas y la documentación, y para discutir alternativas de diseño. Revisé, ejecuté y modifiqué todo; las pruebas corren localmente contra Kafka y PostgreSQL reales.

**La IA trabajó solo con datos ficticios y no tuvo acceso a ningún ambiente, repositorio de la empresa, log ni dato real.**
