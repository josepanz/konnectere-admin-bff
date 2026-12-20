import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { activeTelemetry, TelemetryService } from '@konnectere/bff-kit';
import { createApp, GLOBAL_PREFIX } from '../../src/app.js';
import { FakeRedis, SERVICE_KEY } from '../support/fakes.js';

const baseEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  SERVICE_API_KEYS: `auth-bff:${createHash('sha256').update(SERVICE_KEY).digest('hex')}`,
  IDENTITY_ADMIN_ADAPTER: 'keycloak',
  KEYCLOAK_BASE_URL: 'http://kc.test',
  KEYCLOAK_REALM: 'acme',
  KEYCLOAK_ADMIN_CLIENT_ID: 'admin',
  KEYCLOAK_ADMIN_CLIENT_SECRET: 'secret',
  DATA_AUDIT_ENABLED: 'false',
};
// Puerto 9 (discard) en loopback: el exporter nunca llega a una red real; lo que no pueda exportar se descarta al apagar.
const OTEL_ON = {
  OTEL_ENABLED: 'true',
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
  OTEL_SERVICE_VERSION: '0.0.0-test',
};

describe('TelemetryModule (OpenTelemetry opcional)', () => {
  let app: NestExpressApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('apagado por defecto: la app arranca igual y no carga el SDK', async () => {
    app = await createApp({ env: baseEnv, redis: new FakeRedis() });
    await app.init();
    expect(app.get(TelemetryService).enabled).toBe(false);
    expect(activeTelemetry()).toBeUndefined();
    expect((await request(app.getHttpServer()).get(`/${GLOBAL_PREFIX}/health`)).status).toBe(200);
  });

  it('encendido desde el env de la app (no process.env): arranca el SDK y lo apaga con close()', async () => {
    expect(process.env.OTEL_ENABLED).toBeUndefined();
    app = await createApp({ env: { ...baseEnv, ...OTEL_ON }, redis: new FakeRedis() });
    await app.init();
    const telemetry = app.get(TelemetryService);
    expect(telemetry.enabled).toBe(true);
    expect(telemetry.config).toMatchObject({
      serviceName: 'admin-bff',
      serviceVersion: '0.0.0-test',
      endpoint: 'http://127.0.0.1:9',
    });
    expect(activeTelemetry()).toBeDefined();
    const res = await request(app.getHttpServer()).get(`/${GLOBAL_PREFIX}/health`);
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBeTruthy();

    await app.close();
    app = undefined;
    expect(activeTelemetry()).toBeUndefined();
  });
});
