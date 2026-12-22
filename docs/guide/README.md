# Guía técnica de konnectere-admin-bff

BFF de administración del ecosistema Konnectere: administración de usuarios, roles y permisos (delegada en el
adaptador de identidad activo), auditoría central append-only, settings del sistema y dashboard de salud de los módulos.

Base de la API: `/api/admin/v1`. Puerto local: `3002`.

## Índice

| Documento                                  | Contenido                                                                                                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [endpoints.md](./endpoints.md)             | Los 36 endpoints (34 de negocio o M2M y 2 de health): autenticación, permisos, CSRF, auditoría, body y query, respuestas, errores y ejemplos curl.          |
| [configuracion.md](./configuracion.md)     | Cada variable de entorno, adaptadores de identidad (`konnectere-auth` y `keycloak`), M2M, sistema y auditoría.                                              |
| [implementacion.md](./implementacion.md)   | Local (Docker y pnpm), migraciones (ADR 0013), despliegue con kustomize, integración M2M para auditoría y alta de un endpoint.                              |
| [diagramas.md](./diagramas.md)             | Mutación con sesión, CSRF, permiso y auditoría; M2M entrante de auditoría; adaptadores de identidad; ER de auditoría y settings.                            |
| [guardian.md](./guardian.md)               | Integración opcional con guardian como fuente de auditoría: permisos, variables, mapeo, circuito y troubleshooting.                                         |
| [un-solo-proceso.md](./un-solo-proceso.md) | `createApp` / `AppModule` / `loadConfig` exportados (`./app`) para alojar este BFF junto a otros en un mismo proceso (free-tier), y riesgos de convivencia. |
| [troubleshooting.md](./troubleshooting.md) | Errores reales de arranque, API, auditoría, base, sistema y Keycloak, más inconsistencias detectadas.                                                       |

## Lectura rápida

- Este BFF **no emite sesiones**: valida `knx_sid` del mismo store que `konnectere-auth-bff`.
- Escrituras: cookie `knx_sid` + `Origin` permitido + header `X-CSRF-Token` + permiso `admin:*` (o `platform:admin`).
- Cookies: `COOKIE_PREFIX`, `COOKIE_SECURE` y `COOKIE_DOMAIN` iguales a auth-bff (ver [configuracion.md](./configuracion.md#cookies-y-csrf-iguales-a-konnectere-auth-bff)).
- Otro servicio que reporte auditoría: `POST /internal/audit-events` con `X-Api-Key` e `Idempotency-Key`.
- Auditoría del ecosistema: `GET /audit/*` (`admin:audit.read|verify`, `admin:data-audit.read`); los BFF envían eventos y cambios de datos a `POST /internal/audit-events` y `/internal/data-changes`; guardian se suma con `AUDIT_EXTERNAL_SOURCES=guardian`.
- Identidad: `IDENTITY_ADMIN_ADAPTER=konnectere-auth` (default) o `keycloak`.

## Fuentes

- Código: `src/identity`, `src/audit`, `src/settings`, `src/system`, `src/config`, `prisma/schema.prisma`.
- Decisiones: `konnectere-platform/docs/adr` (0004 sesión, 0005 permisos, 0013 migraciones).
- Contrato resumido ya existente: [`../../README.md`](../../README.md).
