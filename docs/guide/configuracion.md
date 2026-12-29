# Configuración de konnectere-admin-bff

Las variables se validan al arrancar en `src/config/app-config.ts` (Zod). Si algo falla, el proceso termina con
`Configuración inválida:` y la lista de todos los problemas. Los valores de ejemplo son ficticios.

Convenciones: **Req.** `sí` = obligatoria; `condicional` = obligatoria bajo la condición indicada.

## 1. Servidor

| Variable          | Tipo                                    | Default                 | Req. | Descripción                                                                       | Ejemplo                 |
| ----------------- | --------------------------------------- | ----------------------- | ---- | --------------------------------------------------------------------------------- | ----------------------- |
| `NODE_ENV`        | `development` \| `test` \| `production` | `development`           | no   | Con `production`, Swagger queda apagado por defecto.                              | `NODE_ENV=production`   |
| `PORT`            | int 1–65535                             | `3002` (imagen: `3000`) | no   | Puerto de escucha. La imagen fija `PORT=3000`.                                    | `PORT=3002`             |
| `LOG_LEVEL`       | `fatal` … `trace`, `silent`             | `info`                  | no   | Nivel de pino. Redacta cookies, `authorization`, `x-api-key`, tokens y passwords. | `LOG_LEVEL=info`        |
| `TRUST_PROXY`     | boolean                                 | `false`                 | no   | Activar detrás de ingress para que `req.ip` sea correcto en el rate limit.        | `TRUST_PROXY=true`      |
| `SWAGGER_ENABLED` | boolean                                 | `!production`           | no   | Publica `/api/admin/v1/docs`.                                                     | `SWAGGER_ENABLED=false` |

## 2. Base de datos

| Variable       | Tipo              | Default | Req. | Descripción                                                                 | Ejemplo                                                          |
| -------------- | ----------------- | ------- | ---- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `DATABASE_URL` | string (Postgres) | —       | sí   | Base de auditoría y settings (`audit_event`, `setting`, `setting_history`). | `postgresql://<usuario>:<clave>@localhost:5432/konnectere_admin` |

## 3. Sesión (la lee; no la emite)

Este BFF valida la cookie `knx_sid` emitida por `konnectere-auth-bff`. Debe usar **la misma estrategia y las mismas claves** que auth.

| Variable                 | Tipo                        | Default            | Req.                  | Descripción                                                                            | Ejemplo                                 |
| ------------------------ | --------------------------- | ------------------ | --------------------- | -------------------------------------------------------------------------------------- | --------------------------------------- |
| `SESSION_STRATEGY`       | `redis` \| `jwt`            | `redis`            | no                    | Debe coincidir con auth-bff.                                                           | `SESSION_STRATEGY=redis`                |
| `REDIS_URL`              | URL                         | —                  | condicional (`redis`) | Mismo Redis de sesiones que auth-bff. Se usa también en el readiness.                  | `REDIS_URL=redis://localhost:6379`      |
| `SESSION_JWT_KEYS`       | `kid:secreto[,kid:secreto]` | —                  | condicional (`jwt`)   | Mismas claves que auth-bff.                                                            | `SESSION_JWT_KEYS=k1:<BASE64_32_BYTES>` |
| `SESSION_JWT_ACTIVE_KID` | string                      | primera clave      | no                    | Clave activa para cifrar (sólo relevante si este BFF escribe sesiones; no es el caso). | `SESSION_JWT_ACTIVE_KID=k1`             |
| `SESSION_JWT_MAX_BYTES`  | int > 0                     | default de bff-kit | no                    | Tope de la cookie JWE.                                                                 | `SESSION_JWT_MAX_BYTES=3500`            |

### Cookies y CSRF (iguales a konnectere-auth-bff)

auth-bff emite las cookies; este BFF solo las lee, así que estas variables deben tener **los mismos valores** en toda la
instancia (`sessionOptionsFromEnv`/`cookieSettingsFromEnv` de `@konnectere/bff-kit`, siempre con el `env` aislado de
`createApp`).

| Variable               | Tipo                    | Default                  | Req. | Descripción                                                                                                                                                                        | Ejemplo                                 |
| ---------------------- | ----------------------- | ------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `COOKIE_PREFIX`        | `^[a-z][a-z0-9]{1,15}$` | `knx`                    | no   | Nombres `<prefijo>_sid` (sesión) y `<prefijo>_csrf`. Inválido: no arranca.                                                                                                         | `COOKIE_PREFIX=acme`                    |
| `COOKIE_SECURE`        | boolean                 | `true`                   | no   | Con `true` y sin `COOKIE_DOMAIN` la cookie CSRF que se acepta es `__Host-<prefijo>_csrf`; con `false` (solo http local) o con dominio, `<prefijo>_csrf`. Nunca se aceptan las dos. | `COOKIE_SECURE=false` (solo dev http)   |
| `COOKIE_DOMAIN`        | string                  | —                        | no   | Igual que auth-bff (con dominio la CSRF no lleva `__Host-`).                                                                                                                       | `COOKIE_DOMAIN=acme.test`               |
| `APP_BASE_URL`         | URL                     | —                        | no   | Origen del shell: base de la allowlist de origen si falta `ALLOWED_ORIGINS`.                                                                                                       | `APP_BASE_URL=https://app.acme.test`    |
| `ALLOWED_ORIGINS`      | CSV de orígenes         | origen de `APP_BASE_URL` | no   | Orígenes aceptados en mutaciones con sesión, además del propio host. Mal formado: no arranca.                                                                                      | `ALLOWED_ORIGINS=https://app.acme.test` |
| `CSRF_ALLOW_SAME_SITE` | boolean                 | `false`                  | no   | Sin `Origin`, acepta `Sec-Fetch-Site: same-site` (subdominio hermano).                                                                                                             | `CSRF_ALLOW_SAME_SITE=true`             |

En métodos no seguros con sesión, `CsrfGuard` valida primero el origen y después el double-submit:

- `Origin` del propio host o de la allowlist: pasa. Otro `Origin` (o `null`): `403`.
- Sin `Origin`: `Sec-Fetch-Site: same-origin`/`none` pasa; `same-site` solo con `CSRF_ALLOW_SAME_SITE=true`; `cross-site`: `403`.
- Sin ninguno de los dos y con cookie de sesión (curl, scripts): `403`. Las rutas M2M `@ServiceToService()` con
  `X-Api-Key` y sin cookie no pasan por esta validación.

Cada rechazo emite el evento de auditoría `CSRF_REJECTED` (`reason`: `origin-not-allowed`, `cross-site`,
`same-site-not-allowed`, `no-origin-with-session` o `token`). Scripts y pruebas que muten con sesión deben mandar
`Origin` (el de `APP_BASE_URL`) o `Sec-Fetch-Site: same-origin`. Contrato completo: `docs/guide/cookies-y-csrf.md` de
konnectere-platform.

## 4. Rate limit

| Variable                 | Tipo    | Default | Req. | Descripción                                                         | Ejemplo                     |
| ------------------------ | ------- | ------- | ---- | ------------------------------------------------------------------- | --------------------------- |
| `RATE_LIMIT_TTL_SECONDS` | int > 0 | `60`    | no   | Ventana por IP. Aplica a rutas de usuario.                          | `RATE_LIMIT_TTL_SECONDS=60` |
| `RATE_LIMIT_MAX`         | int > 0 | `300`   | no   | Peticiones por ventana. `/internal/*` y `/health` no tienen límite. | `RATE_LIMIT_MAX=300`        |

## 5. API interna M2M (entrante)

| Variable           | Tipo                          | Default | Req.                                           | Descripción                                                                                                 | Ejemplo                                |
| ------------------ | ----------------------------- | ------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `SERVICE_API_KEYS` | `id:sha256hex[,id:sha256hex]` | vacío   | no (si está vacío, `/internal/*` responde 401) | Hash SHA-256 (64 hex) de cada consumidor. Lo usan `POST /internal/audit-events` y `GET /internal/settings`. | `SERVICE_API_KEYS=crm:<SHA256_HEX_64>` |

Generar el hash sin dejar la clave en el historial:

```bash
read -rs KEY && printf '%s' "$KEY" | sha256sum | cut -d' ' -f1 && unset KEY
```

El `id` identifica al servicio: queda en `audit_event.source` cuando el evento viene por M2M.

## 6. Adaptador de identidad (saliente)

`IDENTITY_ADMIN_ADAPTER` elige **cómo** este BFF administra usuarios, roles y permisos. Es la única decisión de integración con el IdP.

| Variable                   | Tipo                            | Default           | Req. | Descripción                                                                                                                                                                                           | Ejemplo                                  |
| -------------------------- | ------------------------------- | ----------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `IDENTITY_ADMIN_ADAPTER`   | `konnectere-auth` \| `keycloak` | `konnectere-auth` | no   | Adaptador activo.                                                                                                                                                                                     | `IDENTITY_ADMIN_ADAPTER=konnectere-auth` |
| `IDENTITY_HTTP_TIMEOUT_MS` | int 100–60000                   | `5000`            | no   | Timeout por llamada HTTP saliente.                                                                                                                                                                    | `IDENTITY_HTTP_TIMEOUT_MS=5000`          |
| `IDENTITY_HTTP_RETRIES`    | int 0–3                         | `1`               | no   | Reintentos de llamadas salientes. **Sólo para `GET`, `HEAD`, `PUT` y `DELETE`**; los `POST` no se reintentan para no duplicar altas. Reintenta errores de red, timeouts y los estados 502, 503 y 504. | `IDENTITY_HTTP_RETRIES=1`                |

### 6.1 Adaptador `konnectere-auth` (default)

Habla con la API interna de `konnectere-auth-bff` (`/api/auth/v1/internal/*`) con `X-Api-Key`. Los DTOs de auth coinciden con los del puerto, así que se reenvían tal cual.

| Variable               | Tipo       | Default | Req.        | Descripción                                                                                         | Ejemplo                                                        |
| ---------------------- | ---------- | ------- | ----------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `AUTH_INTERNAL_URL`    | URL        | —       | condicional | **Incluye el prefijo y `/internal`**: `<origen>/api/auth/v1/internal`.                              | `AUTH_INTERNAL_URL=http://localhost:3001/api/auth/v1/internal` |
| `AUTH_SERVICE_API_KEY` | string ≥ 8 | —       | condicional | Clave en claro que auth-bff tiene hasheada en `SERVICE_API_KEYS` (con id `admin-bff`, por ejemplo). | `AUTH_SERVICE_API_KEY=<CLAVE_DE_SERVICIO>`                     |

Si falta alguna: `IDENTITY_ADMIN_ADAPTER=konnectere-auth requiere AUTH_INTERNAL_URL y AUTH_SERVICE_API_KEY`.

### 6.2 Adaptador `keycloak`

Habla con la Admin REST de Keycloak con **`client_credentials`** (token obtenido del realm y cacheado con margen de 10 s).

| Variable                       | Tipo                     | Default | Req.        | Descripción                                                               | Ejemplo                                                       |
| ------------------------------ | ------------------------ | ------- | ----------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `KEYCLOAK_BASE_URL`            | URL                      | —       | condicional | Origen de Keycloak (sin `/realms`).                                       | `KEYCLOAK_BASE_URL=http://localhost:8081`                     |
| `KEYCLOAK_REALM`               | string                   | —       | condicional | Realm de la plataforma.                                                   | `KEYCLOAK_REALM=konnectere`                                   |
| `KEYCLOAK_ADMIN_CLIENT_ID`     | string                   | —       | condicional | Cliente confidencial con permisos de administración del realm.            | `KEYCLOAK_ADMIN_CLIENT_ID=konnectere-admin-bff`               |
| `KEYCLOAK_ADMIN_CLIENT_SECRET` | string                   | —       | condicional | Secreto del cliente anterior.                                             | `KEYCLOAK_ADMIN_CLIENT_SECRET=<SECRETO>`                      |
| `KEYCLOAK_PERMISSION_CLIENTS`  | lista separada por comas | `[]`    | no          | Clientes cuyos **client roles** son los permisos `modulo:recurso.accion`. | `KEYCLOAK_PERMISSION_CLIENTS=platform,auth,admin,content,crm` |

Mapeo del adaptador: usuario = usuario del realm; rol = rol de realm; permiso = client role de los clientes listados; rol → permisos = roles compuestos; usuario → roles = role mappings de realm.

Si falta alguna: `IDENTITY_ADMIN_ADAPTER=keycloak requiere KEYCLOAK_BASE_URL, KEYCLOAK_REALM, KEYCLOAK_ADMIN_CLIENT_ID y KEYCLOAK_ADMIN_CLIENT_SECRET`.

## 7. Sistema (dashboard de módulos)

| Variable                   | Tipo              | Default | Req. | Descripción                                                                                                                     | Ejemplo                                                                                      |
| -------------------------- | ----------------- | ------- | ---- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `SYSTEM_MODULES`           | `id=url[,id=url]` | vacío   | no   | Base de cada BFF **con su prefijo** `/api/<id>/v1`. Se consulta `<url>/health/ready`. `id` en `[a-z][a-z0-9-]*`, URL `http(s)`. | `SYSTEM_MODULES=auth=http://localhost:3001/api/auth/v1,crm=http://localhost:3003/api/crm/v1` |
| `SYSTEM_HEALTH_TIMEOUT_MS` | int 100–30000     | `2000`  | no   | Timeout por módulo.                                                                                                             | `SYSTEM_HEALTH_TIMEOUT_MS=2000`                                                              |

Formato inválido: `SYSTEM_MODULES debe tener el formato id=url[,id=url]`.

## 8. Auditoría

| Variable                       | Tipo        | Default  | Req. | Descripción                                                                                                                                           | Ejemplo                            |
| ------------------------------ | ----------- | -------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `AUDIT_PURGE_INTERVAL_MINUTES` | int 0–10080 | `360`    | no   | Cada cuántos minutos se purgan los eventos de auditoría anteriores a `audit.retentionDays` (0 = desactivada). Requiere la migración `20261213000000`. | `AUDIT_PURGE_INTERVAL_MINUTES=360` |
| `AUDIT_EXPORT_MAX_ROWS`        | int > 0     | `100000` | no   | Tope de filas del export CSV (`GET /audit-events/export.csv`).                                                                                        | `AUDIT_EXPORT_MAX_ROWS=100000`     |

## 8b. Ecosistema de auditoría (eventos, datos y logs)

Todo es opcional: **sin ninguna de estas variables** rige la auditoría propia de konnectere (eventos propios con
cadena hash) y todo funciona igual. Cada pieza se activa por configuración y su ausencia no rompe nada.

### Ingest y consulta

| Variable                   | Tipo                | Default | Descripción                                                                                                                                            |
| -------------------------- | ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `INGEST_MAX_BODY_KB`       | int 100–20480       | `2048`  | Tamaño máximo del cuerpo JSON. Los lotes del relay de cambios de datos superan el default de Express (100 KB).                                         |
| `AUDIT_CSV_MAX_ROWS`       | int 1–100000        | `10000` | Tope del CSV `GET /audit/events/export` (con `X-Truncated: true` si corta).                                                                            |
| `AUDIT_RECORD_HISTORY_MAX` | int 10–50000        | `5000`  | Versiones que se cargan para el historial y la comparación de un registro (se conservan las más recientes).                                            |
| `LOGS_URL_TEMPLATE`        | URL con `{traceId}` | vacío   | Enlace a logs (Grafana/Loki/Kibana). Vacío = sin enlace. Sin `{traceId}` se ignora con un aviso. Ej.: `https://logs.example.test/explore?q={traceId}`. |

### BFF que relayan datos (fuentes internas)

Los BFF se **descubren solos** por su ingest. Para poder **verificar** la cadena en el origen hay que configurarlos:

| Variable                       | Tipo              | Default | Descripción                                                                                                                                                         |
| ------------------------------ | ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUDIT_DATA_SOURCES`           | `id=url[,id=url]` | vacío   | URL base interna de `/internal/data-audit` de cada BFF. `id` = su `AUDIT_SOURCE_ID` (`crm-bff`). Ej.: `crm-bff=http://crm-bff:3003/api/crm/v1/internal/data-audit`. |
| `AUDIT_DATA_SOURCES_API_KEYS`  | `id:key[,id:key]` | vacío   | Clave M2M (en claro) con la que admin-bff llama a esos BFF. Es un secreto: va en el Secret.                                                                         |
| `AUDIT_DATA_SOURCE_TIMEOUT_MS` | int 100–60000     | `5000`  | Timeout del verify y del sondeo de estado.                                                                                                                          |

Del lado de cada BFF (variables de `bff-kit`, no de admin-bff): `DATA_AUDIT_ENABLED`, `AUDIT_SOURCE_ID`,
`DATA_AUDIT_RELAY_ENABLED`, `DATA_AUDIT_RELAY_URL=http://admin-bff:3002/api/admin/v1/internal/data-changes`,
`DATA_AUDIT_RELAY_API_KEY`, `AUDIT_EVENTS_ENABLED`, `AUDIT_EVENTS_INGEST_URL=http://admin-bff:3002/api/admin/v1/internal/audit-events`,
`AUDIT_EVENTS_API_KEY`. El `AUDIT_SOURCE_ID` debe coincidir con el id del servicio en `SERVICE_API_KEYS` de admin-bff.

### Auditoría de las tablas propias de admin-bff

| Variable                                                      | Tipo    | Default                    | Descripción                                                                                                                                            |
| ------------------------------------------------------------- | ------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATA_AUDIT_ENABLED`                                          | bool    | `true` fuera de producción | **En producción hay que activarla explícitamente** (`true`). Activa el contexto por request, los endpoints `/internal/data-audit/*` y el relay propio. |
| `AUDIT_SOURCE_ID`                                             | string  | `konnectere`               | Id de este BFF como fuente de datos.                                                                                                                   |
| `DATA_AUDIT_ANCHOR_INTERVAL_MS`                               | int ≥ 0 | `3600000` (1 h)            | Cada cuánto se ancla la cadena (`DataAuditService.anchor()`). `0` lo desactiva.                                                                        |
| `DATA_AUDIT_RELAY_INTERVAL_MS`, `DATA_AUDIT_RELAY_BATCH_SIZE` | int     | `5000`, `200`              | Cadencia y tamaño de lote del relay propio (de bff-kit).                                                                                               |

El relay y el destino de eventos de admin-bff son **internos** (misma base): copian `data_audit_log` a `data_change` y
escriben los eventos de `bff-kit` (p. ej. `PERMISSION_DENIED`) directo en la cadena. `DATA_AUDIT_RELAY_URL` y
`AUDIT_EVENTS_*` se ignoran en este BFF. La migración `20261214000100_data_audit` se generó con
`knx-audit migration --tables setting` y los campos de `knx-audit fields` están en `Setting` de `schema.prisma`. Para
auditar otra tabla propia: `knx-audit migration --tables setting,otra --no-base` + los campos en su modelo.

### guardian (fuente externa opcional)

| Variable                       | Tipo             | Default | Descripción                                                                                           |
| ------------------------------ | ---------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `AUDIT_EXTERNAL_SOURCES`       | lista            | vacío   | `guardian` para sumarlo. Vacío = sin guardian (default). Un valor desconocido se ignora con un aviso. |
| `GUARDIAN_ISSUER`              | URL              | —       | Base de guardian (sin `/` final), p. ej. `https://auth.example.test`.                                 |
| `GUARDIAN_TENANT_ID`           | string           | —       | Tenant cuyo `audit` y `data-audit` se leen.                                                           |
| `GUARDIAN_CLIENT_ID`           | string           | —       | Client credentials de guardian.                                                                       |
| `GUARDIAN_CLIENT_SECRET`       | string (secreto) | —       | Va en el Secret.                                                                                      |
| `GUARDIAN_SCOPE`               | string           | vacío   | Scope(s) opcionales del token (separados por espacio).                                                |
| `GUARDIAN_TIMEOUT_MS`          | int 100–60000    | `5000`  | Timeout por llamada (token incluido).                                                                 |
| `GUARDIAN_BREAKER_FAILURES`    | int 1–100        | `3`     | Fallos consecutivos que abren el circuito.                                                            |
| `GUARDIAN_BREAKER_COOLDOWN_MS` | int 1000–3600000 | `30000` | Cuánto permanece abierto antes de reintentar. Con el circuito abierto no se llama a guardian.         |

Si `AUDIT_EXTERNAL_SOURCES=guardian` pero falta alguna de `GUARDIAN_ISSUER`, `GUARDIAN_TENANT_ID`,
`GUARDIAN_CLIENT_ID` o `GUARDIAN_CLIENT_SECRET`, guardian queda **desactivado** (`disabled`) y se loguea un aviso al
arrancar. Un valor en blanco (`VAR=`) equivale a no definido.

### Permisos nuevos (documentación; el seed de auth-bff se actualiza en otra fase)

| Permiso                 | Qué permite                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `admin:audit.read`      | Fuentes, eventos, detalle, trazas, export y config (ya existía).                                 |
| `admin:audit.verify`    | `POST /audit/verify`.                                                                            |
| `admin:data-audit.read` | Cambios de datos, historial y comparación de registros, y los `dataChanges` de eventos y trazas. |

## 9. Ejemplo de entorno de desarrollo (sin credenciales reales)

```env
NODE_ENV=development
PORT=3002
DATABASE_URL=postgresql://<usuario>:<clave>@localhost:5432/konnectere_admin
SESSION_STRATEGY=redis
REDIS_URL=redis://localhost:6379
SERVICE_API_KEYS=crm:<SHA256_HEX_64>
IDENTITY_ADMIN_ADAPTER=konnectere-auth
AUTH_INTERNAL_URL=http://localhost:3001/api/auth/v1/internal
AUTH_SERVICE_API_KEY=<CLAVE_DE_SERVICIO>
SYSTEM_MODULES=auth=http://localhost:3001/api/auth/v1,crm=http://localhost:3003/api/crm/v1
```

## 10. Adaptadores y puntos de extensión

| Punto                      | Cómo se elige                                                                                                                     | Estado                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **Identidad (IdP)**        | `IDENTITY_ADMIN_ADAPTER`: `konnectere-auth` (default) o `keycloak`.                                                               | Implementados los dos.       |
| **Auditoría propia**       | Siempre local (`audit_event`). Las mutaciones de admin se registran con `@Audit`.                                                 | Implementado.                |
| **Auditoría de otros BFF** | Entran por `POST /internal/audit-events` (M2M, idempotente). `konnectere-crm-bff` la llama con su adaptador `AUDIT_ADAPTER=http`. | Implementado en el receptor. |
| **Notifier / correo**      | No aplica a admin: el envío de reset e invitaciones lo hace auth-bff.                                                             | —                            |
| **FCM**                    | No aplica a este BFF.                                                                                                             | —                            |

## 11. Build args de la imagen

| Build arg      | Default   | Descripción                                                                                                                                                                             |
| -------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_VERSION` | `24`      | Imagen base.                                                                                                                                                                            |
| `PNPM_VERSION` | `12.29.0` | pnpm del build.                                                                                                                                                                         |
| `MODULE_ID`    | `admin`   | Usado por el `HEALTHCHECK` (`/api/<MODULE_ID>/v1/health`).                                                                                                                              |
| `WITH_FCM`     | `false`   | Instala las dependencias opcionales (hoy solo las de OpenTelemetry).                                                                                                                    |
| `WITH_OTEL`    | `false`   | Incluye `@opentelemetry/*` para poder arrancar con `OTEL_ENABLED=true` ([observabilidad](https://github.com/konnectere/konnectere-platform/blob/develop/docs/guide/observabilidad.md)). |

Token para dependencias privadas: `NPM_TOKEN` como secret de build. No queda en la imagen.
