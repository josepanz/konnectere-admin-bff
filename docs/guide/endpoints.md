# Endpoints de konnectere-admin-bff

Referencia de **todos** los endpoints HTTP, extraída de los controllers (`src/identity/identity.controllers.ts`,
`src/audit/audit.controller.ts`, `src/audit/audit-center.controller.ts`, `src/settings/settings.controller.ts`, `src/system/system.controller.ts`,
`src/health/health.controller.ts`). Total: **36 endpoints**: 24 de identidad (usuarios, roles, permisos y capacidades),
3 de auditoría (2 de usuario y 1 M2M), 6 de settings (5 de usuario y 1 M2M), 1 de sistema y 2 de health. Los
endpoints 37 a 49 son el ecosistema de auditoría (eventos, datos y logs; ver la sección "Auditoría: eventos, datos y
logs"): 37 a 46 de usuario, 47 y 48 M2M y 49 interno de `bff-kit`.

## Convenciones comunes

| Tema       | Regla (según el código)                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prefijo    | `/api/admin/v1` (`GLOBAL_PREFIX` en `src/bootstrap.ts`).                                                                                                                                                                                                                                                                                                                                                   |
| Errores    | `application/problem+json` (RFC 9457) vía `ProblemDetailsFilter`. Validación Zod: **400** con `errors`.                                                                                                                                                                                                                                                                                                    |
| Sesión     | Cookie `knx_sid` (httpOnly). Este BFF **no emite** la sesión: la lee del mismo store Redis (o de la cookie JWE con las mismas claves) que escribe `konnectere-auth-bff`.                                                                                                                                                                                                                                   |
| Permisos   | `@RequirePermissions(...)` del `PermissionsGuard` de bff-kit. Modo **any**: basta un permiso de la lista. `platform:admin` satisface cualquiera. Sin permiso: **403** `Permisos insuficientes`.                                                                                                                                                                                                            |
| CSRF       | Métodos no seguros (`POST`, `PUT`, `PATCH`, `DELETE`) con sesión exigen un origen permitido (`Origin` del propio host o de `ALLOWED_ORIGINS`/`APP_BASE_URL`, o `Sec-Fetch-Site: same-origin`; si no, **403** `Origen de la solicitud no permitido`) y `X-CSRF-Token` igual a la cookie CSRF (`__Host-knx_csrf` con `COOKIE_SECURE=true`, `knx_csrf` en http local). Sin él: **403** `Token CSRF inválido`. |
| Auditoría  | Toda mutación de `UserAuth` con `@Audit(accion, tipo)` queda en `audit_event` **en éxito y en fallo**, con el actor de la sesión, `requestId` y el cuerpo redactado (claves tipo `password`, `token`, `secret`, `cookie`, `api-key` se reemplazan por `[redacted]`). Si la auditoría falla, la operación **no** se revierte.                                                                               |
| M2M        | `X-Api-Key` (`ServiceAuthGuard`) en `/internal/*`. Sin key: **401** `API key requerida`; inválida: **401** `API key inválida`. Sin CSRF y sin rate limit.                                                                                                                                                                                                                                                  |
| Rate limit | Por IP: `RATE_LIMIT_MAX` por `RATE_LIMIT_TTL_SECONDS` (300 / 60 s por defecto). `/internal/*` y `/health` no tienen límite. Exceso: **429**.                                                                                                                                                                                                                                                               |
| Versión    | `X-Service-Version` en todas las respuestas.                                                                                                                                                                                                                                                                                                                                                               |
| Paginación | Cursor opaco (`nextCursor`). En identidad el cursor lo emite el adaptador (auth-bff o Keycloak); en auditoría y settings es un UUIDv7.                                                                                                                                                                                                                                                                     |

Permisos usados en este BFF (`modulo:recurso.accion`): `admin:users.read|write`, `admin:roles.read|write`,
`admin:permissions.read|write`, `admin:audit.read`, `admin:audit.verify`, `admin:data-audit.read`, `admin:settings.read|write`, `admin:system.read`.

> Ejemplos con valores ficticios (`example.test`, UUID de ejemplo). `<SID>`, `<CSRF>` y `<API_KEY>` son placeholders.

```bash
export ADMIN=http://localhost:3002/api/admin/v1
export SID='<SID>'          # cookie knx_sid (la emite auth-bff)
export CSRF='<CSRF>'        # cookie knx_csrf (__Host-knx_csrf con COOKIE_SECURE=true) = header X-CSRF-Token
export ORIGIN=http://localhost:5173 # APP_BASE_URL: las escrituras con sesión mandan Origin
export API_KEY='<API_KEY>'  # clave M2M de este consumidor (su hash va en SERVICE_API_KEYS de admin-bff)
```

## Índice

**Capacidades e identidad (`admin:users|roles|permissions`)**

1. [GET /capabilities](#1-get-apiadminv1capabilities)
2. [GET /users](#2-get-apiadminv1users)
3. [GET /users/:id](#3-get-apiadminv1usersid)
4. [GET /users/:id/events](#4-get-apiadminv1usersidevents)
5. [POST /users](#5-post-apiadminv1users)
6. [PATCH /users/:id](#6-patch-apiadminv1usersid)
7. [POST /users/:id/enable](#7-post-apiadminv1usersidenable)
8. [POST /users/:id/disable](#8-post-apiadminv1usersiddisable)
9. [POST /users/:id/unlock](#9-post-apiadminv1usersidunlock)
10. [POST /users/:id/force-reset](#10-post-apiadminv1usersidforce-reset)
11. [POST /users/:id/sessions/revoke](#11-post-apiadminv1usersidsessionsrevoke)
12. [DELETE /users/:id/identities/:identityId](#12-delete-apiadminv1usersididentitiesidentityid)
13. [PUT /users/:id/roles/:roleId](#13-put-apiadminv1usersidrolesroleid)
14. [DELETE /users/:id/roles/:roleId](#14-delete-apiadminv1usersidrolesroleid)
15. [GET /roles](#15-get-apiadminv1roles)
16. [GET /roles/:id](#16-get-apiadminv1rolesid)
17. [POST /roles](#17-post-apiadminv1roles)
18. [PATCH /roles/:id](#18-patch-apiadminv1rolesid)
19. [DELETE /roles/:id](#19-delete-apiadminv1rolesid)
20. [PUT /roles/:id/permissions](#20-put-apiadminv1rolesidpermissions)
21. [GET /permissions](#21-get-apiadminv1permissions)
22. [POST /permissions](#22-post-apiadminv1permissions)
23. [PATCH /permissions/:id](#23-patch-apiadminv1permissionsid)
24. [DELETE /permissions/:id](#24-delete-apiadminv1permissionsid)

**Auditoría (anteriores; 25 y 26 deprecados)** 25. [GET /audit-events](#25-get-apiadminv1audit-events) 26. [GET /audit-events/export.csv](#26-get-apiadminv1audit-eventsexportcsv) 27. [POST /internal/audit-events (M2M)](#27-post-apiadminv1internalaudit-events-m2m)

**Auditoría: ecosistema** 37. GET /audit/sources 38. GET /audit/events 39. GET /audit/events/:source/:id 40. GET /audit/events/export 41. GET /audit/data-changes 42. GET /audit/records/:source/:table/:recordId/history 43. GET /audit/records/.../compare 44. GET /audit/traces/:traceId 45. POST /audit/verify 46. GET /audit/config 47. POST /internal/audit-events (lote) 48. POST /internal/data-changes 49. /internal/data-audit/\*

**Settings** 28. [GET /settings](#28-get-apiadminv1settings) 29. [GET /settings/:key](#29-get-apiadminv1settingskey) 30. [PUT /settings/:key](#30-put-apiadminv1settingskey) 31. [DELETE /settings/:key](#31-delete-apiadminv1settingskey) 32. [GET /settings/:key/history](#32-get-apiadminv1settingskeyhistory) 33. [GET /internal/settings (M2M)](#33-get-apiadminv1internalsettings-m2m)

**Sistema y health** 34. [GET /system/modules](#34-get-apiadminv1systemmodules) 35. [GET /health](#35-get-apiadminv1health) 36. [GET /health/ready](#36-get-apiadminv1healthready)

---

## Capacidades e identidad

Las operaciones de identidad se delegan en el adaptador activo (`IDENTITY_ADMIN_ADAPTER`): `konnectere-auth` (API interna de auth-bff) o `keycloak` (Admin REST). Una operación que el adaptador no soporta responde **501** `NotImplementedException` con el motivo en `detail`. `GET /capabilities` indica qué operaciones están disponibles.

### 1. GET /api/admin/v1/capabilities

- **Auth:** sesión. **Permiso:** cualquiera de `admin:users.read`, `admin:roles.read`, `admin:permissions.read`.
- **Respuesta:** `200 { adapter, operations }`. `operations` tiene 14 claves booleanas: `users.list`, `users.create`, `users.update`, `users.status`, `users.unlock`, `users.force-reset`, `users.revoke-sessions`, `users.identities`, `users.identities.unlink-native`, `users.roles`, `users.events`, `roles.crud`, `roles.permissions`, `permissions.crud`.
- **Nota:** el adaptador `keycloak` declara todas en `true`, aunque desvincular la identidad nativa responde 501 (ver `troubleshooting.md`).

```bash
curl -s "$ADMIN/capabilities" -b "knx_sid=$SID"
```

```json
{
  "adapter": "konnectere-auth",
  "operations": {
    "users.list": true,
    "users.create": true,
    "users.update": true,
    "users.status": true,
    "users.unlock": true,
    "users.force-reset": true,
    "users.revoke-sessions": true,
    "users.identities": true,
    "users.identities.unlink-native": true,
    "users.roles": true,
    "users.events": true,
    "roles.crud": true,
    "roles.permissions": true,
    "permissions.crud": true
  }
}
```

### 2. GET /api/admin/v1/users

- **Permiso:** `admin:users.read`.

| Query    | Tipo   | Req.    | Validación                                                |
| -------- | ------ | ------- | --------------------------------------------------------- |
| `q`      | string | no      | 1–100, se recorta. Búsqueda por email, username o nombre. |
| `status` | enum   | no      | `ACTIVE` \| `DISABLED`.                                   |
| `limit`  | number | no (20) | 1–100.                                                    |
| `cursor` | string | no      | ≤ 128, opaco (lo devuelve `nextCursor`).                  |

- **Respuesta:** `200 Page<UserSummary>` = `{ items, nextCursor }`. **400** si la query no valida.

```bash
curl -s "$ADMIN/users?q=ana&status=ACTIVE&limit=2" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d",
      "email": "ana.perez@example.test",
      "username": "ana.perez",
      "displayName": "Ana Pérez",
      "status": "ACTIVE",
      "lockedUntil": null,
      "createdAt": "2026-11-02T13:10:44.120Z",
      "providers": ["local"],
      "roles": [{ "id": "0195e100-0000-7000-8000-000000000010", "name": "crm-vendedor" }]
    }
  ],
  "nextCursor": null
}
```

### 3. GET /api/admin/v1/users/:id

- **Permiso:** `admin:users.read`. **Path:** `id` (1–128, `[A-Za-z0-9._:-]`).
- **Respuesta:** `200 UserDetail` (incluye `identities`, `permissions` efectivos, `hasPassword`, `failedAttempts`). **404** si no existe (lo informa el adaptador).

```bash
curl -s "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d" -b "knx_sid=$SID"
```

```json
{
  "id": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d",
  "email": "ana.perez@example.test",
  "username": "ana.perez",
  "displayName": "Ana Pérez",
  "status": "ACTIVE",
  "providers": ["local"],
  "roles": [{ "id": "0195e100-0000-7000-8000-000000000010", "name": "crm-vendedor" }],
  "permissions": ["crm:contacts.read", "crm:contacts.write"],
  "hasPassword": true,
  "failedAttempts": 0,
  "lockedUntil": null,
  "identities": [],
  "createdAt": "2026-11-02T13:10:44.120Z",
  "updatedAt": "2026-12-01T09:00:00.000Z"
}
```

### 4. GET /api/admin/v1/users/:id/events

- **Permiso:** `admin:users.read`.

| Query    | Tipo   | Req.    | Validación |
| -------- | ------ | ------- | ---------- |
| `limit`  | number | no (20) | 1–100.     |
| `cursor` | string | no      | ≤ 128.     |

- **Respuesta:** `200 Page<UserEvent>` (eventos de autenticación del usuario: `id`, `type`, `provider`, `method`, `ip`, `userAgent`, `createdAt`). Se obtienen del adaptador (`/login-events` en `konnectere-auth`).

```bash
curl -s "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/events?limit=5" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195f4a0-1111-7aaa-8bbb-000000000002",
      "type": "LOGIN",
      "provider": "local",
      "method": "local",
      "ip": "203.0.113.10",
      "userAgent": "Mozilla/5.0",
      "createdAt": "2026-12-12T14:03:11.512Z"
    }
  ],
  "nextCursor": null
}
```

### 5. POST /api/admin/v1/users

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.create` (`user`).
- **Body:**

| Campo         | Tipo     | Req.        | Validación                                         |
| ------------- | -------- | ----------- | -------------------------------------------------- |
| `email`       | string   | condicional | Email válido ≤ 254. Requerido si `invite: true`.   |
| `username`    | string   | condicional | 3–64, `[A-Za-z0-9._-]`. Requerido si no hay email. |
| `displayName` | string   | no          | 1–128.                                             |
| `password`    | string   | no          | 1–256. No junto con `invite`.                      |
| `invite`      | boolean  | no (false)  | Envía enlace de un solo uso (requiere `email`).    |
| `roleIds`     | string[] | no ([])     | ≤ 50, cada uno `idParam`.                          |

- **Reglas:** email **o** username; `password` **xor** `invite: true`; la invitación requiere email.
- **Respuesta:** `201` (salida del adaptador: `{ user, invitation }`). **400** reglas; **409** duplicado; **422** política de contraseña o referencia inexistente (según adaptador).

```bash
curl -s -X POST "$ADMIN/users" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d '{"email":"nuevo.usuario@example.test","displayName":"Nuevo Usuario","invite":true,"roleIds":["0195e100-0000-7000-8000-000000000010"]}'
```

```json
{
  "user": {
    "id": "0195f600-0000-7000-8000-00000000000a",
    "email": "nuevo.usuario@example.test",
    "displayName": "Nuevo Usuario",
    "status": "ACTIVE",
    "providers": [],
    "roles": [{ "id": "0195e100-0000-7000-8000-000000000010", "name": "crm-vendedor" }]
  },
  "invitation": { "sent": true, "expiresAt": "2026-12-12T15:30:00.000Z" }
}
```

### 6. PATCH /api/admin/v1/users/:id

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.update`.
- **Body:** al menos uno de `email` (email o `null`), `username` (3–64 o `null`), `displayName` (1–128 o `null`). Vacío → **400** `sin cambios`.
- **Respuesta:** `200 UserDetail`.

```bash
curl -s -X PATCH "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -d '{"displayName":"Ana P. Rodríguez"}'
```

```json
{
  "id": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d",
  "email": "ana.perez@example.test",
  "username": "ana.perez",
  "displayName": "Ana P. Rodríguez",
  "status": "ACTIVE",
  "providers": ["local"],
  "roles": [],
  "permissions": [],
  "hasPassword": true,
  "failedAttempts": 0,
  "lockedUntil": null,
  "identities": [],
  "createdAt": "2026-11-02T13:10:44.120Z",
  "updatedAt": "2026-12-12T15:05:00.000Z"
}
```

### 7. POST /api/admin/v1/users/:id/enable

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.enable`.
- **Respuesta:** `204`.

```bash
curl -i -X POST "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/enable" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

### 8. POST /api/admin/v1/users/:id/disable

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.disable`.
- **Respuesta:** `200 { sessionsRevoked }`. Con `keycloak` el valor es `null`. Con `konnectere-auth` y `SESSION_STRATEGY=redis` es el número de sesiones revocadas.

```bash
curl -s -X POST "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/disable" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```json
{ "sessionsRevoked": 2 }
```

### 9. POST /api/admin/v1/users/:id/unlock

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.unlock`.
- **Respuesta:** `204`. Limpia intentos fallidos y bloqueo (con `keycloak`, borra el estado de brute-force).

```bash
curl -i -X POST "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/unlock" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

### 10. POST /api/admin/v1/users/:id/force-reset

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.force-reset`.
- **Body (opcional):** `{ "revokeSessions": boolean (default true) }`.
- **Respuesta:** `200 { expiresAt, sessionsRevoked }`. Con `keycloak` `expiresAt` es `null` y se dispara la acción `UPDATE_PASSWORD` por correo del propio IdP. **422** si el usuario no tiene email (keycloak).

```bash
curl -s -X POST "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/force-reset" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -d '{"revokeSessions":true}'
```

```json
{ "expiresAt": "2026-12-12T15:40:00.000Z", "sessionsRevoked": 1 }
```

### 11. POST /api/admin/v1/users/:id/sessions/revoke

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.revoke-sessions`.
- **Respuesta:** `200 { revoked }`. **409** con `SESSION_STRATEGY=jwt` en auth-bff (no hay revocación server-side).

```bash
curl -s -X POST "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/sessions/revoke" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```json
{ "revoked": 2 }
```

### 12. DELETE /api/admin/v1/users/:id/identities/:identityId

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.identity-unlink`.
- **Respuesta:** `204`. Con `keycloak`, desvincular la identidad nativa responde **501**.

```bash
curl -i -X DELETE "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/identities/0195f700-0000-7000-8000-0000000000b1" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

### 13. PUT /api/admin/v1/users/:id/roles/:roleId

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.role-assign`.
- **Respuesta:** `204`. Idempotente.

```bash
curl -i -X PUT "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/roles/0195e100-0000-7000-8000-000000000010" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

### 14. DELETE /api/admin/v1/users/:id/roles/:roleId

- **Permiso:** `admin:users.write`. **CSRF:** sí. **Auditoría:** `users.role-remove`.
- **Respuesta:** `204`. Idempotente.

```bash
curl -i -X DELETE "$ADMIN/users/0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d/roles/0195e100-0000-7000-8000-000000000010" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

### 15. GET /api/admin/v1/roles

- **Permiso:** `admin:roles.read`.
- **Respuesta:** `200 { items: Role[] }`. `Role`: `id`, `name`, `description`, `permissions`, `userCount`.

```bash
curl -s "$ADMIN/roles" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195e100-0000-7000-8000-000000000010",
      "name": "crm-vendedor",
      "description": "Vendedor CRM",
      "permissions": [
        { "id": "0195e200-0000-7000-8000-000000000020", "name": "crm:contacts.read" }
      ],
      "userCount": 4
    }
  ]
}
```

### 16. GET /api/admin/v1/roles/:id

- **Permiso:** `admin:roles.read`. **Respuesta:** `200 Role`. **404** si no existe.

```bash
curl -s "$ADMIN/roles/0195e100-0000-7000-8000-000000000010" -b "knx_sid=$SID"
```

```json
{
  "id": "0195e100-0000-7000-8000-000000000010",
  "name": "crm-vendedor",
  "description": "Vendedor CRM",
  "permissions": [],
  "userCount": 4
}
```

### 17. POST /api/admin/v1/roles

- **Permiso:** `admin:roles.write`. **CSRF:** sí. **Auditoría:** `roles.create`.
- **Body:**

| Campo           | Tipo     | Req.    | Validación                            |
| --------------- | -------- | ------- | ------------------------------------- |
| `name`          | string   | sí      | 2–64, `^[A-Za-z0-9][A-Za-z0-9._-]*$`. |
| `description`   | string   | no      | 1–256.                                |
| `permissionIds` | string[] | no ([]) | ≤ 500, `idParam`.                     |

- **Respuesta:** `201 Role`. **409** duplicado.

```bash
curl -s -X POST "$ADMIN/roles" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d '{"name":"crm-supervisor","description":"Supervisa pipelines","permissionIds":["0195e200-0000-7000-8000-000000000020"]}'
```

```json
{
  "id": "0195e100-0000-7000-8000-000000000011",
  "name": "crm-supervisor",
  "description": "Supervisa pipelines",
  "permissions": [{ "id": "0195e200-0000-7000-8000-000000000020", "name": "crm:contacts.read" }],
  "userCount": 0
}
```

### 18. PATCH /api/admin/v1/roles/:id

- **Permiso:** `admin:roles.write`. **CSRF:** sí. **Auditoría:** `roles.update`.
- **Body:** al menos uno: `name` (mismas reglas), `description` (1–256 o `null`).
- **Respuesta:** `200 Role`. **400** `sin cambios`.

```bash
curl -s -X PATCH "$ADMIN/roles/0195e100-0000-7000-8000-000000000011" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -d '{"description":null}'
```

```json
{
  "id": "0195e100-0000-7000-8000-000000000011",
  "name": "crm-supervisor",
  "description": null,
  "permissions": [],
  "userCount": 0
}
```

### 19. DELETE /api/admin/v1/roles/:id

- **Permiso:** `admin:roles.write`. **CSRF:** sí. **Auditoría:** `roles.delete`.
- **Respuesta:** `204`.

```bash
curl -i -X DELETE "$ADMIN/roles/0195e100-0000-7000-8000-000000000011" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

### 20. PUT /api/admin/v1/roles/:id/permissions

- **Permiso:** `admin:roles.write`. **CSRF:** sí. **Auditoría:** `roles.permissions-set`.
- **Body:** `{ "permissionIds": string[] }` (≤ 500, `idParam`). **Reemplaza** el conjunto completo.
- **Respuesta:** `200 Role`.

```bash
curl -s -X PUT "$ADMIN/roles/0195e100-0000-7000-8000-000000000010/permissions" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -d '{"permissionIds":["0195e200-0000-7000-8000-000000000020"]}'
```

```json
{
  "id": "0195e100-0000-7000-8000-000000000010",
  "name": "crm-vendedor",
  "description": "Vendedor CRM",
  "permissions": [{ "id": "0195e200-0000-7000-8000-000000000020", "name": "crm:contacts.read" }],
  "userCount": 4
}
```

### 21. GET /api/admin/v1/permissions

- **Permiso:** `admin:permissions.read`. **Respuesta:** `200 { items: Permission[] }`.

```bash
curl -s "$ADMIN/permissions" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195e200-0000-7000-8000-000000000020",
      "name": "crm:contacts.read",
      "description": null
    }
  ]
}
```

### 22. POST /api/admin/v1/permissions

- **Permiso:** `admin:permissions.write`. **CSRF:** sí. **Auditoría:** `permissions.create`.
- **Body:** `name` (≤ 128, `modulo:recurso.accion` o `platform:admin`, validado con `isPermission`), `description` (1–256, opcional).
- **Respuesta:** `201 Permission`. **400** formato inválido. **409** duplicado.

```bash
curl -s -X POST "$ADMIN/permissions" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d '{"name":"crm:pipelines.write","description":"Editar pipelines"}'
```

```json
{
  "id": "0195e200-0000-7000-8000-000000000030",
  "name": "crm:pipelines.write",
  "description": "Editar pipelines"
}
```

### 23. PATCH /api/admin/v1/permissions/:id

- **Permiso:** `admin:permissions.write`. **CSRF:** sí. **Auditoría:** `permissions.update`.
- **Body:** al menos uno: `name` (mismo formato), `description` (1–256 o `null`).
- **Respuesta:** `200 Permission`.

```bash
curl -s -X PATCH "$ADMIN/permissions/0195e200-0000-7000-8000-000000000030" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -d '{"description":"Editar pipelines y etapas"}'
```

```json
{
  "id": "0195e200-0000-7000-8000-000000000030",
  "name": "crm:pipelines.write",
  "description": "Editar pipelines y etapas"
}
```

### 24. DELETE /api/admin/v1/permissions/:id

- **Permiso:** `admin:permissions.write`. **CSRF:** sí. **Auditoría:** `permissions.delete`.
- **Respuesta:** `204`.

```bash
curl -i -X DELETE "$ADMIN/permissions/0195e200-0000-7000-8000-000000000030" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```http
HTTP/1.1 204 No Content
```

---

## Auditoría

### 25. GET /api/admin/v1/audit-events (deprecado)

> Deprecado: usar `GET /audit/events` (endpoint 38). Se mantiene hasta la próxima major.

- **Permiso:** `admin:audit.read`.

| Query     | Tipo   | Req.    | Validación                                         |
| --------- | ------ | ------- | -------------------------------------------------- |
| `actor`   | string | no      | ≤ 128. Id del usuario que actuó.                   |
| `module`  | string | no      | ≤ 32. Ej.: `admin`, `crm`, `content`.              |
| `action`  | string | no      | ≤ 100. Ej.: `users.disable`, `crm.contact.delete`. |
| `outcome` | enum   | no      | `success` \| `failure`.                            |
| `from`    | fecha  | no      | ISO 8601.                                          |
| `to`      | fecha  | no      | ISO 8601.                                          |
| `limit`   | number | no (50) | 1–200.                                             |
| `cursor`  | UUID   | no      | Cursor de página (UUIDv7, ordenable por tiempo).   |

- **Respuesta:** `200 { items, nextCursor }`. Cada item: `id`, `occurredAt`, `receivedAt`, `actor {userId, provider}`, `action`, `resource {type, id}`, `module`, `outcome`, `metadata`, `requestId`, `source`.

```bash
curl -s "$ADMIN/audit-events?module=admin&outcome=failure&limit=2" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195f900-0000-7000-8000-0000000000d1",
      "occurredAt": "2026-12-12T14:20:01.000Z",
      "receivedAt": "2026-12-12T14:20:01.012Z",
      "actor": { "userId": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d", "provider": "local" },
      "action": "users.disable",
      "resource": { "type": "user", "id": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d" },
      "module": "admin",
      "outcome": "failure",
      "metadata": {
        "params": { "id": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d" },
        "error": "Usuario no encontrado"
      },
      "requestId": "req-4b1d0e22",
      "source": "admin-bff"
    }
  ],
  "nextCursor": null
}
```

### 26. GET /api/admin/v1/audit-events/export.csv

- **Permiso:** `admin:audit.read`. **Auditoría:** `audit.export` (registra filas exportadas y filtro).
- **Query:** mismos filtros que el listado, sin `limit` ni `cursor`.
- **Respuesta:** `200` `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="audit-events-YYYY-MM-DD.csv"`, `Cache-Control: no-store`, BOM UTF-8 y `\r\n`. Streaming con tope `AUDIT_EXPORT_MAX_ROWS` (100000 por defecto).
- **Columnas:** `id,occurredAt,actorUserId,actorProvider,action,resourceType,resourceId,module,outcome,requestId,source,metadata`.
- **Seguridad del CSV:** las celdas que empiezan con `= + - @` o tab/CR se prefijan con `'` (neutraliza fórmulas) y se escapan según RFC 4180.

```bash
curl -s -OJ "$ADMIN/audit-events/export.csv?module=crm&from=2026-12-01T00:00:00Z" -b "knx_sid=$SID"
```

```csv
id,occurredAt,actorUserId,actorProvider,action,resourceType,resourceId,module,outcome,requestId,source,metadata
0195f900-0000-7000-8000-0000000000d2,2026-12-12T14:25:00.000Z,0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d,local,crm.contact.delete,contact,0195f910-0000-7000-8000-0000000000e1,crm,success,req-77aa10bc,crm-bff,
```

### 27. POST /api/admin/v1/internal/audit-events (M2M, un evento)

> También acepta el lote `{ source, events }` (endpoint 47). Los eventos de este formato entran en la cadena hash con el código derivado de `action` (`contacts.delete` → `CONTACTS_DELETE`).

- **Auth:** `X-Api-Key` (`ServiceAuthGuard`). Sin sesión, sin CSRF, sin rate limit.
- **Headers:** `X-Api-Key` (obligatorio); `Idempotency-Key` (obligatorio, 8–128, `[A-Za-z0-9._:-]`).
- **Body:**

| Campo            | Tipo                | Req. | Validación                                                                                            |
| ---------------- | ------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| `actor.userId`   | string              | sí   | 1–128.                                                                                                |
| `actor.provider` | string              | sí   | 1–64.                                                                                                 |
| `action`         | string              | sí   | ≤ 100, formato `recurso.accion` (`^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$`).                               |
| `resource.type`  | string              | sí   | 1–64.                                                                                                 |
| `resource.id`    | string              | no   | 1–128.                                                                                                |
| `module`         | string              | sí   | ≤ 32, `^[a-z][a-z0-9-]*$`.                                                                            |
| `outcome`        | enum                | sí   | `success` \| `failure`.                                                                               |
| `metadata`       | objeto              | no   | Máximo 8 KB serializado. Claves sensibles redactadas. Profundidad máx. 6 y 100 elementos por arreglo. |
| `requestId`      | string              | no   | 1–128.                                                                                                |
| `occurredAt`     | ISO 8601 con offset | sí   | Si es más de 5 minutos futuro, se reemplaza por la hora de recepción.                                 |

- **Idempotencia:** la clave se guarda como `<service-id>:<Idempotency-Key>`. Mismo cuerpo → `200 duplicate: true`. Cuerpo distinto → **409**.
- **Respuestas:** `201 { id, duplicate: false }`; `200 { id, duplicate: true }`; `400` sin `Idempotency-Key` o cuerpo inválido; `401` clave M2M; `409` clave reutilizada con otro cuerpo.

```bash
curl -s -X POST "$ADMIN/internal/audit-events" \
  -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: crm-evt-000000000001' -H 'Content-Type: application/json' \
  -d '{"actor":{"userId":"0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d","provider":"local"},"action":"contacts.delete","resource":{"type":"contact","id":"0195f910-0000-7000-8000-0000000000e1"},"module":"crm","outcome":"success","metadata":{"password":"no-se-guarda","reason":"duplicado"},"requestId":"req-77aa10bc","occurredAt":"2026-12-12T14:25:00.000Z"}'
```

```json
{ "id": "0195f900-0000-7000-8000-0000000000d3", "duplicate": false }
```

---

## Auditoría: eventos, datos y logs (ecosistema)

Contrato HTTP completo para la UI de auditoría y el ingest M2M del resto de los BFF. Modelo en tres capas: **eventos**
(qué pasó), **cambios de datos** (antes/después por registro) y **logs** (correlación por `traceId`). Las fuentes son
`konnectere` (este BFF), cada BFF que relaya (`crm-bff`, `auth-bff`, ...) y, opcionalmente, `guardian`
([guardian](https://github.com/josepanz/guardian), ver [guardian.md](./guardian.md)).

Convenciones de esta sección:

- **Permisos nuevos:** `admin:audit.read` (ya existía), `admin:audit.verify` y `admin:data-audit.read`. Las dos últimas
  **no** están en el seed de auth-bff todavía (es otra fase): hasta entonces sólo `platform:admin` las satisface.
- **Idioma:** `lang=es|en` en todos los GET que devuelven eventos; por defecto `Accept-Language`, si no `es`. `name` y
  `description` salen del catálogo de códigos en el servidor (nunca texto libre).
- **Paginación:** `{ items, nextCursor|null }`, con `limit` 1–100 (50 por defecto).
- **Campos (`FieldDiff`):** `kind` es `added` (sin `before`), `removed` (sin `after`), `changed` o `redacted`
  (nunca lleva `before` ni `after`). Un `null` presente es un valor real. `insert` informa todos los campos como
  `added`; `delete`, todos como `removed`. `version` es la versión resultante (el insert es 1).
- **Fuente desconocida o `disabled`:** 404. **Fuente externa caída:** 503 `application/problem+json` con
  `type` `https://konnectere.dev/problems/audit-source-unavailable`. Una fuente interna `down` (BFF que no responde
  al verify) no impide leer su copia local.
- **Sin `source`**, los listados abarcan las fuentes internas; para guardian se pide `source=guardian`.

### 37. GET /api/admin/v1/audit/sources

- **Permiso:** `admin:audit.read`.
- **Respuesta:** `200` arreglo de `{ id, kind: 'internal'|'external', status: 'up'|'down'|'disabled', lastSeenAt?, capabilities }`.
  `capabilities` (`events`, `data`, `verify`) es exacta: cada fuente declara sólo lo que tiene. `konnectere`:
  `events` y `verify` (más `data` si ya tiene cambios de datos propios); un BFF: `events` si envió eventos, `data` si
  envió cambios o está en `AUDIT_DATA_SOURCES`, `verify` sólo si está en `AUDIT_DATA_SOURCES`; `guardian`: las tres, o
  `disabled` con `[]` si no está configurado. Los BFF se descubren por ingest.

```bash
curl -s "$ADMIN/audit/sources" -b "knx_sid=$SID"
```

```json
[
  {
    "id": "konnectere",
    "kind": "internal",
    "status": "up",
    "lastSeenAt": "2026-12-13T10:00:00.000Z",
    "capabilities": ["events", "data", "verify"]
  },
  {
    "id": "crm-bff",
    "kind": "internal",
    "status": "up",
    "lastSeenAt": "2026-12-13T10:01:10.000Z",
    "capabilities": ["events", "data", "verify"]
  },
  { "id": "guardian", "kind": "external", "status": "disabled", "capabilities": [] }
]
```

### 38. GET /api/admin/v1/audit/events

- **Permiso:** `admin:audit.read`.

| Query                        | Tipo   | Validación                                                             |
| ---------------------------- | ------ | ---------------------------------------------------------------------- |
| `source`                     | string | Fuente (`konnectere`, `crm-bff`, `guardian`...). Sin él, las internas. |
| `code`                       | string | Código `^[A-Z][A-Z0-9_]{0,63}$`.                                       |
| `module`, `actor`            | string | `actor` es el id (`42`), no `user:42`.                                 |
| `outcome`                    | enum   | `success` \| `failure` \| `denied`.                                    |
| `resourceType`, `resourceId` | string | Coincidencia exacta.                                                   |
| `traceId`                    | string | Traza (`X-Request-Id`).                                                |
| `from`, `to`                 | fecha  | ISO 8601.                                                              |
| `q`                          | string | Texto libre sobre código, acción, recurso y actor (≤ 100).             |
| `lang`, `cursor`, `limit`    |        | `es` \| `en`; cursor opaco; 1–100.                                     |

- **Respuesta:** `200 { items, nextCursor }`. Item: `id`, `source`, `seq`, `at`, `code`, `name`, `description`,
  `outcome`, `actor { id, provider?, display? }`, `module`, `resource { type, id? }`, `traceId?`, `ip?` (enmascarada),
  `userAgent?` (resumido), `detail?` (redactado), `hash?`, `dataChangesCount` (cambios de datos de su traza; `0` si la
  sesión no tiene `admin:data-audit.read`).
- Los eventos anteriores al ecosistema no tienen `seq` (`0`), `hash` ni código propio: se deriva de la acción
  (`users.disable` → `USERS_DISABLE`).
- Con `source=guardian`, los filtros `resourceType` y `q` se aplican sobre la página que devuelve guardian (mejor
  esfuerzo) y el cursor es el `seq` (`before`).

```bash
curl -s "$ADMIN/audit/events?code=LOGIN_FAILED&source=auth-bff&lang=en&limit=1" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195f900-0000-7000-8000-0000000000d1",
      "source": "auth-bff",
      "seq": 412,
      "at": "2026-12-13T09:12:44.000Z",
      "code": "LOGIN_FAILED",
      "name": "Failed sign-in",
      "description": "Wrong credentials or unavailable account (bad_password).",
      "outcome": "failure",
      "actor": { "id": "42", "provider": "user" },
      "module": "auth",
      "resource": { "type": "POST /api/auth/v1/login" },
      "traceId": "7d3c5b1e9a2f4c60",
      "ip": "203.0.113.x",
      "userAgent": "Chrome / Windows",
      "detail": { "reason": "bad_password" },
      "hash": "9f2c...",
      "dataChangesCount": 0
    }
  ],
  "nextCursor": null
}
```

### 39. GET /api/admin/v1/audit/events/:source/:id

- **Permiso:** `admin:audit.read`. Acepta `lang`.
- **Respuesta:** el item de la sección anterior más `dataChanges: DataChange[]` de su traza (sólo con
  `admin:data-audit.read`; si no, `[]`) y `dataChangesTruncated` (tope de 200). `404` si el evento no existe o no es de
  esa fuente. En guardian el `id` es el `seq`; sus cambios de datos llegan sin valores (`fields` con `kind: 'redacted'`).

### 40. GET /api/admin/v1/audit/events/export

- **Permiso:** `admin:audit.read`. **Auditoría:** `audit.export` (`AUDIT_EXPORTED`).
- **Query:** los filtros del listado (sin `limit` ni `cursor`).
- **Respuesta:** `text/csv; charset=utf-8` con BOM, separador `,`, columnas
  `at,source,code,name,outcome,actor,module,resourceType,resourceId,traceId,ip` (`name` según `lang`; `actor` como
  `provider:id`). Máximo `AUDIT_CSV_MAX_ROWS` (10 000); si hay más, cabecera `X-Truncated: true`. Las celdas que
  empiezan con `= + - @` se prefijan con `'`.

### 41. GET /api/admin/v1/audit/data-changes

- **Permiso:** `admin:data-audit.read`.
- **Query:** `source`, `module`, `table`, `recordId`, `actor` (`user:42`), `operation` (`insert|update|delete`),
  `traceId`, `from`, `to`, `cursor`, `limit`.
- **Respuesta:** `200 { items, nextCursor }`, más recientes primero. Item: `id`, `source`, `module`, `table`,
  `recordId`, `operation`, `version`, `at`, `actor`, `reason?`, `traceId?`, `changedColumns`, `fields`, `checksum?`.

```json
{
  "id": "0195f910-0000-7000-8000-0000000000e1",
  "source": "crm-bff",
  "module": "crm",
  "table": "contact",
  "recordId": "c1",
  "operation": "update",
  "version": 2,
  "at": "2026-12-13T09:15:00.000Z",
  "actor": "user:42",
  "reason": "corrección de nombre",
  "traceId": "7d3c5b1e9a2f4c60",
  "changedColumns": ["name", "secret_hash"],
  "fields": [
    { "field": "name", "kind": "changed", "before": "Ana", "after": "Anita" },
    { "field": "secret_hash", "kind": "redacted" }
  ]
}
```

### 42. GET /api/admin/v1/audit/records/:source/:table/:recordId/history

- **Permiso:** `admin:data-audit.read`. **Query:** `cursor`, `limit`.
- **Respuesta:** `{ record, summary, items, nextCursor }`. `items`: versiones, la más reciente primero.
  `record`: `source`, `module`, `table`, `recordId`, `currentVersion`, `createdAt`, `createdBy`, `lastChangedAt`,
  `lastChangedBy`, `deleted`. `summary` abarca **todo el registro** y se envía en todas las páginas: `changes`,
  `fieldsTouched`, `additions` (valores agregados: campos `added` o `changed`), `deletions` (valores quitados:
  `removed` o `changed`) y `contributors [{ actor, count }]`. `404` si el registro no tiene historial. El historial
  carga hasta `AUDIT_RECORD_HISTORY_MAX` versiones (las más recientes).

### 43. GET /api/admin/v1/audit/records/:source/:table/:recordId/compare?from=&to=

- **Permiso:** `admin:data-audit.read`. `from` y `to` son **versiones** enteras.
- **Respuesta:** `{ from, to, fields: FieldDiff[] }` con el estado **reconstruido** desde el log en cada versión.
  `from == to` → `fields: []`; `from > to` → **400**; una versión que no existe → **404**. Una columna redactada
  que cambió entre ambas sale como `redacted`.

```bash
curl -s "$ADMIN/audit/records/crm-bff/contact/c1/compare?from=1&to=3" -b "knx_sid=$SID"
```

### 44. GET /api/admin/v1/audit/traces/:traceId

- **Permiso:** `admin:audit.read` (los `dataChanges` sólo con `admin:data-audit.read`). Acepta `lang`.
- **Respuesta:** `{ traceId, events, dataChanges, logsUrl? }`. Eventos de las fuentes internas y, si guardian está
  activo y responde, los suyos; todo ordenado por fecha ascendente (tope 200). `logsUrl` sólo si hay
  `LOGS_URL_TEMPLATE`.

### 45. POST /api/admin/v1/audit/verify

- **Permiso:** `admin:audit.verify` + CSRF. **Auditoría:** `audit.verify` (`AUDIT_VERIFIED`).
- **Body:** `{ source?: string, scope: 'events' | 'data' | 'all' }`.
- **Respuesta:** `200` arreglo `[{ source, scope, ok, checked, brokenAt?: { seq, code }, verifiedAt, error? }]`.
  - `konnectere`, `events`: recorre la cadena hash de `audit_event` (`seq` correlativo, `prev_hash`, `hash`).
    Códigos: `HASH_MISMATCH`, `PREV_HASH_MISMATCH`, `SEQ_GAP`. La retención puede haber purgado el prefijo: la primera
    fila presente es el ancla.
  - BFF con `verify`: `scope: 'data'`, delega en su `POST /internal/data-audit/verify` con la clave de
    `AUDIT_DATA_SOURCES_API_KEYS`.
  - `guardian`: `events` (`.../audit/verify`) y `data` (`.../platform/data-audit/verify`). Si guardian no informa el
    `seq` roto, `brokenAt.seq` es `0`.
  - Sin `source`: una entrada por fuente activa y ámbito soportado; las caídas salen con `ok: false` y
    `error: 'unavailable'`; las que no tienen `verify` se omiten.

```json
[
  {
    "source": "konnectere",
    "scope": "events",
    "ok": true,
    "checked": 1204,
    "verifiedAt": "2026-12-13T10:05:00.000Z"
  },
  {
    "source": "crm-bff",
    "scope": "data",
    "ok": false,
    "checked": 88,
    "brokenAt": { "seq": 51, "code": "ROW_HASH_MISMATCH" },
    "verifiedAt": "2026-12-13T10:05:01.000Z"
  },
  {
    "source": "guardian",
    "scope": "events",
    "ok": false,
    "checked": 0,
    "verifiedAt": "2026-12-13T10:05:01.000Z",
    "error": "unavailable"
  }
]
```

### 46. GET /api/admin/v1/audit/config

- **Permiso:** `admin:audit.read`. **Respuesta:** `{ logsUrlTemplate?, guardian: { enabled, url? } }`. La UI oculta
  el enlace a logs y los filtros de guardian si no están configurados.

### 47. POST /api/admin/v1/internal/audit-events (M2M, lote)

Ampliación del endpoint 27 (el formato de un solo evento con `Idempotency-Key` sigue vigente, sin cambios).

- **Body:** `{ source, events: AuditEventInput[] }` (1–500). `source` debe coincidir con el id del servicio que
  se autentica con su `X-Api-Key` (si no, **403**) y no puede ser `konnectere`, `guardian` ni `admin-bff` (**400**).
  Evento: `eventId` (UUID de origen), `code`, `outcome` (`success|failure|denied`), `actor` (`user:<id>`,
  `service:<id>` o `system:<nombre>`), `resource?`, `module?`, `traceId?`, `ip?`, `userAgent?`, `detail?`
  (≤ 8 KB, claves sensibles redactadas), `occurredAt`.
- **Idempotencia:** `source + eventId`. **Respuesta:** `200 { received, inserted, duplicates }`. Los eventos entran en
  la cadena hash en el orden recibido.

```bash
curl -s -X POST "$ADMIN/internal/audit-events" -H "X-Api-Key: $API_KEY" -H 'Content-Type: application/json' \
  -d '{"source":"crm-bff","events":[{"eventId":"0195f900-aaaa-7000-8000-000000000001","code":"PERMISSION_DENIED","outcome":"denied","actor":"user:42","resource":"GET /api/crm/v1/contacts","traceId":"7d3c5b1e9a2f4c60","occurredAt":"2026-12-13T09:12:44.000Z"}]}'
```

### 48. POST /api/admin/v1/internal/data-changes (M2M)

- **Body:** `{ source, module?, changes: DataChange[] }` (1–500): el lote que empuja el relay de `bff-kit` desde su
  `data_audit_log` (`seq`, `table`, `recordId`, `operation` `I|U|D`, `audVersion`, `changedColumns`, `oldData`,
  `newData`, `checksum`, firmas, `actor`, `reason`, `traceId`, `ip`, `userAgent`, `origin`, `at`, `prevRowHash`,
  `rowHash`). `module` por cambio o del lote; si falta, se deduce del `source` (`crm-bff` → `crm`).
- **Idempotencia:** `source + seq` (los duplicados se cuentan, no se reinsertan). **Respuesta:** `200 { received, inserted, duplicates }`.
- Defensa en profundidad: aunque el origen ya redacta, las columnas con nombre de secreto (`password*`, `*secret*`,
  `*token*`, `*_hash`, `*_encrypted`...) se quitan del antes/después y se informan como `redacted`.
- El tamaño máximo del cuerpo JSON es `INGEST_MAX_BODY_KB` (2048 KB por defecto).

### 49. Endpoints internos de auditoría de datos de este BFF

`DataAuditModule` de bff-kit monta `GET /internal/data-audit`, `GET /internal/data-audit/records/:table/:id/history` y
`POST /internal/data-audit/verify` (M2M, `X-Api-Key`) sobre las tablas propias auditadas (hoy `setting`). Sus cambios
se copian a `data_change` con `source: 'konnectere'` por el relay interno (sin HTTP).

> **Deprecado:** `GET /audit-events` y `GET /audit-events/export.csv` (endpoints 25 y 26) se mantienen sin cambios
> para la versión anterior de admin-web hasta la próxima major. Usar `GET /audit/events` y `GET /audit/events/export`.

---

## Settings

Las claves válidas están **definidas en código** (`src/settings/settings.definitions.ts`). Una clave desconocida responde **404** `Setting desconocido: <clave>`. Cada clave tiene su esquema y su default; el valor vigente es el guardado o el default.

| Clave                         | Tipo              | Rango / valores          | Default                | Consumidor en el ecosistema                                                                                                                         |
| ----------------------------- | ----------------- | ------------------------ | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `general.appName`             | string            | 1–80                     | `Konnectere`           | Ninguno en este alcance (informativo).                                                                                                              |
| `general.supportEmail`        | email             | ≤ 254                    | `soporte@example.test` | Ninguno en este alcance.                                                                                                                            |
| `general.maintenanceBanner`   | string (textarea) | ≤ 200, vacío = sin aviso | `""`                   | Ninguno en este alcance.                                                                                                                            |
| `general.defaultLocale`       | enum              | `es` \| `en`             | `es`                   | Ninguno en este alcance.                                                                                                                            |
| `security.sessionIdleMinutes` | number            | 5–1440                   | `30`                   | auth-bff (`GET /internal/settings`, con cache): inactividad máxima de sesión; sin valor guardado rige su env `SESSION_IDLE_TTL_SECONDS`.            |
| `security.passwordMinLength`  | number            | 8–64                     | `12`                   | auth-bff (`GET /internal/settings`, con cache): largo mínimo de contraseña (se aplica el mayor entre este valor y `AUTH_<ID>_PASSWORD_MIN_LENGTH`). |
| `audit.retentionDays`         | number            | 30–3650                  | `365`                  | admin-bff: purga programada de `audit_event` anteriores a N días (`AUDIT_PURGE_INTERVAL_MINUTES`, default 360; 0 la desactiva).                     |
| `features.betaModules`        | boolean           | `true` \| `false`        | `false`                | Ninguno en este alcance.                                                                                                                            |

### 28. GET /api/admin/v1/settings

- **Permiso:** `admin:settings.read`.
- **Respuesta:** `200 { items: SettingView[] }`. `SettingView`: `key`, `group`, `description`, `type`, `format?`, `options?`, `min?`, `max?`, `default`, `value`, `isDefault`, `updatedAt`, `updatedBy`.

```bash
curl -s "$ADMIN/settings" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "key": "general.appName",
      "group": "general",
      "description": "Nombre visible de la plataforma",
      "type": "string",
      "default": "Konnectere",
      "value": "Konnectere",
      "isDefault": true,
      "updatedAt": null,
      "updatedBy": null
    }
  ]
}
```

### 29. GET /api/admin/v1/settings/:key

- **Permiso:** `admin:settings.read`. **Respuesta:** `200 SettingView`. **404** clave desconocida.

```bash
curl -s "$ADMIN/settings/security.sessionIdleMinutes" -b "knx_sid=$SID"
```

```json
{
  "key": "security.sessionIdleMinutes",
  "group": "security",
  "description": "Inactividad máxima de sesión (la aplica auth-bff vía /internal/settings)",
  "type": "number",
  "min": 5,
  "max": 1440,
  "default": 30,
  "value": 60,
  "isDefault": false,
  "updatedAt": "2026-12-12T15:20:00.000Z",
  "updatedBy": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d"
}
```

### 30. PUT /api/admin/v1/settings/:key

- **Permiso:** `admin:settings.write`. **CSRF:** sí. **Auditoría:** `settings.update` (`setting`, id = clave). Guarda historial (`setting_history`) y el `requestId`.
- **Body:** `{ "value": <valor> }`. El valor se valida con el esquema de la clave.
- **Respuestas:** `200 SettingView`. **400** `value: <motivo>` si no cumple el esquema (por ejemplo, número fuera de rango o string con formato incorrecto). **404** clave desconocida.

```bash
curl -s -X PUT "$ADMIN/settings/security.sessionIdleMinutes" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -d '{"value":60}'
```

```json
{
  "key": "security.sessionIdleMinutes",
  "group": "security",
  "description": "Inactividad máxima de sesión (la aplica auth-bff vía /internal/settings)",
  "type": "number",
  "min": 5,
  "max": 1440,
  "default": 30,
  "value": 60,
  "isDefault": false,
  "updatedAt": "2026-12-12T15:20:00.000Z",
  "updatedBy": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d"
}
```

### 31. DELETE /api/admin/v1/settings/:key

- **Permiso:** `admin:settings.write`. **CSRF:** sí. **Auditoría:** `settings.reset`.
- **Efecto:** vuelve al valor por defecto (registra el cambio en el historial).
- **Respuesta:** `200 SettingView` con `isDefault: true`.

```bash
curl -s -X DELETE "$ADMIN/settings/security.sessionIdleMinutes" -b "knx_sid=$SID; knx_csrf=$CSRF" -H "X-CSRF-Token: $CSRF" -H "Origin: $ORIGIN"
```

```json
{
  "key": "security.sessionIdleMinutes",
  "group": "security",
  "description": "Inactividad máxima de sesión (la aplica auth-bff vía /internal/settings)",
  "type": "number",
  "min": 5,
  "max": 1440,
  "default": 30,
  "value": 30,
  "isDefault": true,
  "updatedAt": null,
  "updatedBy": null
}
```

### 32. GET /api/admin/v1/settings/:key/history

- **Permiso:** `admin:settings.read`.

| Query    | Tipo   | Req.    | Validación        |
| -------- | ------ | ------- | ----------------- |
| `limit`  | number | no (20) | 1–100.            |
| `cursor` | UUID   | no      | Cursor de página. |

- **Respuesta:** `200 { items, nextCursor }`. Cada item: `id`, `key`, `oldValue`, `newValue`, `changedBy`, `changedAt`, `requestId`. **404** clave desconocida.

```bash
curl -s "$ADMIN/settings/security.sessionIdleMinutes/history?limit=5" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "0195fa00-0000-7000-8000-0000000000f1",
      "key": "security.sessionIdleMinutes",
      "oldValue": 30,
      "newValue": 60,
      "changedBy": "0195f3c2-8a1e-7d4b-9c2a-5e6f7a8b9c0d",
      "changedAt": "2026-12-12T15:20:00.000Z",
      "requestId": "req-5e0c9d11"
    }
  ],
  "nextCursor": null
}
```

### 33. GET /api/admin/v1/internal/settings (M2M)

- **Auth:** `X-Api-Key`. Sin sesión ni CSRF.
- **Respuesta:** `200 { settings: { <clave>: <valor efectivo> } }` (valor guardado o default).

```bash
curl -s "$ADMIN/internal/settings" -H "X-Api-Key: $API_KEY"
```

```json
{
  "settings": {
    "general.appName": "Konnectere",
    "general.supportEmail": "soporte@example.test",
    "general.maintenanceBanner": "",
    "general.defaultLocale": "es",
    "security.sessionIdleMinutes": 60,
    "security.passwordMinLength": 12,
    "audit.retentionDays": 365,
    "features.betaModules": false
  }
}
```

---

## Sistema y health

### 34. GET /api/admin/v1/system/modules

- **Permiso:** `admin:system.read`.
- **Efecto:** consulta `GET <url>/health/ready` de cada módulo de `SYSTEM_MODULES` con timeout `SYSTEM_HEALTH_TIMEOUT_MS` (2000 por defecto). Sin caché.
- **Respuesta:** `200 { items: ModuleStatus[] }`. `ModuleStatus`: `id`, `url`, `status` (`up` \| `down`), `detail` (motivo si `down`: checks fallidos, `HTTP <código>`, `timeout` o `sin conexión`), `version` (header `X-Service-Version`), `latencyMs`, `checkedAt`.

```bash
curl -s "$ADMIN/system/modules" -b "knx_sid=$SID"
```

```json
{
  "items": [
    {
      "id": "auth",
      "url": "http://localhost:3001/api/auth/v1",
      "status": "up",
      "detail": null,
      "version": "1.2.0",
      "latencyMs": 14,
      "checkedAt": "2026-12-12T15:30:00.000Z"
    },
    {
      "id": "crm",
      "url": "http://localhost:3003/api/crm/v1",
      "status": "down",
      "detail": "timeout",
      "version": null,
      "latencyMs": null,
      "checkedAt": "2026-12-12T15:30:00.000Z"
    }
  ]
}
```

### 35. GET /api/admin/v1/health

- **Auth:** pública (`@Public()`). **Liveness.** `200 { status: "ok", info, error, details }` (formato Terminus).

```bash
curl -s "$ADMIN/health"
```

```json
{ "status": "ok", "info": {}, "error": {}, "details": {} }
```

### 36. GET /api/admin/v1/health/ready

- **Auth:** pública. **Readiness:** Postgres (`audit.ping`) y Redis si hay cliente. Timeout 3 s por probe. `503` si alguna falla.

```bash
curl -s "$ADMIN/health/ready"
```

```json
{
  "status": "ok",
  "info": { "postgres": { "status": "up" }, "redis": { "status": "up" } },
  "error": {},
  "details": { "postgres": { "status": "up" }, "redis": { "status": "up" } }
}
```

---

## Documentación interactiva

`GET /api/admin/v1/docs` (Swagger UI) existe si `SWAGGER_ENABLED=true` (por defecto, fuera de producción). No cuenta en los 36.
