# Arquitectura

- Konnectere es un polyrepo: cada repo es independiente y se integra por paquetes npm versionados.
- Un MFE exporta un manifest `KonnectereModule` (paquete `@konnectere/contracts`). El shell lo importa en build-time;
  el modo Module Federation es opcional y usa el mismo contrato (`./module` con default export `KonnectereModule`).
- Cada MFE tiene su propio BFF NestJS. No existe BFF del shell.
- Rutas de API: `/api/<modulo>/v1/...`. Errores en `application/problem+json` (RFC 9457). Correlación con `X-Request-Id`.
- Auth: OIDC; la sesión vive en Redis tras la cookie httpOnly `knx_sid`. El token nunca llega al browser.
  CSRF double-submit: cookie `knx_csrf` + header `X-CSRF-Token` en métodos no seguros.
- Permisos con formato `<modulo>:<recurso>.<accion>` (claims del IdP y/o base de datos, ver ADR 0005); `platform:admin` es superpermiso.
- Dependencias entre capas: UI (`@konnectere/ui`) <- MFE <- shell. Un MFE nunca importa de otro MFE.
- Toda respuesta lleva `X-Service-Version` (versión del `package.json`): se agrega con `serviceVersionMiddleware`
  de `@konnectere/bff-kit` en `configureApp`. No reimplementar a mano.

## Reglas de dominio: admin-bff

- Puerto 3002, prefijo `/api/admin/v1`. Administra usuarios, roles, permisos, auditoría central, configuración del sistema y estado de módulos.
- La identidad se administra detrás de `IdentityAdminPort` con dos adaptadores (`IDENTITY_ADMIN_ADAPTER`): API interna M2M de `konnectere-auth` o Keycloak Admin REST. Lo que un adaptador no soporta responde `501`.
- Keycloak: la service account del cliente `konnectere-admin-bff` necesita en `realm-management` los roles `view-users`, `manage-users`, `query-users`, `view-realm`, `view-clients`, `query-clients`, `view-events`, `manage-realm` y `manage-clients`. Sin los dos últimos, crear roles o asignar composites da 403 y se mapea a 502. Pedir el token y llamar a la Admin API con la misma base URL.
- Auditoría append-only: `POST /internal/audit-events` lo usan los demás BFFs con `X-Api-Key` (`SERVICE_API_KEYS`). Nunca se edita ni se borra un evento.
- Permisos del módulo: `admin:users.*`, `admin:roles.*`, `admin:permissions.*`, `admin:audit.read`; todo handler declara su permiso y los métodos que cambian estado exigen CSRF.
- Redis se usa sólo en lectura (sesiones); la persistencia propia está en Postgres (`konnectere_admin`).
