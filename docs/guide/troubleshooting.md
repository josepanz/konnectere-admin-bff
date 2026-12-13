# Troubleshooting de konnectere-admin-bff

Errores reales, con la causa tomada del código. Los mensajes van como salen del proceso o de la API.

## A. El proceso no arranca

| Mensaje | Causa | Solución |
|---|---|---|
| `SESSION_STRATEGY=redis requiere REDIS_URL` | Sesiones en Redis sin URL. | Definir `REDIS_URL` (el mismo de auth-bff). |
| `SESSION_STRATEGY=jwt requiere SESSION_JWT_KEYS` | Modo JWT sin claves. | Copiar las claves de auth-bff. |
| `SESSION_JWT_KEYS debe tener el formato kid:secret[,kid:secret]` | Formato inválido. | Usar `kid:secreto`. |
| `SERVICE_API_KEYS debe tener el formato id:sha256hex[,id:sha256hex]` | El valor no es un hash SHA-256 de 64 caracteres. | Guardar el **hash**, no la clave en claro. |
| `IDENTITY_ADMIN_ADAPTER=konnectere-auth requiere AUTH_INTERNAL_URL y AUTH_SERVICE_API_KEY` | Falta una de las dos variables del adaptador por defecto. | Definir ambas. |
| `IDENTITY_ADMIN_ADAPTER=keycloak requiere KEYCLOAK_BASE_URL, KEYCLOAK_REALM, KEYCLOAK_ADMIN_CLIENT_ID y KEYCLOAK_ADMIN_CLIENT_SECRET` | Faltan datos de Keycloak. | Completar el bloque `KEYCLOAK_*`. |
| `AUTH_SERVICE_API_KEY: String must contain at least 8 character(s)` | Clave de servicio demasiado corta. | Usar una clave de al menos 8 caracteres (preferible, aleatoria y larga). |
| `AUTH_INTERNAL_URL: Invalid URL` | Valor sin esquema o mal formado. | Usar `http(s)://host:puerto/api/auth/v1/internal`. |
| `SYSTEM_MODULES debe tener el formato id=url[,id=url]` | `id` con mayúsculas o URL sin `http(s)://`. | `auth=http://host/api/auth/v1`. |
| `Configuración inválida: SYSTEM_HEALTH_TIMEOUT_MS ...` | Fuera de rango (100–30000). | Ajustar el valor. |

## B. Errores en la API

| Respuesta | Causa | Solución |
|---|---|---|
| `401 Sesión requerida` / `Sesión inválida o expirada` | Sin cookie `knx_sid`, o la sesión no existe en el store que lee este BFF. | Iniciar sesión en auth-bff. Verificar que admin use **el mismo `REDIS_URL`** (o las mismas claves JWE) y la misma `SESSION_STRATEGY`. |
| `403 Token CSRF inválido` | Falta `X-CSRF-Token` en una escritura, o no coincide con `knx_csrf`. | Enviar el header con el valor de la cookie `knx_csrf`. |
| `403 Permisos insuficientes` | La sesión no tiene ninguno de los permisos del endpoint. | Revisar los permisos de la sesión (`GET /api/auth/v1/session`). Si cambió el rol, forzar `POST /api/auth/v1/session/permissions/refresh` o volver a iniciar sesión. |
| `400` con `errors` en `value` | Valor de setting fuera del esquema. | Revisar el rango y el tipo (`GET /settings/:key`). |
| `400 sin cambios` | PATCH sin campos. | Enviar al menos uno. |
| `400 Idempotency-Key requerida` / `Falta el header Idempotency-Key` | Falta la clave en `POST /internal/audit-events`. | Enviar 8–128 caracteres `[A-Za-z0-9._:-]`. |
| `409 Idempotency-Key reutilizada con un cuerpo distinto` | Se reutilizó una clave con otro contenido. | Generar una clave nueva por evento; reintentar con **el mismo** cuerpo. |
| `409 La estrategia de sesión jwt no permite revocar...` | `sessions/revoke` con `jwt` en auth-bff. | Es esperado: con `jwt` no hay revocación server-side. |
| `404 Setting desconocido: <clave>` | La clave no está en `settings.definitions.ts`. | Usar una clave de la lista de `endpoints.md`. Agregar claves sólo editando ese archivo. |
| `501` con `detail` de operación no soportada | El adaptador no implementa la operación (p. ej. desvincular la identidad nativa de Keycloak). | Consultar `GET /capabilities`. |
| `502 auth-bff rechazó las credenciales de servicio (401)` | `AUTH_SERVICE_API_KEY` no coincide con el hash de `SERVICE_API_KEYS` de auth-bff (o el id no está). | Revisar la clave y que el hash se calculó con `printf '%s'` (no `echo`). |
| `502 ... rechazó la operación (403): la cuenta de servicio no tiene los permisos necesarios` | Con `keycloak`, el cliente de servicio no tiene los roles de `realm-management` necesarios. | Asignar al service account los roles requeridos en Keycloak. |
| `502` (otros) o `504` tras timeout | Upstream caído, URL incorrecta, o timeout (`IDENTITY_HTTP_TIMEOUT_MS`). | Probar `AUTH_INTERNAL_URL` con curl. Los timeouts se reportan como 504. |
| `404` inesperado al listar usuarios | `AUTH_INTERNAL_URL` sin el prefijo `/api/auth/v1/internal`, así que la ruta no existe en auth-bff y el 404 se propaga como si fuera de usuario. | Corregir la URL. |
| `429` | Se superó `RATE_LIMIT_MAX` por IP. | Activar `TRUST_PROXY=true` detrás de ingress, o ajustar el límite. |

## C. Auditoría

| Síntoma | Causa | Solución |
|---|---|---|
| Una mutación no aparece en `audit-events` | La auditoría sólo se escribe si hay sesión (`request.session`). Además, si la escritura falla se loguea `No se pudo registrar auditoría` y la operación **sí** queda hecha. | Revisar el log del BFF y la conexión a Postgres. |
| El export CSV registra `audit.export` aunque se cortó la descarga | El evento `audit.export` se registra en `finally` con `outcome: success`, sin distinguir si el stream terminó bien. | Ver "Inconsistencias" (punto 2). |
| `metadata` con `[redacted]` | Es el comportamiento esperado: claves tipo `password`, `token`, `secret`, `cookie`, `authorization` o `api-key` se reemplazan. | No enviar secretos en metadata; no se pueden recuperar. |
| El export CSV se corta en 100000 filas | Tope `AUDIT_EXPORT_MAX_ROWS`. | Acotar con `from`/`to` o subir el tope con criterio. |
| Excel muestra `'=...` en una celda | Protección contra inyección de fórmulas: se antepone `'` a valores que empiezan con `= + - @` o tab/CR. | Es intencional. |
| `UPDATE` o `DELETE` sobre `audit_event` falla | Trigger append-only, por diseño. | No modificar la auditoría; para retención, planificar un proceso de DBA. |

## D. Base de datos y migraciones

| Síntoma | Causa | Solución |
|---|---|---|
| `P1001 Can't reach database server` al migrar | `DATABASE_URL` mal formada o Postgres inaccesible. | Verificar host, puerto y credenciales. |
| `prisma migrate deploy` falla por checksum | Migración editada después de aplicarse. | No editar migraciones aplicadas. Corregir el registro en `_prisma_migrations`; no resetear bases compartidas. |
| Migración colgada detrás de un pooler | El pooler en modo transacción no soporta DDL ni advisory locks. | Migrar con la conexión directa (sin pooler). |
| `pnpm db:seed` no existe | Este BFF no tiene seed. | Es esperado. Las settings usan defaults. |

## E. Sistema y health

| Síntoma | Causa | Solución |
|---|---|---|
| Un módulo aparece `down` con `timeout` | El `/health/ready` del módulo tarda más que `SYSTEM_HEALTH_TIMEOUT_MS`. | Revisar el módulo o subir el timeout con criterio. |
| `down` con `sin conexión` | La URL no resuelve o la NetworkPolicy bloquea el egreso. | Verificar la URL (con prefijo `/api/<id>/v1`) y la red. |
| `down` con `HTTP 404` | La URL de `SYSTEM_MODULES` no incluye el prefijo, así que la consulta va a `/health/ready` sin prefijo. | Usar `http://host/api/<id>/v1`. |
| `version` en `null` | El módulo no envía `X-Service-Version`. | Revisar que el BFF destino use `serviceVersionMiddleware`. |
| `/health/ready` en `503` | Postgres o Redis no responden. | Revisar `DATABASE_URL`, `REDIS_URL` y la NetworkPolicy. |

## F. Keycloak como adaptador

| Síntoma | Causa | Solución |
|---|---|---|
| Todos los usuarios aparecen sin permisos | `KEYCLOAK_PERMISSION_CLIENTS` no incluye los clientes donde están los client roles `modulo:recurso.accion`. | Agregar los clientes correctos (por defecto, la lista vacía no concede permisos). |
| `force-reset` responde `422 El usuario no tiene email` | Keycloak necesita email para `execute-actions-email`. | Asignar email al usuario en el realm. |
| `force-reset` no devuelve `expiresAt` | Keycloak envía la acción `UPDATE_PASSWORD` y no informa la expiración. | Esperado con este adaptador. |
| `disable` devuelve `sessionsRevoked: null` | El adaptador hace logout del usuario en Keycloak pero no cuenta sesiones. | Esperado. |

## Inconsistencias y bugs detectados (no corregidos)

1. **Capacidades del adaptador Keycloak.** `KeycloakAdapter.capabilities()` llama a `capabilitiesOf(this.name)` sin lista de operaciones no soportadas. Por eso `GET /capabilities` marca `users.identities` como disponible, aunque desvincular la identidad nativa responde 501. El comentario de la clase también habla de operaciones 501 que hoy no aplican. Conviene declarar las no soportadas.
2. **Auditoría de export con outcome fijo.** `AuditController.exportCsv` registra `audit.export` en `finally` con `outcome: 'success'`, aunque el stream haya fallado o el cliente se haya desconectado (`res.destroyed`). Debería reflejar el resultado real.
3. **Brecha de trazabilidad fuera de admin.** Las mutaciones de admin pasan por `@Audit` y quedan en `audit_event`. Pero la API interna de auth-bff (`/internal/*`) no registra auditoría de administración: sólo los eventos de login en `login_event`. Cualquier cambio hecho directamente contra esa API (sin pasar por admin) no deja rastro en la auditoría central.
4. **Settings informativos sin consumidor.** `security.sessionIdleMinutes`, `security.passwordMinLength` y `audit.retentionDays` se pueden guardar, pero ningún servicio del ecosistema los lee (auth-bff usa sus propias variables de entorno y no existe job de retención). El historial da una falsa sensación de configuración efectiva. `GET /internal/settings` no tiene consumidores en los repos de este alcance.
5. **Dependencia de `AUTH_INTERNAL_URL` sin validar prefijo.** La configuración acepta cualquier URL válida. Una URL sin `/api/auth/v1/internal` no falla al arrancar y los errores aparecen sólo en runtime como 404.
