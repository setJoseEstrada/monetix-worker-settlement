# API · monetix-worker-settlement

Contrato oficial: [`openapi.yaml`](openapi.yaml). El trabajo principal de este servicio es asíncrono (contrato del evento en [`../../contracts/`](../../contracts/payment-status-changed.v2.schema.json)); por HTTP solo expone dos rutas.

| Método | Ruta | Auth | Roles | Respuesta |
|---|---|---|---|---|
| GET | `/health` | ninguna | — | `200 {"status":"ok"}` |
| GET | `/v1/merchants/me/balance` | JWT RS256 (mismo IdP que la API) | auditor, gerente | `200 {"merchantId","balances":[{"currency","amount","updatedAt"}]}` |

| Código | Cuándo |
|---|---|
| 401 `UNAUTHORIZED` | Sin token, token vencido o firma inválida |
| 403 `FORBIDDEN` | Rol sin `balance:read` (colaborador, api_client) |

- `amount` es **neto de comisión**, en centavos.
- **Consistencia eventual:** el saldo cambia segundos después del cobro, cuando el worker procesa el evento.
- `me` = el comercio del token: no hay forma de pedir el saldo de otro.

**Postman:** la colección vive en `monetix-ms-payment-links/postman` (carpetas "0 · Salud" y "3 · Saldo y bitácora", variable `settlementUrl`).
