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

| Build arg      | Default   | Descripción                                                |
| -------------- | --------- | ---------------------------------------------------------- |
| `NODE_VERSION` | `24`      | Imagen base.                                               |
| `PNPM_VERSION` | `12.29.0` | pnpm del build.                                            |
| `MODULE_ID`    | `admin`   | Usado por el `HEALTHCHECK` (`/api/<MODULE_ID>/v1/health`). |
| `WITH_FCM`     | `false`   | Sin efecto en este BFF.                                    |

Token para dependencias privadas: `NPM_TOKEN` como secret de build. No queda en la imagen.
