# Implementación de konnectere-admin-bff

Guía paso a paso: levantar en local, migrar, desplegar en Kubernetes, integrar otro BFF por M2M y agregar un endpoint.

Referencias: [ADR 0013 (migraciones como Job e imagen mínima)](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0013-migraciones-como-job-e-imagen-minima.md),
[ADR 0004 (sesión Redis, cookie, CSRF)](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0004-sesion-redis-cookie-csrf.md),
[ADR 0005 (permisos)](https://github.com/konnectere/konnectere-platform/blob/develop/docs/adr/0005-permisos.md).

---

## 1. Requisitos

| Herramienta           | Versión            | Para qué                                                                           |
| --------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| Node.js               | `>= 24` (`.nvmrc`) | Runtime.                                                                           |
| pnpm                  | `12.29.0`          | **Único gestor de paquetes.**                                                      |
| Docker Desktop        | reciente           | Stack local y build (opcional).                                                    |
| GitHub CLI (`gh`)     | autenticado        | Token con `read:packages` para `@konnectere/*`.                                    |
| `konnectere-auth-bff` | corriendo          | Emite las sesiones y responde la API interna de identidad (adaptador por defecto). |

Este BFF **no emite sesiones**: para probar un flujo real hace falta iniciar sesión contra auth-bff en el mismo Redis (o con las mismas claves JWE).

---

## 2. Levantar en local

### 2.1 Infraestructura

```bash
cd ../konnectere-platform/compose
docker compose --profile infra --profile idp up -d   # Postgres, Redis y el IdP de desarrollo
```

Luego levantar **auth-bff** (ver su guía, `docs/guide/implementacion.md`), porque admin depende de su API interna para identidad.

### 2.2 Dependencias y configuración

```bash
cd konnectere-admin-bff
env "npm_config_//npm.pkg.github.com/:_authToken=$(gh auth token)" pnpm install
cp .env.template .env
```

Completar en `.env`:

- `DATABASE_URL` a una base `konnectere_admin` (no compartir con auth).
- `AUTH_INTERNAL_URL=http://localhost:3001/api/auth/v1/internal` y `AUTH_SERVICE_API_KEY` (la clave en claro que auth tiene hasheada).
- `SESSION_STRATEGY` y `REDIS_URL` **iguales** a los de auth-bff.

### 2.3 Migrar

```bash
pnpm db:migrate        # prisma migrate deploy (idempotente)
```

Este BFF **no tiene script `db:seed`**. Las settings usan los defaults del código hasta que se guarden. Para tener un usuario con permisos de administración, crearlo en auth-bff y asignarle el rol con `platform:admin` (o los `admin:*` necesarios).

### 2.4 Ejecutar

```bash
pnpm dev               # tsc --watch + node --watch dist/main.js
# o
pnpm build && pnpm start
```

Verificación:

```bash
curl -s http://localhost:3002/api/admin/v1/health
curl -s http://localhost:3002/api/admin/v1/health/ready
```

Las rutas de usuario requieren cookie `knx_sid` (ver `endpoints.md`). Swagger: `http://localhost:3002/api/admin/v1/docs` si `SWAGGER_ENABLED=true`.

### 2.5 Contenedor

```bash
NPM_TOKEN=$(gh auth token) docker compose up --build
```

Puerto del host `3002` → contenedor `3000`. El `docker-compose.yml` usa `host.docker.internal` (en Linux, agregar `extra_hosts`).

### 2.6 Pruebas

```bash
pnpm lint
pnpm typecheck
pnpm test                                                  # unit + integration + e2e + cobertura
pnpm exec vitest run --project e2e test/e2e/admin.e2e.test.ts
```

Los e2e usan fakes (`test/support/fakes.ts`, función `loginAs` para simular sesión con permisos) y un servidor HTTP fake de guardian (`test/support/fake-guardian.ts`).

Los tests de integración (`test/integration/*.int.test.ts`) necesitan Postgres con las migraciones aplicadas y `TEST_DATABASE_URL`; sin esa variable se omiten. En el CI corren contra un service container de Postgres 18 (`.github/workflows/ci.yml`). No hace falta Docker local para el resto de los tests.

---

## 3. Migraciones (ADR 0013)

1. El runtime **no migra**. La migración corre desde el target `migrate` de la misma imagen (`prisma migrate deploy`), publicado como `ghcr.io/konnectere/konnectere-admin-bff-migrate`.
2. En Kubernetes es un **Job** (`k8s/components/migrate/job-migrate.yaml`), incluido por cada overlay. El pipeline borra el Job anterior, aplica sólo el Job, espera a que termine y luego aplica el resto. Si el Job falla, el Deployment no se toca.
3. Migraciones **expandir/contraer**: compatibles con la versión anterior de la app durante el rollout.
4. Migraciones nuevas sólo con `pnpm db:migrate:dev` en local. Nunca resetear bases compartidas.

Las tablas actuales son `audit_event` (append-only: un trigger impide `UPDATE` y `DELETE`), `setting` y `setting_history`.

---

## 4. Desplegar en Kubernetes con kustomize

### 4.1 Estructura

```
k8s/
  base/                              Deployment, Service, HPA, PDB, NetworkPolicy, ConfigMap, ServiceAccount, secret.example.yaml
  components/migrate/                Job de migración y su NetworkPolicy (DNS y 5432)
  overlays/develop|qa|production/    resources: ../../base ; components: ../../components/migrate
```

### 4.2 Secret (fuera del repo)

Crear `konnectere-admin-bff-secrets` con las claves de `k8s/base/secret.example.yaml`: `DATABASE_URL`, `REDIS_URL`, `SERVICE_API_KEYS`, `AUTH_SERVICE_API_KEY`, y las de Keycloak si se usa ese adaptador. **No commitear valores.**

### 4.3 Orden de despliegue (manual, equivalente al pipeline)

1. `kubectl delete job konnectere-admin-bff-migrate --ignore-not-found`
2. Aplicar **sólo** el documento `Job` del render (`kubectl kustomize k8s/overlays/<env> > "$(mktemp)"`) y `kubectl wait --for=condition=complete job/konnectere-admin-bff-migrate --timeout=300s`.
3. `kubectl apply -k k8s/overlays/<env>`
4. `kubectl rollout status deployment/konnectere-admin-bff`

El pipeline (`deploy.yml`) hace este orden automáticamente; el comando `apply -k` suelto aplicaría Job y Deployment a la vez.

### 4.4 Consideraciones de red

- `AUTH_INTERNAL_URL` apunta al Service de auth dentro del cluster (con prefijo y `/internal`).
- `SYSTEM_MODULES` consulta `/health/ready` de cada BFF: la NetworkPolicy de egreso debe permitir esos destinos.
- Para el adaptador `keycloak`, el egreso debe llegar al origen de Keycloak.
- Los BFF que relayan auditoría llegan a admin-bff por `/internal/data-changes` y `/internal/audit-events` (ingreso desde pods `part-of: konnectere`, ya permitido). Si se verifican desde admin-bff (`AUDIT_DATA_SOURCES`), el egreso hacia ellos también está cubierto.
- guardian como fuente de auditoría: egreso HTTPS hacia `GUARDIAN_ISSUER`; fuera del cluster, abrir la regla `ipBlock` comentada en `k8s/base/networkpolicy.yaml` en el overlay. Ver [guardian.md](./guardian.md).
- `DATA_AUDIT_ENABLED=true` en producción y la migración `20261214000100_data_audit` (corre con el Job `migrate`).

---

## 5. Integrarse con otro BFF por M2M

Admin expone dos superficies M2M:

- **Entrante** `POST /internal/audit-events` (auditoría de otros BFF) y `GET /internal/settings` (valores efectivos).
- **Saliente** hacia auth-bff (`AUTH_SERVICE_API_KEY`) para administrar identidades.

Para que **otro BFF** (por ejemplo `konnectere-crm-bff`) registre auditoría en admin:

1. Elegir un id: `crm`.
2. Generar la clave y su hash:
   ```bash
   read -rs KEY && printf '%s' "$KEY" | sha256sum | cut -d' ' -f1 && unset KEY
   ```
3. Agregar `crm:<hash>` a `SERVICE_API_KEYS` de **admin-bff** (separado por coma).
4. Configurar el consumidor con la clave en claro y la URL completa del endpoint: en CRM, `AUDIT_ADAPTER=http`, `AUDIT_URL=<origen>/api/admin/v1/internal/audit-events` y `AUDIT_API_KEY=<clave>`.
5. Probar:
   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST "$ADMIN/internal/audit-events" \
     -H "X-Api-Key: $API_KEY" -H 'Idempotency-Key: smoke-000000000001' -H 'Content-Type: application/json' \
     -d '{"actor":{"userId":"u-1","provider":"local"},"action":"smoke.check","resource":{"type":"smoke"},"module":"crm","outcome":"success","occurredAt":"2026-12-12T12:00:00.000Z"}'
   # 201 la primera vez; 200 si se repite con la misma Idempotency-Key y el mismo cuerpo; 409 si el cuerpo cambia.
   ```
6. **Idempotencia obligatoria**: `Idempotency-Key` de 8 a 128 caracteres `[A-Za-z0-9._:-]`. Usar una clave estable por evento (por ejemplo, el id del registro + la acción).
7. **Red**: la NetworkPolicy de admin debe permitir el tráfico desde el namespace del consumidor.

Cliente de ejemplo (TypeScript, Node 24):

```ts
export async function reportAudit(
  baseUrl: string,
  apiKey: string,
  eventKey: string,
  body: unknown,
): Promise<number> {
  const response = await fetch(`${baseUrl}/internal/audit-events`, {
    method: 'POST',
    headers: {
      'X-Api-Key': apiKey,
      'Idempotency-Key': eventKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
  if (response.status >= 500) throw new Error(`admin-bff respondió ${response.status}`); // reintentar con backoff
  return response.status; // 201 nuevo, 200 duplicado, 409 cuerpo distinto
}
```

---

## 6. Agregar un endpoint nuevo (patrón del repo)

Patrón: **controller** (`@UserAuth()` + `@RequirePermissions` + `@Audit` si muta) → **DTO** (Zod + `parseOrBadRequest`) → **service** (reglas y `definitions`) → **test e2e** con el harness de `test/e2e/admin.e2e.test.ts`.

El ejemplo es **ilustrativo** (no existe en el repo). Agrega `POST /api/admin/v1/settings/:key/validate`, que valida un valor contra el esquema de una clave **sin guardarlo**. Es de sólo lectura: no audita y requiere `admin:settings.read`.

### 6.1 DTO (`src/settings/settings.controller.ts`, junto a `putBody`)

```ts
const validateBody = z.object({ value: z.unknown() }).strict();
```

### 6.2 Service (`src/settings/settings.service.ts`)

Usar el método privado `definition(key)` que ya valida la clave (lanza 404 si no existe):

```ts
validate(key: string, value: unknown): { valid: true } | { valid: false; errors: string[] } {
  const parsed = this.definition(key).schema.safeParse(value);
  if (parsed.success) return { valid: true };
  return {
    valid: false,
    errors: parsed.error.issues.map((issue) => `value: ${issue.message}`),
  };
}
```

### 6.3 Controller (`src/settings/settings.controller.ts`)

```ts
@Post(':key/validate')
@HttpCode(200)
@RequirePermissions('admin:settings.read')
@ApiOperation({ summary: 'Valida un valor contra el esquema de la clave sin guardarlo' })
validate(@Param('key') key: string, @Body() body: unknown) {
  return this.settings.validate(key, parseOrBadRequest(validateBody, body).value);
}
```

Respuestas: `200 { valid: true }` o `200 { valid: false, errors: ["value: ..."] }`. `404` si la clave no existe. `401` sin sesión. `403` sin permiso o sin CSRF (`POST` es método no seguro: el header `X-CSRF-Token` es obligatorio aunque no escriba).

### 6.4 Test e2e (`test/e2e/admin.e2e.test.ts`, dentro de `describe('settings')`)

```ts
it('validate: informa si el valor cumple el esquema sin guardarlo', async () => {
  const s = loginAs(h.redis, ['admin:settings.read'], 'admin-validate');
  const auth = (r: request.Test) => r.set('Cookie', s.cookie).set('X-CSRF-Token', s.csrf);

  const ok = await auth(http.post(`${B}/settings/security.sessionIdleMinutes/validate`))
    .send({ value: 60 })
    .expect(200);
  expect(ok.body).toEqual({ valid: true });

  const bad = await auth(http.post(`${B}/settings/security.sessionIdleMinutes/validate`))
    .send({ value: 2 })
    .expect(200);
  expect(bad.body.valid).toBe(false);
});

it('validate: sin permiso responde 403', async () => {
  const s = loginAs(h.redis, [], 'sin-permiso');
  await http
    .post(`${B}/settings/security.sessionIdleMinutes/validate`)
    .set('Cookie', s.cookie)
    .set('X-CSRF-Token', s.csrf)
    .send({ value: 60 })
    .expect(403);
});
```

Ejecutar:

```bash
pnpm exec vitest run --project e2e test/e2e/admin.e2e.test.ts
pnpm lint && pnpm typecheck
```

Antes del PR: agregar el endpoint al índice y a `endpoints.md` (con conteo actualizado), y usar un commit `feat:` (Conventional Commits).
