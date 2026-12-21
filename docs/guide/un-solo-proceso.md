# Un solo proceso: `createApp`

Además de arrancar con su propio `main.ts` (modo normal: un proceso por BFF), **konnectere-admin-bff** expone una librería para
montarse dentro de un proceso que aloja varios BFF (modo _allinone_, pensado para free-tier). El comportamiento del
modo normal no cambia: `main.ts` ahora solo llama a `createApp()` y `listen`.

## Entrypoint

`package.json` declara `exports["./app"]` → `dist/app.js` (tipos en `dist/app.d.ts`). Se necesita haber corrido `build`.

```ts
import { createApp, AppModule, loadConfig, GLOBAL_PREFIX } from 'konnectere-admin-bff/app';

const app = await createApp({
  env: { ...process.env, DATABASE_URL: process.env.ACME_DATABASE_URL }, // config propia, sin pisar process.env
  prefix: 'api/admin/v1', // opcional; este es el default
});
await app.init(); // sin listen: el host decide cómo exponerla
const handler = app.getHttpAdapter().getInstance(); // la app Express, para montarla en un host
// ... al terminar: await app.close()
```

## Firma

```ts
interface CreateAppOptions extends AppModuleOptions {
  env?: Record<string, string | undefined>; // por defecto process.env
  prefix?: string; // prefijo global; por defecto GLOBAL_PREFIX = 'api/admin/v1'
  logger?: LoggerService; // logger del host; por defecto pino (LOG_LEVEL)
  adapter?: 'express'; // único adaptador soportado
  // + opciones de AppModule: `redis` (cliente ya creado; si falta se crea desde `REDIS_URL`)
}
function createApp(options?: CreateAppOptions): Promise<NestExpressApplication>;
```

`createApp` aplica lo mismo que `main.ts` (`configureApp`): pino, `helmet`, cabecera de versión, prefijo global,
Swagger si `SWAGGER_ENABLED`, `enableShutdownHooks()`, y los pipes, filtros, guards (sesión, CSRF, rate limit) y cookies
que ya registra `AppModule`. **No** llama a `listen`. También se exportan `AppModule`, `AppModuleOptions`, `loadConfig`
(la _config factory_, `loadConfig(env)` valida y devuelve la configuración), `APP_CONFIG`, `AppConfig` y `GLOBAL_PREFIX`.

## Convivencia con otros BFF en el mismo proceso

Revisado en el código; lo que hay que saber:

- **Configuración:** nada del `src` lee `process.env` salvo `loadConfig()` por defecto y `NODE_ENV` en un guard de test.
  Pasá siempre `env` a `createApp` (variables como `PORT`, `DATABASE_URL`, `REDIS_URL` o `SERVICE_API_KEYS` se llaman
  igual en todos los BFF y no pueden compartirse).
- **Estado global:** no hay `globalThis` ni singletons propios. El cliente Prisma generado asigna `globalThis.__dirname`
  (siempre al directorio de su propio `generated/`) pero el runtime de Prisma 7 no lo lee (motor en wasm embebido), así que
  no colisiona. `AsyncLocalStorage` de auditoría (`@konnectere/bff-kit`) es un singleton del módulo, pero cada
  request/transacción abre su propio contexto con `run()`: compartirlo entre BFF es seguro.
- **Señales:** cada app llama `enableShutdownHooks()` y registra sus listeners de `SIGTERM`/`SIGINT`; con muchos BFF puede
  aparecer el aviso `MaxListenersExceededWarning` (inocuo). El host puede cerrar cada app en orden con `app.close()`.
- **Base y Redis:** cada BFF abre su propio pool de Postgres (su `DATABASE_URL`); la sesión (`knx:sess:<sid>`) y la cookie
  `knx_sid` son compartidas **a propósito** entre BFF, así que apuntan al mismo Redis. Con `redis` se puede inyectar el mismo cliente.
- **Timers:** retención de auditoría, ancla y self-relay usan `setTimeout`/`setInterval` (`unref()` o limpiados en `onModuleDestroy`); no hay `@nestjs/schedule`. El self-relay se apaga con `NODE_ENV=test`.
- **Locks:** `pg_advisory_xact_lock(hashtext('knx.audit_event_chain'))` y `pg_try_advisory_xact_lock(hashtext('knx.data_audit_self_relay'))`: claves por texto, únicas de este BFF.
- **Una sola base Postgres:** los advisory locks son **por base de datos, no por esquema**. Los rangos y claves de
  arriba no se superponen entre BFF (auth/admin usan claves `hashtext('knx.*')`, crm `73xx`, content `7_340_1xx`), por lo que
  pueden compartir base sin excluirse. Cualquier lock nuevo debe respetar su rango.

## Prueba

`test/e2e/create-app.e2e.test.ts` construye la app con `createApp` (sin `listen`, con Redis falso) y comprueba el
prefijo por defecto, un prefijo propio y que la fábrica de config y `AppModule` están exportados.
