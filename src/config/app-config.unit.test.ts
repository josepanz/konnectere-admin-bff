import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './app-config.js';

const base = {
  DATABASE_URL: 'postgresql://u:p@h/db',
  REDIS_URL: 'redis://h',
  AUTH_INTERNAL_URL: 'http://auth/api/auth/v1/internal/',
  AUTH_SERVICE_API_KEY: 'clave-larga-123',
};

describe('loadConfig', () => {
  it('aplica defaults y normaliza URLs', () => {
    const c = loadConfig(base);
    expect(c.port).toBe(3002);
    expect(c.identity.auth?.baseUrl).toBe('http://auth/api/auth/v1/internal');
    expect(c.swaggerEnabled).toBe(true);
    expect(loadConfig({ ...base, NODE_ENV: 'production' }).swaggerEnabled).toBe(false);
  });
  it('cookies y orígenes desde el env de la app (COOKIE_PREFIX, ALLOWED_ORIGINS, APP_BASE_URL)', () => {
    const c = loadConfig(base);
    expect(c.cookies).toEqual({ prefix: 'knx', secure: true });
    expect(c.origins).toEqual({ allowedOrigins: [], allowSameSite: false });
    const acme = loadConfig({
      ...base,
      COOKIE_PREFIX: 'acme',
      COOKIE_SECURE: 'false',
      COOKIE_DOMAIN: 'acme.test',
      APP_BASE_URL: 'https://app.acme.test/shell/',
      CSRF_ALLOW_SAME_SITE: 'true',
    });
    expect(acme.cookies).toEqual({ prefix: 'acme', secure: false, domain: 'acme.test' });
    expect(acme.origins).toEqual({
      allowedOrigins: ['https://app.acme.test'],
      allowSameSite: true,
    });
    expect(
      loadConfig({
        ...base,
        APP_BASE_URL: 'https://app.acme.test',
        ALLOWED_ORIGINS: 'https://x.acme.test',
      }).origins.allowedOrigins,
    ).toEqual(['https://x.acme.test']);
    expect(() => loadConfig({ ...base, COOKIE_PREFIX: 'Acme' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, COOKIE_SECURE: 'quizas' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ALLOWED_ORIGINS: 'no-es-url' })).toThrow(ConfigError);
  });
  it('AUTH_INTERNAL_URL exige el prefijo /api/auth/v1/internal', () => {
    for (const bad of ['http://auth', 'http://auth/api/auth/v1', 'http://auth/internal/']) {
      expect(() => loadConfig({ ...base, AUTH_INTERNAL_URL: bad })).toThrow(
        /\/api\/auth\/v1\/internal/,
      );
    }
    expect(
      loadConfig({ ...base, AUTH_INTERNAL_URL: 'http://gw/x/api/auth/v1/internal' }).identity.auth
        ?.baseUrl,
    ).toBe('http://gw/x/api/auth/v1/internal');
    // con keycloak la variable no se usa y no se valida
    expect(() =>
      loadConfig({
        ...base,
        AUTH_INTERNAL_URL: 'http://auth',
        IDENTITY_ADMIN_ADAPTER: 'keycloak',
        KEYCLOAK_BASE_URL: 'http://kc',
        KEYCLOAK_REALM: 'r',
        KEYCLOAK_ADMIN_CLIENT_ID: 'c',
        KEYCLOAK_ADMIN_CLIENT_SECRET: 's',
      }),
    ).not.toThrow();
  });
  it('exige datos del adaptador elegido', () => {
    expect(() => loadConfig({ DATABASE_URL: 'x', REDIS_URL: 'r' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, IDENTITY_ADMIN_ADAPTER: 'keycloak' })).toThrow(/KEYCLOAK/);
    const kc = loadConfig({
      ...base,
      IDENTITY_ADMIN_ADAPTER: 'keycloak',
      KEYCLOAK_BASE_URL: 'http://kc/',
      KEYCLOAK_REALM: 'r',
      KEYCLOAK_ADMIN_CLIENT_ID: 'c',
      KEYCLOAK_ADMIN_CLIENT_SECRET: 's',
      KEYCLOAK_PERMISSION_CLIENTS: 'crm, admin',
    });
    expect(kc.identity.keycloak).toMatchObject({
      baseUrl: 'http://kc',
      permissionClients: ['crm', 'admin'],
    });
  });
  it('valida sesión, claves de servicio y módulos', () => {
    expect(() => loadConfig({ ...base, REDIS_URL: '' })).toThrow(/REDIS_URL/);
    expect(() => loadConfig({ ...base, SESSION_STRATEGY: 'jwt' })).toThrow(/SESSION_JWT_KEYS/);
    expect(() =>
      loadConfig({ ...base, SESSION_STRATEGY: 'jwt', SESSION_JWT_KEYS: 'sinformato' }),
    ).toThrow(/kid:secret/);
    expect(
      loadConfig({
        ...base,
        SESSION_STRATEGY: 'jwt',
        SESSION_JWT_KEYS: 'k1:abc',
        SESSION_JWT_ACTIVE_KID: 'k1',
      }).session.jwtKeys,
    ).toHaveLength(1);
    expect(() => loadConfig({ ...base, SERVICE_API_KEYS: 'x:corto' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SYSTEM_MODULES: 'sin-url' })).toThrow(/SYSTEM_MODULES/);
    expect(
      loadConfig({ ...base, SYSTEM_MODULES: 'auth=http://a/b/,crm=http://c' }).systemModules,
    ).toEqual([
      { id: 'auth', url: 'http://a/b' },
      { id: 'crm', url: 'http://c' },
    ]);
  });
});

describe('loadConfig: ecosistema de auditoría', () => {
  const guardian = {
    AUDIT_EXTERNAL_SOURCES: 'guardian',
    GUARDIAN_ISSUER: 'https://guardian.example.test/',
    GUARDIAN_TENANT_ID: 't1',
    GUARDIAN_CLIENT_ID: 'cid',
    GUARDIAN_CLIENT_SECRET: 'sec',
  };

  it('sin variables nuevas: guardian desactivado y valores por defecto', () => {
    const c = loadConfig(base);
    expect(c.guardian).toBeUndefined();
    expect(c.logsUrlTemplate).toBeUndefined();
    expect(c.auditDataSources).toEqual([]);
    expect(c.auditCsvMaxRows).toBe(10_000);
    expect(c.auditRecordHistoryMax).toBe(5000);
    expect(c.ingestMaxBodyKb).toBe(2048);
    expect(c.dataAuditAnchorIntervalMs).toBe(3_600_000);
    expect(c.auditWarnings).toEqual([]);
    expect(c.dataAudit.source).toBe('konnectere');
    expect(c.dataAudit.events.enabled).toBe(false);
  });

  it('guardian con credenciales completas; incompleto se desactiva con aviso (no rompe)', () => {
    const on = loadConfig({ ...base, ...guardian, GUARDIAN_SCOPE: ' audit:read ' });
    expect(on.guardian).toMatchObject({
      issuer: 'https://guardian.example.test',
      tenantId: 't1',
      scope: 'audit:read',
      timeoutMs: 5000,
      breakerFailures: 3,
    });
    const partial = loadConfig({ ...base, ...guardian, GUARDIAN_CLIENT_SECRET: '' });
    expect(partial.guardian).toBeUndefined();
    expect(partial.auditWarnings[0]).toMatch(/GUARDIAN_CLIENT_SECRET/);
    expect(loadConfig({ ...base, AUDIT_EXTERNAL_SOURCES: 'otra' }).auditWarnings[0]).toMatch(
      /otra/,
    );
  });

  it('fuentes de datos con su API key y plantilla de logs validada', () => {
    const c = loadConfig({
      ...base,
      AUDIT_DATA_SOURCES:
        'crm-bff=http://crm/api/crm/v1/internal/data-audit/, content-bff=http://c/x',
      AUDIT_DATA_SOURCES_API_KEYS: 'crm-bff:k1',
      LOGS_URL_TEMPLATE: 'https://logs.example.test/?q={traceId}',
    });
    expect(c.auditDataSources).toEqual([
      { id: 'crm-bff', url: 'http://crm/api/crm/v1/internal/data-audit', apiKey: 'k1' },
      { id: 'content-bff', url: 'http://c/x' },
    ]);
    expect(c.logsUrlTemplate).toContain('{traceId}');
    expect(loadConfig({ ...base, LOGS_URL_TEMPLATE: 'https://x' }).auditWarnings[0]).toMatch(
      /traceId/,
    );
    expect(() => loadConfig({ ...base, AUDIT_DATA_SOURCES: 'mal' })).toThrow(/AUDIT_DATA_SOURCES/);
    expect(() => loadConfig({ ...base, AUDIT_DATA_SOURCES_API_KEYS: 'mal' })).toThrow(/id:key/);
  });

  it('DATA_AUDIT_*: valores inválidos se reportan como ConfigError; el relay sigue a la auditoría', () => {
    expect(() => loadConfig({ ...base, DATA_AUDIT_ENABLED: 'quizás' })).toThrow(ConfigError);
    const off = loadConfig({ ...base, DATA_AUDIT_ENABLED: 'false' });
    expect(off.dataAudit.relay.enabled).toBe(false);
    expect(loadConfig({ ...base, NODE_ENV: 'production' }).dataAudit.enabled).toBe(false);
    expect(
      loadConfig({ ...base, DATA_AUDIT_ANCHOR_INTERVAL_MS: '0' }).dataAuditAnchorIntervalMs,
    ).toBe(0);
  });
});
