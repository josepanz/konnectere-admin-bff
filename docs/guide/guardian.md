# Integración con guardian (fuente de auditoría opcional)

[guardian](https://github.com/josepanz/guardian) es el servidor de identidad y autorización propio. admin-bff puede
**sumar su auditoría** (eventos de seguridad y cambios de datos) a la de konnectere para verlas juntas en la misma
pantalla. Es **opcional**: sin configuración, guardian aparece como `disabled` y todo funciona con la auditoría propia.

> Que guardian sea el proveedor de login (`AUTH_PROVIDERS=guardian,...`, ver la guía de auth-bff) es **independiente**:
> la auditoría de guardian se puede activar con cualquier IdP, y usar guardian como IdP no activa su auditoría.

Referencia de la API de guardian que consume el adaptador: `docs/guide/04b-api-administracion.md` §13 (Auditoría) en el
repositorio de guardian y `docs/guide/06-pantallas.md` (pantallas `admin-audit`, `admin-data-audit`, `gd-diff`).

## Qué lee

| Qué                  | Llamada a guardian                                                         | Permiso de guardian                                 |
| -------------------- | -------------------------------------------------------------------------- | --------------------------------------------------- |
| Eventos de seguridad | `GET /v1/admin/tenants/:tenantId/audit` (`includeData=true` en el detalle) | `audit:read` (`data-audit:read` para `includeData`) |
| Cambios de datos     | `GET /v1/admin/tenants/:tenantId/data-audit`                               | `data-audit:read`                                   |
| Verificar eventos    | `POST /v1/admin/tenants/:tenantId/audit/verify`                            | `audit:verify`                                      |
| Verificar datos      | `POST /v1/admin/platform/data-audit/verify`                                | `data-audit:verify`                                 |

El adaptador se autentica con **client credentials** (`POST {GUARDIAN_ISSUER}/oauth2/token`, `client_secret_basic`) y
cachea el token hasta que vence (si guardian responde 401 lo renueva una vez).

## Paso a paso

1. **Crear el cliente en guardian** (cliente OAuth confidencial con el grant `client_credentials`) con un perfil
   que permita ese modo, y otorgarle los permisos `audit:read`, `audit:verify`, `data-audit:read` y
   `data-audit:verify` sobre el tenant que se quiere auditar (ver §17 y las secciones de permisos de la guía de guardian).
2. **Configurar admin-bff** (el secreto va en el Secret, no en el ConfigMap):

   ```env
   AUDIT_EXTERNAL_SOURCES=guardian
   GUARDIAN_ISSUER=https://auth.example.test
   GUARDIAN_TENANT_ID=<tenant>
   GUARDIAN_CLIENT_ID=<client-id>
   GUARDIAN_CLIENT_SECRET=<secreto>
   # opcionales
   GUARDIAN_TIMEOUT_MS=5000
   GUARDIAN_BREAKER_FAILURES=3
   GUARDIAN_BREAKER_COOLDOWN_MS=30000
   ```

   En Kubernetes, permitir el **egress** de admin-bff hacia guardian (NetworkPolicy configurable).

3. **Verificar:** `GET /audit/sources` debe mostrar `guardian` con `status: "up"` y
   `capabilities: ["events","data","verify"]`; `GET /audit/events?source=guardian` lista sus eventos y
   `POST /audit/verify {"source":"guardian","scope":"all"}` devuelve el resultado de ambas cadenas.

## Cómo se mapea

- `source: "guardian"`, `module: "guardian"`. Evento: `id` y `seq` son el `seq` de guardian; `actor` `user:<id>` se
  parte en `{ id, provider: "user" }`; `resource` es el texto de guardian; `detail` es su `detail` más `reason`;
  `name`/`description` los genera guardian (en `es` o `en`, según `lang`).
- Cambios de datos: `operation` `insert|update|delete`, `version` (si guardian no la informa, el orden), `fields` calculados
  desde `oldData`/`newData` con las mismas reglas del contrato. `recordId` es el id público (`recordPublicId`).
- El historial y la comparación de un registro de guardian se reconstruyen de su `data-audit` (hasta
  `AUDIT_RECORD_HISTORY_MAX` cambios).
- Limitaciones de guardian: no filtra por `module`, `resourceType` ni `q` (se aplican sobre la página recibida) y su
  verify de eventos no informa el `seq` roto (`brokenAt.seq: 0`). En el detalle de un evento, los cambios de datos de
  su traza llegan sin valores (`kind: "redacted"`); el historial del registro sí los trae.

## Si guardian falla

- Timeout o error de red o 5xx: la fuente pasa a `down` en `/audit/sources`; sus endpoints responden **503**
  `application/problem+json` con `type` `https://konnectere.dev/problems/audit-source-unavailable`.
- Tras `GUARDIAN_BREAKER_FAILURES` fallos seguidos el circuito se abre y **no se llama** a guardian durante
  `GUARDIAN_BREAKER_COOLDOWN_MS`; luego se reintenta solo.
- **Nunca bloquea**: el resto de las fuentes, las trazas (`/audit/traces/:id` omite guardian) y la verificación
  (`ok: false, error: "unavailable"` sólo para guardian) siguen funcionando.

## Troubleshooting

| Síntoma                                           | Causa probable                                                                                           | Solución                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `guardian` siempre `disabled`                     | `AUDIT_EXTERNAL_SOURCES` sin `guardian` o falta una variable `GUARDIAN_*` (aviso al arrancar en el log). | Completar las variables.                                  |
| `down` con credenciales correctas                 | El cliente no tiene `client_credentials` habilitado, o le faltan permisos (guardian responde 401/403).   | Revisar el perfil y los permisos del cliente en guardian. |
| Eventos sí, pero `dataChanges` vacío              | El cliente no tiene `data-audit:read`: el detalle reintenta sin `includeData`.                           | Otorgar `data-audit:read`.                                |
| `POST /audit/verify` de guardian da `unavailable` | Sin `audit:verify` / `data-audit:verify`, o guardian caído.                                              | Otorgar los permisos; revisar `GET /audit/sources`.       |
| Tras una caída sigue `down` un rato               | Circuito abierto (`GUARDIAN_BREAKER_COOLDOWN_MS`) y estado cacheado 15 s.                                | Esperar el enfriamiento.                                  |
