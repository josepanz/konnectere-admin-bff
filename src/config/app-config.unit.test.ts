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
