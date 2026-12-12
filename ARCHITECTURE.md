# Arquitectura de konnectere-admin-bff

## Responsabilidad

BFF del módulo `admin`: administra identidad (usuarios, roles, permisos) a través de un **puerto** con adaptadores,
mantiene la **auditoría central** del ecosistema y la **configuración del sistema**, y expone el estado de los demás
BFFs. No accede a la base de datos de `konnectere-auth-bff` (ADR 0009): le habla por su API interna M2M.

## Componentes

```mermaid
flowchart LR
  W[admin-web] -->|cookie knx_sid + CSRF| C[Controllers /api/admin/v1]
  C -->|SessionGuard, CsrfGuard, PermissionsGuard| P[IdentityAdminPort]
  P --> A1[KonnectereAuthAdapter]
  P --> A2[KeycloakAdapter]
  A1 -->|X-Api-Key| AB[auth-bff /internal/*]
  A2 -->|client_credentials| KC[Keycloak Admin REST]
  C --> I[AuditInterceptor] --> AS[AuditService] --> AR[(audit_event<br/>append-only)]
  O[Otros BFFs] -->|X-Api-Key + Idempotency-Key| IA[POST /internal/audit-events] --> AS
  C --> SS[SettingsService] --> DB[(setting / setting_history)]
  C --> SY[SystemService] -->|GET /health/ready| BFFs[BFFs configurados]
```

## Decisiones

- **Puerto `IdentityAdminPort`**: DTOs propios (`UserSummary`, `UserDetail`, `Role`, `Permission`, `UserEvent`).
  `IDENTITY_ADMIN_ADAPTER` elige el adaptador al arrancar. Una operación que el origen no soporta lanza
  `NotImplementedException` -> `501 application/problem+json` con el motivo; `GET /capabilities` lista qué soporta.
  - `konnectere-auth`: reenvía a la API interna de auth-bff con timeout y reintento corto (sólo métodos idempotentes
    ante red o 502/503/504). `401/403` del upstream (clave de servicio errónea) salen como `502` para no confundirlos
    con una sesión inválida del usuario final.
  - `keycloak`: usuario = usuario del realm, rol = rol de realm, permiso = client role `modulo:recurso.accion` de
    `KEYCLOAK_PERMISSION_CLIENTS`, rol -> permisos = roles compuestos. Cursor = offset. `userCount` y `lockedUntil`
    no existen en Keycloak (`null`); no se puede desvincular la identidad nativa (501).
- **Auditoría central** (`audit_event`): trigger Postgres que rechaza `UPDATE`/`DELETE`; `uuidv7()` como id y cursor.
  Las mutaciones de admin-bff se registran con `@Audit(action, resourceType)` (interceptor: éxito y fallo, actor de la
  sesión, `requestId`, body con secretos redactados). Si la escritura de auditoría falla se registra el error en el log
  y la operación ya hecha **no** se revierte. Los demás BFFs escriben vía `POST /internal/audit-events`
  (idempotente por `Idempotency-Key` + hash del cuerpo; la clave se espacia por servicio llamador).
- **Settings**: las claves válidas y su tipo (zod) viven en `src/settings/settings.definitions.ts`; el valor y su
  historial (append-only) se guardan en Postgres en una transacción. `DELETE` vuelve al default.
- **Sesión**: sólo lectura (`SessionGuard`); misma estrategia y configuración que auth-bff. M2M con `ServiceAuthGuard`.
- **Errores**: problem+json (RFC 9457) con `ProblemDetailsFilter`; correlación con `X-Request-Id`.

## Límites conocidos

- El rate limit es en memoria por instancia.
- `GET /system/modules` consulta `/health/ready` de cada módulo con timeout corto; la versión se lee del header
  `X-Service-Version` (la agrega este BFF; los demás pueden adoptarlo).
- La auditoría de lecturas no está incluida (sólo mutaciones y export CSV).
