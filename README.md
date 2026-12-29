# konnectere-admin-bff

[![CI](https://github.com/konnectere/konnectere-admin-bff/actions/workflows/ci.yml/badge.svg)](https://github.com/konnectere/konnectere-admin-bff/actions/workflows/ci.yml)
[![Release](https://github.com/konnectere/konnectere-admin-bff/actions/workflows/release.yml/badge.svg)](https://github.com/konnectere/konnectere-admin-bff/actions/workflows/release.yml)

BFF NestJS del módulo **admin** de Konnectere: usuarios, roles y permisos (vía `IdentityAdminPort`), auditoría
central, configuración del sistema y estado de los módulos. Puerto **3002**, prefijo `/api/admin/v1`.
Diseño: [ARCHITECTURE.md](./ARCHITECTURE.md).

> **English (short):** admin BFF for the Konnectere micro-frontend platform. Identity administration behind a port with
> two adapters (`konnectere-auth` internal M2M API, or Keycloak Admin REST), a central append-only audit log fed by other
> BFFs, typed system settings with history, and a module health dashboard.

```mermaid
flowchart LR
  Web[admin-web] --> BFF[admin-bff :3002]
  BFF --> Auth[auth-bff /internal :3001]
  BFF -.IDENTITY_ADMIN_ADAPTER=keycloak.-> KC[Keycloak Admin REST]
  BFF --> PG[(Postgres konnectere_admin)]
  BFF --> RD[(Redis: sesiones, sólo lectura)]
  Other[otros BFFs] -->|POST /internal/audit-events| BFF
```

> **Guía técnica completa** (endpoints, configuración, implementación, diagramas y troubleshooting): [`docs/guide/README.md`](./docs/guide/README.md).

## Endpoints

Todos bajo `/api/admin/v1`. Sesión por cookie `knx_sid`; los métodos que cambian estado exigen `X-CSRF-Token` igual a
la cookie `knx_csrf`. Errores en problem+json. Los que no soporta el adaptador activo responden `501`.

| Ruta                                                                                          | Permiso                                                            |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /capabilities`                                                                           | cualquiera de `admin:users.read`, `roles.read`, `permissions.read` |
| `GET /users?q=&status=&limit=&cursor=` · `GET /users/:id` · `GET /users/:id/events`           | `admin:users.read`                                                 |
| `POST /users` (`password` temporal o `invite: true`) · `PATCH /users/:id`                     | `admin:users.write`                                                |
| `POST /users/:id/enable \| disable \| unlock \| force-reset \| sessions/revoke`               | `admin:users.write`                                                |
| `DELETE /users/:id/identities/:identityId` · `PUT\|DELETE /users/:id/roles/:roleId`           | `admin:users.write`                                                |
| `GET /roles` · `GET /roles/:id`                                                               | `admin:roles.read`                                                 |
| `POST /roles` · `PATCH\|DELETE /roles/:id` · `PUT /roles/:id/permissions` `{ permissionIds }` | `admin:roles.write`                                                |
| `GET /permissions`                                                                            | `admin:permissions.read`                                           |
| `POST /permissions` · `PATCH\|DELETE /permissions/:id` (formato `modulo:recurso.accion`)      | `admin:permissions.write`                                          |
| `GET /audit-events?actor=&module=&action=&outcome=&from=&to=&limit=&cursor=`                  | `admin:audit.read`                                                 |
| `GET /audit-events/export.csv` (mismos filtros, streaming, tope `AUDIT_EXPORT_MAX_ROWS`)      | `admin:audit.read`                                                 |
| `GET /settings` · `GET /settings/:key` · `GET /settings/:key/history`                         | `admin:settings.read`                                              |
| `PUT /settings/:key` `{ value }` · `DELETE /settings/:key` (vuelve al default)                | `admin:settings.write`                                             |
| `GET /system/modules`                                                                         | `admin:system.read`                                                |
| `GET /health` · `GET /health/ready` · `GET /docs`                                             | públicos (Swagger apagable)                                        |

`platform:admin` satisface cualquier permiso.

### API M2M (header `X-Api-Key`, validado contra `SERVICE_API_KEYS`)

**`POST /api/admin/v1/internal/audit-events`** — para que otros BFFs registren acciones.

Headers: `X-Api-Key: <clave del servicio>`, `Idempotency-Key: <8-128 chars [A-Za-z0-9._:-]>` (obligatoria),
`Content-Type: application/json`.

```json
{
  "actor": { "userId": "u-9", "provider": "keycloak" },
  "action": "contacts.delete",
  "resource": { "type": "contact", "id": "c-1" },
  "module": "crm",
  "outcome": "success",
  "metadata": { "reason": "duplicado" },
  "requestId": "req-12345678",
  "occurredAt": "2026-12-12T10:00:00.000Z"
}
```

- `action`: `recurso.accion` en minúsculas (`^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$`, máx. 100); `module`: id del módulo;
  `outcome`: `success|failure`; `metadata` opcional (objeto, máx. 8 KB; claves `password|secret|token|authorization|cookie|api-key` se redactan);
  `requestId` opcional; `occurredAt` ISO 8601 con zona (si está más de 5 minutos en el futuro se reemplaza por la hora de recepción).
- Respuestas: `201 { id, duplicate: false }` · `200 { id, duplicate: true }` (misma clave y mismo cuerpo) ·
  `409` (misma clave, cuerpo distinto) · `400` validación / falta `Idempotency-Key` · `401` clave inválida.
- La clave de idempotencia se espacia por servicio (`<id del servicio>:<Idempotency-Key>`).

**`GET /api/admin/v1/internal/settings`** → `{ settings: { "<clave>": <valor efectivo> } }`.

## Settings definidos

`general.appName`, `general.supportEmail`, `general.maintenanceBanner`, `general.defaultLocale` (`es|en`),
`security.sessionIdleMinutes`, `security.passwordMinLength`, `audit.retentionDays`, `features.betaModules`.
Agregar una clave = una entrada en `src/settings/settings.definitions.ts` (tipo + esquema zod + default).

## Variables de entorno

Plantilla en [`.env.template`](./.env.template).

| Grupo              | Variables                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Servidor           | `NODE_ENV`, `PORT` (3002), `LOG_LEVEL`, `TRUST_PROXY`, `SWAGGER_ENABLED`                                                                     |
| Datos              | `DATABASE_URL` (base `konnectere_admin`)                                                                                                     |
| Sesión             | `SESSION_STRATEGY` (`redis`\|`jwt`), `REDIS_URL`, `SESSION_JWT_KEYS`, `SESSION_JWT_ACTIVE_KID`, `SESSION_JWT_MAX_BYTES` (iguales a auth-bff) |
| Rate limit         | `RATE_LIMIT_TTL_SECONDS`, `RATE_LIMIT_MAX`                                                                                                   |
| M2M entrante       | `SERVICE_API_KEYS` (`id:sha256hex[,..]`; vacío = 401)                                                                                        |
| Identidad          | `IDENTITY_ADMIN_ADAPTER` (`konnectere-auth`\|`keycloak`), `IDENTITY_HTTP_TIMEOUT_MS`, `IDENTITY_HTTP_RETRIES`                                |
| Adaptador auth     | `AUTH_INTERNAL_URL`, `AUTH_SERVICE_API_KEY` (clave en claro cuyo hash está en `SERVICE_API_KEYS` de auth-bff)                                |
| Adaptador keycloak | `KEYCLOAK_BASE_URL`, `KEYCLOAK_REALM`, `KEYCLOAK_ADMIN_CLIENT_ID`, `KEYCLOAK_ADMIN_CLIENT_SECRET`, `KEYCLOAK_PERMISSION_CLIENTS`             |
| Dashboard          | `SYSTEM_MODULES` (`id=url,..`), `SYSTEM_HEALTH_TIMEOUT_MS`                                                                                   |
| Auditoría          | `AUDIT_EXPORT_MAX_ROWS`, `AUDIT_PURGE_INTERVAL_MINUTES`                                                                                      |

Adaptador `keycloak`: el cliente de servicio necesita los roles de `realm-management` `view-users`, `manage-users`,
`query-users`, `view-realm`, `manage-realm`, `view-clients`, `manage-clients` y `view-events` (listar eventos).
El realm de dev del platform (`compose/keycloak/konnectere-realm.json`) otorga a la service account `konnectere-admin-bff`
esos roles, incluidos `manage-realm` y `manage-clients`, así que listar usuarios, crear roles y asignar permisos a un rol
(composites) funcionan sin configuración extra. En un Keycloak propio hay que otorgarlos a mano; sin ellos, crear roles y
asignar permisos responde 502/403. El token y la Admin API usan la misma `KEYCLOAK_BASE_URL`
(el issuer depende del host: `localhost` y `127.0.0.1` no son intercambiables).

Smoke real (2026-12-12, Keycloak 26.8 del compose): listar usuarios, detalle, asignar y quitar un rol de realm a un usuario
OK; crear rol y `PUT /roles/:id/permissions` con permisos nuevos: 502 por `manage-realm` faltante en el realm.

## Permisos del módulo

`admin:users.read|write`, `admin:roles.read|write`, `admin:permissions.read|write`, `admin:audit.read`,
`admin:settings.read|write`, `admin:system.read`.

## Observabilidad (OpenTelemetry, opcional)

`TelemetryModule` de bff-kit está conectado en `AppModule` y **apagado por defecto**: sin `OTEL_ENABLED=true` no se carga
ningún paquete de OpenTelemetry. La configuración se lee del `env` de la app (el que recibe `createApp`), así cada BFF
alojado en un mismo proceso decide por su cuenta; el SDK es uno por proceso.

- Encender: `OTEL_ENABLED=true`, `OTEL_EXPORTER_OTLP_ENDPOINT` (OTLP/HTTP, default `http://localhost:4318`) y, para
  instrumentar módulos ESM, `NODE_OPTIONS="--import @konnectere/bff-kit/telemetry/register"`. Variables comentadas en
  [`.env.template`](./.env.template). `OTEL_SERVICE_NAME` por defecto: `admin-bff`.
- Paquetes: `@opentelemetry/*` y `@prisma/instrumentation` son `optionalDependencies` (se instalan con `pnpm install`).
  La imagen Docker no las incluye salvo `--build-arg WITH_OTEL=true`.
- Logs: cada línea de pino lleva `traceId`/`spanId` dentro de un request trazado, y `X-Request-Id` usa el traceId si el
  cliente no mandó uno.

Guía completa (variables, visor local con Jaeger, flujo de punta a punta):
[konnectere-platform/docs/guide/observabilidad.md](https://github.com/konnectere/konnectere-platform/blob/develop/docs/guide/observabilidad.md).

## Correr con el compose del platform

```bash
# 1) Infra (desde konnectere-platform/compose) y auth-bff con SERVICE_API_KEYS (ver su README)
docker compose --profile infra --profile idp up -d

# 2) Dependencias privadas: token por variable de entorno, nunca a disco
env "npm_config_//npm.pkg.github.com/:_authToken=$(gh auth token)" pnpm install

# 3) Configuración, migración y arranque
cp .env.template .env
pnpm db:migrate
pnpm dev                       # http://localhost:3002/api/admin/v1/docs
```

Contenedor solo: `NPM_TOKEN=$(gh auth token) docker compose up --build` (el token es build secret, nunca ARG).

## Scripts

`pnpm lint` · `pnpm typecheck` · `pnpm test` (unit + e2e + cobertura >= 80 %) · `pnpm test:integration`
(`TEST_DATABASE_URL=...`, Postgres real: append-only, idempotencia) · `pnpm build` · `pnpm dev` · `pnpm db:migrate`.

## Estructura

`src/identity` (puerto, adaptadores, controladores) · `src/audit` · `src/settings` · `src/system` · `src/health` ·
`src/common` (paginación, autenticación de usuario, zod) · `src/config` · `prisma/` (esquema y migración con triggers) · `test/` (e2e, integración, fakes).

Licencia MIT.
