# Diagramas de konnectere-admin-bff

Mermaid, reflejan `src/identity`, `src/audit`, `src/settings`, `src/common/user-auth.ts` y `prisma/schema.prisma`.

## 1. Mutación de un usuario desde la consola (sesión, CSRF, permiso, auditoría)

```mermaid
sequenceDiagram
    autonumber
    actor A as Administrador
    participant SH as Shell (consola admin)
    participant AD as admin-bff
    participant ST as Redis (sesiones, de auth-bff)
    participant AU as auth-bff (/internal)
    participant AL as audit_event (Postgres admin)

    A->>SH: Desactiva usuario
    SH->>AD: POST /api/admin/v1/users/:id/disable<br/>Cookie knx_sid + X-CSRF-Token
    AD->>ST: SessionGuard: GET knx:sess:<sid>
    alt sin sesión o expirada
        AD-->>SH: 401 problem+json
    else sesión válida
        AD->>AD: CsrfGuard: Origin permitido y cookie __Host-knx_csrf == X-CSRF-Token
        alt CSRF inválido
            AD-->>SH: 403 Token CSRF inválido
        else CSRF válido
            AD->>AD: PermissionsGuard: admin:users.write (o platform:admin)
            alt sin permiso
                AD-->>SH: 403 Permisos insuficientes
            else con permiso
                AD->>AU: POST /internal/users/:id/disable (X-Api-Key)
                AU-->>AD: 200 { sessionsRevoked }
                AD->>AL: INSERT users.disable (outcome=success, actor, requestId)
                AD-->>SH: 200 { sessionsRevoked }
            end
        end
    end
    Note over AD,AL: Si la operación falla, el interceptor registra outcome=failure<br/>y re-lanza el error original. Si la auditoría falla, sólo se loguea.
```

## 2. M2M entrante: otro BFF reporta un evento de auditoría

```mermaid
sequenceDiagram
    autonumber
    participant CR as crm-bff (AUDIT_ADAPTER=http)
    participant AD as admin-bff
    participant DB as Postgres (audit_event)

    CR->>CR: Evento crm.contact.delete (en outbox si falla)
    CR->>AD: POST /api/admin/v1/internal/audit-events<br/>X-Api-Key + Idempotency-Key + JSON
    AD->>AD: ServiceAuthGuard (SHA-256 vs SERVICE_API_KEYS)
    AD->>AD: Zod: auditEventBody + idempotencyKey
    AD->>AD: Redacta metadata (password, token, secret, cookie, api-key)
    AD->>DB: INSERT ... idempotency_key = "crm:<Idempotency-Key>" (UNIQUE)
    alt primera vez
        DB-->>AD: creado
        AD-->>CR: 201 { id, duplicate: false }
    else misma clave y mismo cuerpo (body_hash igual)
        DB-->>AD: existente
        AD-->>CR: 200 { id, duplicate: true }
    else misma clave, cuerpo distinto
        AD-->>CR: 409 Idempotency-Key reutilizada con un cuerpo distinto
    end
    Note over CR: Ante 5xx o red: reintentar con la misma Idempotency-Key (es seguro).
```

## 3. Adaptadores de identidad: `konnectere-auth` y `keycloak`

```mermaid
sequenceDiagram
    autonumber
    participant AD as admin-bff
    participant PORT as IdentityAdminPort
    participant AU as auth-bff /internal (konnectere-auth)
    participant KC as Keycloak Admin REST (keycloak)

    AD->>PORT: listUsers(query)
    alt IDENTITY_ADMIN_ADAPTER=konnectere-auth
        PORT->>AU: GET /internal/users?... (X-Api-Key)
        AU-->>PORT: Page<UserSummary>
    else IDENTITY_ADMIN_ADAPTER=keycloak
        PORT->>KC: POST /realms/<realm>/protocol/openid-connect/token<br/>grant_type=client_credentials
        KC-->>PORT: access_token (cache hasta 10 s antes de vencer)
        PORT->>KC: GET /admin/realms/<realm>/users?...
        KC-->>PORT: usuarios + roles de realm
    end
    PORT-->>AD: Page<UserSummary> normalizado
    Note over PORT: Errores upstream: 401 y 403 se reportan como 502 (credenciales o permisos de servicio).<br/>404, 409 y 422 se propagan. Timeout se reporta como 504.
```

## 4. Modelo de datos (Prisma)

```mermaid
erDiagram
    AUDIT_EVENT {
        uuid id PK "uuidv7(), cursor"
        timestamptz occurred_at
        timestamptz received_at
        string actor_user_id
        string actor_provider
        string action "recurso.accion"
        string resource_type
        string resource_id "nullable"
        string module
        enum outcome "success | failure"
        json metadata "redactada"
        string request_id
        string source "admin-bff o id del servicio M2M"
        string idempotency_key UK "nullable"
        string body_hash "sha256 del cuerpo"
    }
    SETTING {
        string key PK
        json value
        timestamptz updated_at
        string updated_by
    }
    SETTING_HISTORY {
        uuid id PK "uuidv7(), cursor"
        string key "clave lógica de SETTING"
        json old_value
        json new_value
        string changed_by
        timestamptz changed_at
        string request_id
    }
    SETTING ||--o{ SETTING_HISTORY : "clave lógica (sin FK)"
```

`AUDIT_EVENT` no tiene relación con las demás tablas: el actor es un id externo (`actor_user_id`). Es append-only por trigger. `SETTING_HISTORY` guarda la clave como texto; el historial sobrevive aunque el setting vuelva a su default.
