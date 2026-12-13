import { parseServiceApiKeys } from '@konnectere/bff-kit';
import { z } from 'zod';
import { stripTrailingSlashes } from '../common/strip-slashes.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

const list = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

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

function parseModules(raw: string): SystemModuleConfig[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf('=');
      const id = index > 0 ? part.slice(0, index).trim() : '';
      const url = index > 0 ? part.slice(index + 1).trim() : '';
      if (!/^[a-z][a-z0-9-]*$/.test(id) || !/^https?:\/\//.test(url)) {
        throw new ConfigError('SYSTEM_MODULES debe tener el formato id=url[,id=url]');
      }
      return { id, url: stripTrailingSlashes(url) };
    });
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

/** Valida el entorno y devuelve la configuración tipada. Lanza `ConfigError` con todos los problemas. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const e = parseEnv(env);
  const isProduction = e.NODE_ENV === 'production';
  const session = buildSession(e);
  const serviceKeys = parseKeys(e.SERVICE_API_KEYS);
  const identity = buildIdentity(e);

  return {
    nodeEnv: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    swaggerEnabled: e.SWAGGER_ENABLED ?? !isProduction,
    databaseUrl: e.DATABASE_URL,
    session,
    rateLimit: { ttlMs: e.RATE_LIMIT_TTL_SECONDS * 1000, max: e.RATE_LIMIT_MAX },
    serviceKeys,
    identity,
    systemModules: parseModules(e.SYSTEM_MODULES),
    systemHealthTimeoutMs: e.SYSTEM_HEALTH_TIMEOUT_MS,
    auditExportMaxRows: e.AUDIT_EXPORT_MAX_ROWS,
    auditPurgeIntervalMinutes: e.AUDIT_PURGE_INTERVAL_MINUTES,
  };
}
