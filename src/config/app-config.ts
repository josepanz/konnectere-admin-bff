import {
  cookieSettingsFromEnv,
  type CookieSettings,
  type DataAuditConfig,
  dataAuditConfigFromEnv,
  originPolicyFromEnv,
  type OriginPolicy,
  parseServiceApiKeys,
} from '@konnectere/bff-kit';
import { z } from 'zod';
import { stripTrailingSlashes } from '../common/strip-slashes.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

const list = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

/** Vacío (`VAR=`) equivale a no definida: así un ConfigMap con valores en blanco no rompe el arranque. */
const blankIsUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.stringbool().default(false),
  SWAGGER_ENABLED: z.stringbool().optional(),

  DATABASE_URL: z.string().min(1),

  SESSION_STRATEGY: z.enum(['redis', 'jwt']).default('redis'),
  REDIS_URL: z.string().optional(),
  SESSION_JWT_KEYS: z.string().optional(),
  SESSION_JWT_ACTIVE_KID: z.string().optional(),
  SESSION_JWT_MAX_BYTES: z.coerce.number().int().positive().optional(),

  RATE_LIMIT_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),

  SERVICE_API_KEYS: z.string().optional(),

  IDENTITY_ADMIN_ADAPTER: z.enum(['konnectere-auth', 'keycloak']).default('konnectere-auth'),
  IDENTITY_HTTP_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
  IDENTITY_HTTP_RETRIES: z.coerce.number().int().min(0).max(3).default(1),

  AUTH_INTERNAL_URL: z.url().optional(),
  AUTH_SERVICE_API_KEY: z.string().min(8).optional(),

  KEYCLOAK_BASE_URL: z.url().optional(),
  KEYCLOAK_REALM: z.string().min(1).optional(),
  KEYCLOAK_ADMIN_CLIENT_ID: z.string().min(1).optional(),
  KEYCLOAK_ADMIN_CLIENT_SECRET: z.string().min(1).optional(),
  KEYCLOAK_PERMISSION_CLIENTS: list.optional(),

  SYSTEM_MODULES: z.string().default(''),
  SYSTEM_HEALTH_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),

  AUDIT_EXPORT_MAX_ROWS: z.coerce.number().int().positive().default(100_000),
  /** Cada cuántos minutos se purga la auditoría vencida según `audit.retentionDays` (0 = desactivada). */
  AUDIT_PURGE_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(10_080).default(360),

  // Ecosistema de auditoría (todo opcional: sin variables, sólo rige la auditoría propia de konnectere).
  /** Tope de filas del CSV `GET /audit/events/export` (el cuerpo sale truncado con `X-Truncated: true`). */
  AUDIT_CSV_MAX_ROWS: z.coerce.number().int().min(1).max(100_000).default(10_000),
  /** Tope de versiones que se cargan para reconstruir el historial de un registro. */
  AUDIT_RECORD_HISTORY_MAX: z.coerce.number().int().min(10).max(50_000).default(5000),
  /** Tamaño máximo (KB) del cuerpo JSON; los lotes del ingest de cambios de datos son más grandes que el default de 100 KB. */
  INGEST_MAX_BODY_KB: z.coerce.number().int().min(100).max(20_480).default(2048),
  /** Plantilla de enlace a logs con `{traceId}` (Grafana/Loki/Kibana); vacío = sin enlace. */
  LOGS_URL_TEMPLATE: z.string().optional(),
  /** BFF que relayan datos: `id=url[,id=url]` con la URL base interna de su `/internal/data-audit`. */
  AUDIT_DATA_SOURCES: z.string().default(''),
  /** API keys salientes para consultar/verificar esas fuentes: `id:key[,id:key]`. */
  AUDIT_DATA_SOURCES_API_KEYS: z.string().default(''),
  AUDIT_DATA_SOURCE_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
  /** Fuentes externas activas (hoy sólo `guardian`). Vacío = ninguna. */
  AUDIT_EXTERNAL_SOURCES: list.default([]),
  /** Cada cuánto se ancla la cadena de auditoría de datos (ms; 0 = desactivado). Default 1 h. */
  DATA_AUDIT_ANCHOR_INTERVAL_MS: z.coerce.number().int().min(0).default(3_600_000),
  GUARDIAN_ISSUER: z.preprocess(blankIsUndefined, z.url().optional()),
  GUARDIAN_TENANT_ID: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  GUARDIAN_CLIENT_ID: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  GUARDIAN_CLIENT_SECRET: z.preprocess(blankIsUndefined, z.string().min(1).optional()),
  /** Scope(s) pedidos en el client credentials (opcional, separados por espacio). */
  GUARDIAN_SCOPE: z.string().optional(),
  GUARDIAN_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
  /** Fallos consecutivos que abren el circuito de guardian. */
  GUARDIAN_BREAKER_FAILURES: z.coerce.number().int().min(1).max(100).default(3),
  /** Cuánto permanece abierto el circuito antes de reintentar. */
  GUARDIAN_BREAKER_COOLDOWN_MS: z.coerce.number().int().min(1000).max(3_600_000).default(30_000),
});

/** Ruta obligatoria de la API interna de auth-bff (prefijo global + `/internal`). */
export const AUTH_INTERNAL_PATH = '/api/auth/v1/internal';

export type IdentityAdapterName = 'konnectere-auth' | 'keycloak';

export interface SystemModuleConfig {
  id: string;
  url: string;
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  logLevel: string;
  trustProxy: boolean;
  swaggerEnabled: boolean;
  databaseUrl: string;
  /** Cookies del ecosistema (`COOKIE_PREFIX`, `COOKIE_SECURE`, `COOKIE_DOMAIN`): las mismas que emite auth-bff. */
  cookies: CookieSettings;
  /** Orígenes aceptados en mutaciones con sesión (`ALLOWED_ORIGINS` o el de `APP_BASE_URL`, `CSRF_ALLOW_SAME_SITE`). */
  origins: OriginPolicy;
  session: {
    strategy: 'redis' | 'jwt';
    redisUrl?: string;
    jwtKeys: { kid: string; secret: string }[];
    jwtActiveKid?: string;
    jwtMaxBytes?: number;
  };
  rateLimit: { ttlMs: number; max: number };
  serviceKeys: ReadonlyMap<string, string>;
  identity: {
    adapter: IdentityAdapterName;
    timeoutMs: number;
    retries: number;
    auth?: { baseUrl: string; apiKey: string };
    keycloak?: {
      baseUrl: string;
      realm: string;
      clientId: string;
      clientSecret: string;
      permissionClients: string[];
    };
  };
  systemModules: SystemModuleConfig[];
  systemHealthTimeoutMs: number;
  auditExportMaxRows: number;
  auditPurgeIntervalMinutes: number;
  auditCsvMaxRows: number;
  auditRecordHistoryMax: number;
  ingestMaxBodyKb: number;
  logsUrlTemplate?: string;
  /** Fuentes de datos que relayan (configuradas; las no configuradas se descubren por ingest). */
  auditDataSources: AuditDataSourceConfig[];
  auditDataSourceTimeoutMs: number;
  guardian?: GuardianConfig;
  /** Avisos de configuración incompleta (se loguean al arrancar; no impiden arrancar). */
  auditWarnings: string[];
  /**
   * Auditoría de datos de las tablas propias (bff-kit). El relay de admin-bff es siempre interno (copia directa a
   * `data_change`) y sus eventos se escriben directo: `relay.url` y `events` de esta config no se usan.
   */
  dataAudit: DataAuditConfig;
  dataAuditAnchorIntervalMs: number;
}

export interface AuditDataSourceConfig {
  id: string;
  /** URL base interna del `/internal/data-audit` del BFF (sin `/` final). */
  url: string;
  apiKey?: string;
}

export interface GuardianConfig {
  issuer: string;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  timeoutMs: number;
  breakerFailures: number;
  breakerCooldownMs: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function parseJwtKeys(raw: string | undefined): { kid: string; secret: string }[] {
  return (raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf(':');
      if (index <= 0) {
        throw new ConfigError('SESSION_JWT_KEYS debe tener el formato kid:secret[,kid:secret]');
      }
      return { kid: part.slice(0, index), secret: part.slice(index + 1) };
    });
}

function parseModules(raw: string, variable = 'SYSTEM_MODULES'): SystemModuleConfig[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf('=');
      const id = index > 0 ? part.slice(0, index).trim() : '';
      const url = index > 0 ? part.slice(index + 1).trim() : '';
      if (!/^[a-z][a-z0-9-]*$/.test(id) || !/^https?:\/\//.test(url)) {
        throw new ConfigError(`${variable} debe tener el formato id=url[,id=url]`);
      }
      return { id, url: stripTrailingSlashes(url) };
    });
}

function parseDataSources(urls: string, keys: string): AuditDataSourceConfig[] {
  const apiKeys = new Map<string, string>();
  for (const part of keys
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)) {
    const index = part.indexOf(':');
    if (index <= 0)
      throw new ConfigError('AUDIT_DATA_SOURCES_API_KEYS debe tener el formato id:key[,id:key]');
    apiKeys.set(part.slice(0, index), part.slice(index + 1));
  }
  return parseModules(urls, 'AUDIT_DATA_SOURCES').map(({ id, url }) => {
    const apiKey = apiKeys.get(id);
    return { id, url, ...(apiKey ? { apiKey } : {}) };
  });
}

function buildGuardian(e: Env, warnings: string[]): GuardianConfig | undefined {
  const wanted = e.AUDIT_EXTERNAL_SOURCES;
  for (const name of wanted) {
    if (name !== 'guardian')
      warnings.push(`AUDIT_EXTERNAL_SOURCES: fuente desconocida "${name}" (se ignora)`);
  }
  if (!wanted.includes('guardian')) return undefined;
  const missing = (
    [
      ['GUARDIAN_ISSUER', e.GUARDIAN_ISSUER],
      ['GUARDIAN_TENANT_ID', e.GUARDIAN_TENANT_ID],
      ['GUARDIAN_CLIENT_ID', e.GUARDIAN_CLIENT_ID],
      ['GUARDIAN_CLIENT_SECRET', e.GUARDIAN_CLIENT_SECRET],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    warnings.push(`guardian queda desactivado: faltan ${missing.join(', ')}`);
    return undefined;
  }
  return {
    issuer: stripTrailingSlashes(e.GUARDIAN_ISSUER as string),
    tenantId: e.GUARDIAN_TENANT_ID as string,
    clientId: e.GUARDIAN_CLIENT_ID as string,
    clientSecret: e.GUARDIAN_CLIENT_SECRET as string,
    ...(e.GUARDIAN_SCOPE?.trim() ? { scope: e.GUARDIAN_SCOPE.trim() } : {}),
    timeoutMs: e.GUARDIAN_TIMEOUT_MS,
    breakerFailures: e.GUARDIAN_BREAKER_FAILURES,
    breakerCooldownMs: e.GUARDIAN_BREAKER_COOLDOWN_MS,
  };
}

function buildLogsTemplate(raw: string | undefined, warnings: string[]): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (!value.includes('{traceId}')) {
    warnings.push('LOGS_URL_TEMPLATE no contiene {traceId}: se ignora');
    return undefined;
  }
  return value;
}

type Env = z.infer<typeof envSchema>;

function parseEnv(env: Record<string, string | undefined>): Env {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new ConfigError(`Configuración inválida:\n- ${issues.join('\n- ')}`);
  }
  return parsed.data;
}

function buildSession(e: Env): AppConfig['session'] {
  if (e.SESSION_STRATEGY === 'redis' && !e.REDIS_URL) {
    throw new ConfigError('SESSION_STRATEGY=redis requiere REDIS_URL');
  }
  const jwtKeys = parseJwtKeys(e.SESSION_JWT_KEYS);
  if (e.SESSION_STRATEGY === 'jwt' && jwtKeys.length === 0) {
    throw new ConfigError('SESSION_STRATEGY=jwt requiere SESSION_JWT_KEYS');
  }
  return {
    strategy: e.SESSION_STRATEGY,
    ...(e.REDIS_URL ? { redisUrl: e.REDIS_URL } : {}),
    jwtKeys,
    ...(e.SESSION_JWT_ACTIVE_KID ? { jwtActiveKid: e.SESSION_JWT_ACTIVE_KID } : {}),
    ...(e.SESSION_JWT_MAX_BYTES ? { jwtMaxBytes: e.SESSION_JWT_MAX_BYTES } : {}),
  };
}

function parseKeys(raw: string | undefined): ReadonlyMap<string, string> {
  try {
    return parseServiceApiKeys(raw);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'SERVICE_API_KEYS inválida');
  }
}

function authIdentity(e: Env): NonNullable<AppConfig['identity']['auth']> {
  if (!e.AUTH_INTERNAL_URL || !e.AUTH_SERVICE_API_KEY) {
    throw new ConfigError(
      'IDENTITY_ADMIN_ADAPTER=konnectere-auth requiere AUTH_INTERNAL_URL y AUTH_SERVICE_API_KEY',
    );
  }
  const baseUrl = stripTrailingSlashes(e.AUTH_INTERNAL_URL);
  if (!new URL(baseUrl).pathname.endsWith(AUTH_INTERNAL_PATH)) {
    throw new ConfigError(
      `AUTH_INTERNAL_URL debe terminar en ${AUTH_INTERNAL_PATH} (p. ej. http://auth-bff:3001${AUTH_INTERNAL_PATH}); sin ese prefijo todas las llamadas darían 404`,
    );
  }
  return { baseUrl, apiKey: e.AUTH_SERVICE_API_KEY };
}

function keycloakIdentity(e: Env): NonNullable<AppConfig['identity']['keycloak']> {
  if (
    !e.KEYCLOAK_BASE_URL ||
    !e.KEYCLOAK_REALM ||
    !e.KEYCLOAK_ADMIN_CLIENT_ID ||
    !e.KEYCLOAK_ADMIN_CLIENT_SECRET
  ) {
    throw new ConfigError(
      'IDENTITY_ADMIN_ADAPTER=keycloak requiere KEYCLOAK_BASE_URL, KEYCLOAK_REALM, KEYCLOAK_ADMIN_CLIENT_ID y KEYCLOAK_ADMIN_CLIENT_SECRET',
    );
  }
  return {
    baseUrl: stripTrailingSlashes(e.KEYCLOAK_BASE_URL),
    realm: e.KEYCLOAK_REALM,
    clientId: e.KEYCLOAK_ADMIN_CLIENT_ID,
    clientSecret: e.KEYCLOAK_ADMIN_CLIENT_SECRET,
    permissionClients: e.KEYCLOAK_PERMISSION_CLIENTS ?? [],
  };
}

function buildIdentity(e: Env): AppConfig['identity'] {
  const identity: AppConfig['identity'] = {
    adapter: e.IDENTITY_ADMIN_ADAPTER,
    timeoutMs: e.IDENTITY_HTTP_TIMEOUT_MS,
    retries: e.IDENTITY_HTTP_RETRIES,
  };
  if (e.IDENTITY_ADMIN_ADAPTER === 'konnectere-auth') identity.auth = authIdentity(e);
  else identity.keycloak = keycloakIdentity(e);
  return identity;
}

function buildDataAudit(env: Record<string, string | undefined>): DataAuditConfig {
  try {
    const base = dataAuditConfigFromEnv({
      ...env,
      AUDIT_SOURCE_ID: env.AUDIT_SOURCE_ID ?? 'konnectere',
    });
    return {
      ...base,
      relay: { ...base.relay, enabled: base.enabled },
      events: { ...base.events, enabled: false },
    };
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'DATA_AUDIT_* inválida');
  }
}

/** Cookies desde el `env` aislado de la app (en allinone se comparten entre módulos). */
function buildCookies(env: Record<string, string | undefined>): CookieSettings {
  try {
    return cookieSettingsFromEnv(env);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'COOKIE_* inválida');
  }
}

function buildOrigins(env: Record<string, string | undefined>): OriginPolicy {
  try {
    return originPolicyFromEnv(env);
  } catch (error) {
    throw new ConfigError(error instanceof Error ? error.message : 'ALLOWED_ORIGINS inválida');
  }
}

/** Valida el entorno y devuelve la configuración tipada. Lanza `ConfigError` con todos los problemas. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const e = parseEnv(env);
  const isProduction = e.NODE_ENV === 'production';
  const session = buildSession(e);
  const serviceKeys = parseKeys(e.SERVICE_API_KEYS);
  const identity = buildIdentity(e);
  const auditWarnings: string[] = [];
  const guardian = buildGuardian(e, auditWarnings);
  const logsUrlTemplate = buildLogsTemplate(e.LOGS_URL_TEMPLATE, auditWarnings);

  return {
    nodeEnv: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    swaggerEnabled: e.SWAGGER_ENABLED ?? !isProduction,
    databaseUrl: e.DATABASE_URL,
    cookies: buildCookies(env),
    origins: buildOrigins(env),
    session,
    rateLimit: { ttlMs: e.RATE_LIMIT_TTL_SECONDS * 1000, max: e.RATE_LIMIT_MAX },
    serviceKeys,
    identity,
    systemModules: parseModules(e.SYSTEM_MODULES),
    systemHealthTimeoutMs: e.SYSTEM_HEALTH_TIMEOUT_MS,
    auditExportMaxRows: e.AUDIT_EXPORT_MAX_ROWS,
    auditPurgeIntervalMinutes: e.AUDIT_PURGE_INTERVAL_MINUTES,
    auditCsvMaxRows: e.AUDIT_CSV_MAX_ROWS,
    auditRecordHistoryMax: e.AUDIT_RECORD_HISTORY_MAX,
    ingestMaxBodyKb: e.INGEST_MAX_BODY_KB,
    ...(logsUrlTemplate ? { logsUrlTemplate } : {}),
    auditDataSources: parseDataSources(e.AUDIT_DATA_SOURCES, e.AUDIT_DATA_SOURCES_API_KEYS),
    auditDataSourceTimeoutMs: e.AUDIT_DATA_SOURCE_TIMEOUT_MS,
    ...(guardian ? { guardian } : {}),
    auditWarnings,
    dataAudit: buildDataAudit(env),
    dataAuditAnchorIntervalMs: e.DATA_AUDIT_ANCHOR_INTERVAL_MS,
  };
}
