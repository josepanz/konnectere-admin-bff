import { createHash } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { cookieNames } from '@konnectere/bff-kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule, IDENTITY_FETCH } from '../../src/app.module.js';
import { AuditRepository } from '../../src/audit/audit.repository.js';
import { DataChangeRepository } from '../../src/audit/data-change.repository.js';
import { configureApp } from '../../src/bootstrap.js';
import { SettingsRepository } from '../../src/settings/settings.repository.js';
import { SYSTEM_FETCH } from '../../src/system/system.service.js';
import {
  FakeRedis,
  InMemoryAuditRepository,
  InMemoryDataChangeRepository,
  InMemorySettingsRepository,
  SERVICE_KEY,
  loginAs,
  ORIGIN,
} from '../support/fakes.js';

const B = '/api/admin/v1';
const AUTH = 'http://auth.test/api/auth/v1/internal';

function env(extra: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
    APP_BASE_URL: ORIGIN,
    SERVICE_API_KEYS: `auth-bff:${createHash('sha256').update(SERVICE_KEY).digest('hex')}`,
    IDENTITY_ADMIN_ADAPTER: 'konnectere-auth',
    AUTH_INTERNAL_URL: AUTH,
    AUTH_SERVICE_API_KEY: 'upstream-key-123',
    IDENTITY_HTTP_RETRIES: '0',
    SYSTEM_MODULES: 'auth=http://auth.test/api/auth/v1,crm=http://crm.test/api/crm/v1',
    AUDIT_EXPORT_MAX_ROWS: '1000',
    DATA_AUDIT_ENABLED: 'false',
    ...extra,
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

interface Harness {
  app: NestExpressApplication;
  redis: FakeRedis;
  audit: InMemoryAuditRepository;
  dataChanges: InMemoryDataChangeRepository;
  settings: InMemorySettingsRepository;
  upstream: ReturnType<typeof vi.fn>;
}

async function boot(extra: Record<string, string> = {}): Promise<Harness> {
  const redis = new FakeRedis();
  const audit = new InMemoryAuditRepository();
  const dataChanges = new InMemoryDataChangeRepository();
  const settings = new InMemorySettingsRepository();
  const upstream = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace('/api/auth/v1/internal', '');
    if (path === '/users' && init?.method === 'GET') {
      return json({ items: [{ id: 'u1', email: 'a@example.test' }], nextCursor: null });
    }
    if (path === '/users' && init?.method === 'POST') {
      return json({ user: { id: 'new-user-1', email: 'n@example.test' }, invitation: null }, 201);
    }
    if (path === '/users/boom/disable') return json({ detail: 'caído' }, 500);
    if (path === '/users/u1/sessions/revoke') return json({ detail: 'jwt no revoca' }, 409);
    if (path === '/users/u1/enable') return json(null, 204);
    if (path === '/roles' && init?.method === 'POST')
      return json({ id: 'r1', name: 'ventas' }, 201);
    if (path === '/roles') return json({ items: [{ id: 'r1', name: 'ventas', permissions: [] }] });
    if (path === '/permissions') return json({ items: [{ id: 'p1', name: 'crm:contacts.read' }] });
    return json({ detail: 'no encontrado' }, 404);
  });
  const systemFetch = vi.fn(async (url: string) => {
    if (url.startsWith('http://auth.test')) {
      return json({ status: 'ok' }, 200, { 'x-service-version': '1.1.0' });
    }
    return json(
      { status: 'error', error: { postgres: { status: 'down', message: 'sin db' } } },
      503,
    );
  });
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot({ env: env(extra), redis })],
  })
    .overrideProvider(AuditRepository)
    .useValue(audit)
    .overrideProvider(DataChangeRepository)
    .useValue(dataChanges)
    .overrideProvider(SettingsRepository)
    .useValue(settings)
    .overrideProvider(IDENTITY_FETCH)
    .useValue(upstream)
    .overrideProvider(SYSTEM_FETCH)
    .useValue(systemFetch)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, '9.9.9');
  await app.init();
  return { app, redis, audit, dataChanges, settings, upstream };
}

describe('admin-bff e2e', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;

  beforeEach(async () => {
    h = await boot();
    http = request(h.app.getHttpServer());
  });
  afterEach(async () => {
    await h.app.close();
  });

  const all = [
    'admin:users.read',
    'admin:users.write',
    'admin:roles.read',
    'admin:roles.write',
    'admin:permissions.read',
    'admin:permissions.write',
    'admin:audit.read',
    'admin:settings.read',
    'admin:settings.write',
    'admin:system.read',
  ];

  describe('seguridad', () => {
    it('401 problem+json sin sesión; 403 sin permiso; 403 sin CSRF', async () => {
      const none = await http.get(`${B}/users`).expect(401);
      expect(none.headers['content-type']).toContain('application/problem+json');
      const viewer = loginAs(h.redis, ['admin:audit.read']);
      await http.get(`${B}/users`).set('Cookie', viewer.cookie).expect(403);
      const writer = loginAs(h.redis, ['admin:users.write']);
      await http
        .post(`${B}/users`)
        .set('Cookie', writer.cookie)
        .send({ email: 'x@example.test', invite: true })
        .expect(403);
    });

    it('platform:admin satisface cualquier permiso', async () => {
      const root = loginAs(h.redis, ['platform:admin']);
      await http.get(`${B}/users`).set('Cookie', root.cookie).expect(200);
    });

    describe('origen en mutaciones con sesión (CSRF)', () => {
      // Body inválido: si pasa los guards responde 400 sin llamar al upstream; si el origen se rechaza, 403.
      const mutate = (s: { cookie: string; csrf: string }) =>
        http
          .post(`${B}/permissions`)
          .set('Cookie', s.cookie)
          .set('X-CSRF-Token', s.csrf)
          .send({ name: 'Mal.Formato' });

      it('Origin de APP_BASE_URL o same-origin pasan; ajeno, cross-site y sin cabeceras => 403', async () => {
        const s = loginAs(h.redis, all);
        await mutate(s).set('Origin', ORIGIN).expect(400);
        await mutate(s).set('Sec-Fetch-Site', 'same-origin').expect(400);
        const foreign = await mutate(s).set('Origin', 'https://evil.acme.test').expect(403);
        expect(foreign.headers['content-type']).toContain('application/problem+json');
        await mutate(s).set('Sec-Fetch-Site', 'cross-site').expect(403);
        await mutate(s).set('Sec-Fetch-Site', 'same-site').expect(403);
        await mutate(s).expect(403);
        expect(h.upstream).not.toHaveBeenCalled();
      });

      it('M2M (@ServiceToService) sin Origin ni cookie no pasa por la validación de origen', async () => {
        await http
          .post(`${B}/internal/audit-events`)
          .set('X-Api-Key', SERVICE_KEY)
          .set('Idempotency-Key', 'origin-key-1')
          .send({
            actor: { userId: 'u1', provider: 'local' },
            action: 'contacts.create',
            resource: { type: 'contact', id: 'c1' },
            module: 'crm',
            outcome: 'success',
            occurredAt: '2026-12-12T10:00:00.000Z',
          })
          .expect(201);
      });

      it('ALLOWED_ORIGINS reemplaza al origen de APP_BASE_URL', async () => {
        const custom = await boot({ ALLOWED_ORIGINS: 'https://admin.acme.test' });
        const s = loginAs(custom.redis, all);
        const post = () =>
          request(custom.app.getHttpServer())
            .post(`${B}/permissions`)
            .set('Cookie', s.cookie)
            .set('X-CSRF-Token', s.csrf)
            .send({ name: 'Mal.Formato' });
        await post().set('Origin', 'https://admin.acme.test').expect(400);
        await post().set('Origin', ORIGIN).expect(403);
        await custom.app.close();
      });

      it('COOKIE_PREFIX=acme: lee __Host-acme_sid y __Host-acme_csrf; los nombres knx_* no sirven', async () => {
        const acme = await boot({ COOKIE_PREFIX: 'acme' });
        const names = cookieNames({ prefix: 'acme', secure: true });
        expect(names).toEqual({ session: '__Host-acme_sid', csrf: '__Host-acme_csrf' });
        const ok = loginAs(acme.redis, all, 'user-admin-1', names);
        const knx = loginAs(acme.redis, all);
        const server = acme.app.getHttpServer();
        await request(server).get(`${B}/users`).set('Cookie', knx.cookie).expect(401);
        await request(server)
          .post(`${B}/permissions`)
          .set('Cookie', ok.cookie)
          .set('X-CSRF-Token', ok.csrf)
          .set('Origin', ORIGIN)
          .send({ name: 'Mal.Formato' })
          .expect(400);
        // CSRF con el nombre sin `__Host-`: no se acepta.
        await request(server)
          .post(`${B}/permissions`)
          .set('Cookie', ok.cookie.replace('__Host-acme_csrf', 'acme_csrf'))
          .set('X-CSRF-Token', ok.csrf)
          .set('Origin', ORIGIN)
          .send({ name: 'Mal.Formato' })
          .expect(403);
        const docs = await request(server).get(`${B}/docs-json`).expect(200);
        expect(docs.body.components.securitySchemes.session).toMatchObject({
          in: 'cookie',
          name: '__Host-acme_sid',
        });
        await acme.app.close();
      });

      it('COOKIE_PREFIX o ALLOWED_ORIGINS inválidos frenan el arranque', async () => {
        await expect(boot({ COOKIE_PREFIX: 'ACME' })).rejects.toThrow(/COOKIE_PREFIX/);
        await expect(boot({ ALLOWED_ORIGINS: 'no-es-url' })).rejects.toThrow(/ALLOWED_ORIGINS/);
      });
    });

    it('cabeceras de seguridad, versión y request id', async () => {
      const res = await http.get(`${B}/health`).expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-service-version']).toBe('9.9.9');
      expect(res.headers['x-request-id']).toBeDefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('swagger deshabilitable', async () => {
      await http.get(`${B}/docs`).expect(200);
      const off = await boot({ SWAGGER_ENABLED: 'false' });
      await request(off.app.getHttpServer()).get(`${B}/docs`).expect(404);
      await off.app.close();
    });

    it('readiness reporta Postgres y Redis', async () => {
      const res = await http.get(`${B}/health/ready`).expect(200);
      expect(Object.keys(res.body.info)).toEqual(['postgres', 'redis']);
    });
  });

  describe('identidad (adaptador konnectere-auth)', () => {
    it('proxy de listado con X-Api-Key y capabilities', async () => {
      const s = loginAs(h.redis, all);
      const res = await http.get(`${B}/users?q=ana&limit=5`).set('Cookie', s.cookie).expect(200);
      expect(res.body.items[0].id).toBe('u1');
      const [url, init] = h.upstream.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${AUTH}/users?q=ana&limit=5`);
      expect((init.headers as Record<string, string>)['x-api-key']).toBe('upstream-key-123');
      const caps = await http.get(`${B}/capabilities`).set('Cookie', s.cookie).expect(200);
      expect(caps.body.adapter).toBe('konnectere-auth');
      expect(caps.body.operations['users.create']).toBe(true);
    });

    it('valida entrada (400) antes de llamar al upstream', async () => {
      const s = loginAs(h.redis, all);
      await http
        .post(`${B}/permissions`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .send({ name: 'Mal.Formato' })
        .expect(400);
      await http
        .post(`${B}/users`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .send({ password: 'x' })
        .expect(400);
      expect(h.upstream).not.toHaveBeenCalled();
    });

    it('errores del upstream salen como problem+json (409, 502, 404)', async () => {
      const s = loginAs(h.redis, all);
      const post = (path: string) =>
        http
          .post(`${B}${path}`)
          .set('Cookie', s.cookie)
          .set('X-CSRF-Token', s.csrf)
          .set('Origin', ORIGIN)
          .send({});
      const conflict = await post('/users/u1/sessions/revoke').expect(409);
      expect(conflict.headers['content-type']).toContain('application/problem+json');
      expect(conflict.body.detail).toBe('jwt no revoca');
      await post('/users/boom/disable').expect(502);
      await http.get(`${B}/users/zzz`).set('Cookie', s.cookie).expect(404);
    });

    it('las mutaciones quedan auditadas (éxito y fallo) con el actor de la sesión', async () => {
      const s = loginAs(h.redis, all, 'admin-7');
      const created = await http
        .post(`${B}/roles`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .set('X-Request-Id', 'req-aaaa-bbbb')
        .send({ name: 'ventas', permissionIds: [] })
        .expect(201);
      await http
        .post(`${B}/users/boom/disable`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .send({})
        .expect(502);
      await http
        .put(`${B}/users/u1/roles/r1`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .send({})
        .expect(404);
      const [ok, failed] = h.audit.events;
      expect(ok).toMatchObject({
        action: 'roles.create',
        module: 'admin',
        outcome: 'success',
        source: 'admin-bff',
        actor: { userId: 'admin-7', provider: 'local' },
        resource: { type: 'role', id: created.body.id },
        requestId: 'req-aaaa-bbbb',
      });
      expect(failed).toMatchObject({
        action: 'users.disable',
        outcome: 'failure',
        resource: { id: 'boom' },
      });
      expect(h.audit.events).toHaveLength(3);
    });

    it('no falla la operación si la auditoría no se puede escribir', async () => {
      h.audit.failInsert = true;
      const s = loginAs(h.redis, all);
      await http
        .post(`${B}/users/u1/enable`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .send({})
        .expect(204);
    });

    it('la auditoría redacta secretos del body', async () => {
      const s = loginAs(h.redis, all);
      await http
        .post(`${B}/users`)
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Origin', ORIGIN)
        .send({ email: 'n@example.test', password: 'Secreta-1234567!' })
        .expect(201);
      expect(JSON.stringify(h.audit.events)).not.toContain('Secreta-1234567');
      expect(h.audit.events[0]?.metadata).toMatchObject({ body: { password: '[redacted]' } });
    });
  });

  describe('POST /internal/audit-events (M2M)', () => {
    const body = {
      actor: { userId: 'u-9', provider: 'keycloak' },
      action: 'contacts.delete',
      resource: { type: 'contact', id: 'c-1' },
      module: 'crm',
      outcome: 'success',
      metadata: { reason: 'duplicado', apiKey: 'no-debe-verse' },
      requestId: 'req-12345678',
      occurredAt: '2026-12-12T10:00:00.000Z',
    };
    const send = (
      key: string | undefined,
      payload: object = body,
      apiKey: string | null = SERVICE_KEY,
    ) => {
      let r = http.post(`${B}/internal/audit-events`);
      if (apiKey) r = r.set('X-Api-Key', apiKey);
      if (key) r = r.set('Idempotency-Key', key);
      return r.send(payload);
    };

    it('exige X-Api-Key e Idempotency-Key', async () => {
      await send('key-12345678', body, null).expect(401);
      await send('key-12345678', body, 'otra').expect(401);
      const missing = await send(undefined).expect(400);
      expect(missing.headers['content-type']).toContain('application/problem+json');
      await send('corta').expect(400);
    });

    it('crea (201), es idempotente (200) y rechaza cuerpo distinto (409)', async () => {
      const first = await send('key-12345678').expect(201);
      expect(first.body.duplicate).toBe(false);
      const again = await send('key-12345678').expect(200);
      expect(again.body).toEqual({ id: first.body.id, duplicate: true });
      await send('key-12345678', { ...body, action: 'contacts.update' }).expect(409);
      expect(h.audit.events).toHaveLength(1);
      expect(h.audit.events[0]).toMatchObject({ source: 'auth-bff', module: 'crm' });
      expect(h.audit.events[0]?.metadata).toEqual({ reason: 'duplicado', apiKey: '[redacted]' });
    });

    it('valida el cuerpo', async () => {
      await send('key-12345678', { ...body, outcome: 'maybe' }).expect(400);
      await send('key-12345678', { ...body, action: 'Mal Formato' }).expect(400);
      await send('key-12345678', { ...body, occurredAt: 'ayer' }).expect(400);
    });

    it('acota occurredAt futuro lejano', async () => {
      await send('key-future-1', { ...body, occurredAt: '2999-01-01T00:00:00Z' }).expect(201);
      expect(h.audit.events[0]?.occurredAt.getFullYear()).toBeLessThan(2900);
    });
  });

  describe('GET /audit-events', () => {
    beforeEach(async () => {
      const mk = (
        n: number,
        e: { module: string; action: string; outcome: string; actor: string; at: string },
      ) =>
        request(h.app.getHttpServer())
          .post(`${B}/internal/audit-events`)
          .set('X-Api-Key', SERVICE_KEY)
          .set('Idempotency-Key', `seed-key-${n}`)
          .send({
            actor: { userId: e.actor, provider: 'local' },
            action: e.action,
            resource: { type: 't', id: `r${n}` },
            module: e.module,
            outcome: e.outcome,
            occurredAt: e.at,
            metadata: { note: n === 3 ? '=cmd("x")' : 'ok, "con comas"' },
          })
          .expect(201);
      await mk(1, {
        module: 'crm',
        action: 'contacts.create',
        outcome: 'success',
        actor: 'a',
        at: '2026-12-01T00:00:00Z',
      });
      await mk(2, {
        module: 'crm',
        action: 'contacts.delete',
        outcome: 'failure',
        actor: 'b',
        at: '2026-12-05T00:00:00Z',
      });
      await mk(3, {
        module: 'auth',
        action: 'sessions.revoke',
        outcome: 'success',
        actor: 'a',
        at: '2026-12-10T00:00:00Z',
      });
    });

    it('filtra, ordena y pagina por cursor', async () => {
      const s = loginAs(h.redis, ['admin:audit.read']);
      const get = (q: string) => http.get(`${B}/audit-events${q}`).set('Cookie', s.cookie);
      expect((await get('').expect(200)).body.items).toHaveLength(3);
      expect((await get('?module=crm')).body.items).toHaveLength(2);
      expect((await get('?actor=a')).body.items).toHaveLength(2);
      expect((await get('?action=DELETE')).body.items).toHaveLength(1);
      expect((await get('?outcome=failure')).body.items[0].action).toBe('contacts.delete');
      expect(
        (await get('?from=2026-12-04T00:00:00Z&to=2026-12-06T00:00:00Z')).body.items,
      ).toHaveLength(1);
      const page1 = (await get('?limit=2')).body;
      expect(page1.items).toHaveLength(2);
      const page2 = (await get(`?limit=2&cursor=${page1.nextCursor}`)).body;
      expect(page2.items).toHaveLength(1);
      expect(page2.nextCursor).toBeNull();
      await get('?limit=0').expect(400);
      await get('?cursor=no-uuid').expect(400);
    });

    it('exporta CSV en streaming con escape y neutralización de fórmulas; el export queda auditado', async () => {
      const s = loginAs(h.redis, ['admin:audit.read']);
      const res = await http
        .get(`${B}/audit-events/export.csv?module=crm`)
        .set('Cookie', s.cookie)
        .buffer(true)
        .parse((r, cb) => {
          let data = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (data += c));
          r.on('end', () => cb(null, data));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment');
      const lines = (res.body as string).replace('﻿', '').trim().split('\r\n');
      expect(lines[0]).toBe(
        'id,occurredAt,actorUserId,actorProvider,action,resourceType,resourceId,module,outcome,requestId,source,metadata',
      );
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain('contacts.delete');
      expect(lines[1]).toContain('"{""note"":""ok, \\""con comas\\""""}"');
      const all = await http.get(`${B}/audit-events/export.csv`).set('Cookie', s.cookie);
      expect(all.text).toContain('=cmd');
      expect(h.audit.events.at(-1)).toMatchObject({ action: 'audit.export', source: 'admin-bff' });
      await http.get(`${B}/audit-events/export.csv`).expect(401);
    });

    it('si el stream falla, audit.export queda con outcome failure y el error', async () => {
      const s = loginAs(h.redis, ['admin:audit.read']);
      const before = h.audit.events.length;
      h.audit.failListFrom = 2;
      // pageSize interno 500: forzamos varias páginas con filas suficientes
      for (let i = 0; i < 600; i += 1) {
        await h.audit.insert({
          actor: { userId: 'x', provider: 'p' },
          action: 'bulk.item',
          resource: { type: 'bulk' },
          module: 'bulk',
          outcome: 'success',
          occurredAt: new Date(),
          source: 't',
        });
      }
      await request(h.app.getHttpServer())
        .get(`${B}/audit-events/export.csv?module=bulk`)
        .set('Cookie', s.cookie)
        .buffer(true)
        .parse((r, cb) => {
          r.on('data', () => undefined);
          r.on('end', () => cb(null, ''));
          r.on('error', () => cb(null, ''));
          r.on('close', () => cb(null, ''));
        })
        .catch(() => undefined);
      h.audit.failListFrom = undefined;
      await vi.waitFor(() =>
        expect(h.audit.events.at(-1)).toMatchObject({
          action: 'audit.export',
          outcome: 'failure',
          metadata: { error: 'db caída al listar' },
        }),
      );
      expect(h.audit.events.length).toBe(before + 601);
    });

    it('respeta el tope AUDIT_EXPORT_MAX_ROWS', async () => {
      const small = await boot({ AUDIT_EXPORT_MAX_ROWS: '2' });
      for (const e of h.audit.events) small.audit.events.push(e);
      const s = loginAs(small.redis, ['admin:audit.read']);
      const res = await request(small.app.getHttpServer())
        .get(`${B}/audit-events/export.csv`)
        .set('Cookie', s.cookie);
      expect(res.text.trim().split('\r\n')).toHaveLength(3);
      await small.app.close();
    });
  });

  describe('settings', () => {
    it('lista con defaults, valida por tipo, guarda historial y permite reset', async () => {
      const s = loginAs(h.redis, all, 'admin-3');
      const auth = (r: request.Test) =>
        r.set('Cookie', s.cookie).set('X-CSRF-Token', s.csrf).set('Origin', ORIGIN);
      const list = await auth(http.get(`${B}/settings`)).expect(200);
      expect(list.body.items.length).toBeGreaterThan(5);
      const name = list.body.items.find((i: { key: string }) => i.key === 'general.appName');
      expect(name).toMatchObject({ value: 'Konnectere', isDefault: true, type: 'string' });

      await auth(http.put(`${B}/settings/security.sessionIdleMinutes`))
        .send({ value: 2 })
        .expect(400);
      await auth(http.put(`${B}/settings/security.sessionIdleMinutes`))
        .send({ value: '60' })
        .expect(400);
      await auth(http.put(`${B}/settings/general.supportEmail`))
        .send({ value: 'no-es-email' })
        .expect(400);
      await auth(http.put(`${B}/settings/general.defaultLocale`))
        .send({ value: 'fr' })
        .expect(400);
      await auth(http.put(`${B}/settings/no.existe`))
        .send({ value: 1 })
        .expect(404);

      const ok = await auth(http.put(`${B}/settings/security.sessionIdleMinutes`))
        .send({ value: 60 })
        .expect(200);
      expect(ok.body).toMatchObject({ value: 60, isDefault: false, updatedBy: 'admin-3' });
      await auth(http.put(`${B}/settings/security.sessionIdleMinutes`))
        .send({ value: 90 })
        .expect(200);
      const hist = await auth(
        http.get(`${B}/settings/security.sessionIdleMinutes/history?limit=1`),
      ).expect(200);
      expect(hist.body.items[0]).toMatchObject({
        oldValue: 60,
        newValue: 90,
        changedBy: 'admin-3',
      });
      expect(hist.body.nextCursor).toBeTruthy();
      const next = await auth(
        http.get(
          `${B}/settings/security.sessionIdleMinutes/history?limit=1&cursor=${hist.body.nextCursor}`,
        ),
      ).expect(200);
      expect(next.body.items[0]).toMatchObject({ oldValue: null, newValue: 60 });

      const reset = await auth(http.delete(`${B}/settings/security.sessionIdleMinutes`)).expect(
        200,
      );
      expect(reset.body).toMatchObject({ value: 30, isDefault: true });
      expect(
        (await auth(http.get(`${B}/settings/security.sessionIdleMinutes`))).body.isDefault,
      ).toBe(true);
      const settingEvents = h.audit.events.filter((e) => e.action.startsWith('settings.'));
      // 5 intentos inválidos/desconocidos (failure) + 2 updates + 1 reset (success)
      expect(settingEvents.filter((e) => e.outcome === 'failure')).toHaveLength(5);
      expect(settingEvents.filter((e) => e.outcome === 'success')).toHaveLength(3);
    });

    it('permisos: read no escribe; M2M entrega valores efectivos', async () => {
      const reader = loginAs(h.redis, ['admin:settings.read']);
      await http
        .put(`${B}/settings/general.appName`)
        .set('Cookie', reader.cookie)
        .set('X-CSRF-Token', reader.csrf)
        .set('Origin', ORIGIN)
        .send({ value: 'X' })
        .expect(403);
      const eff = await http
        .get(`${B}/internal/settings`)
        .set('X-Api-Key', SERVICE_KEY)
        .expect(200);
      expect(eff.body.settings['general.defaultLocale']).toBe('es');
      await http.get(`${B}/internal/settings`).expect(401);
    });
  });

  describe('system/modules', () => {
    it('informa estado, versión y motivo de cada módulo', async () => {
      const s = loginAs(h.redis, ['admin:system.read']);
      const res = await http.get(`${B}/system/modules`).set('Cookie', s.cookie).expect(200);
      const [auth, crm] = res.body.items;
      expect(auth).toMatchObject({ id: 'auth', status: 'up', version: '1.1.0' });
      expect(crm).toMatchObject({ id: 'crm', status: 'down', detail: 'postgres: sin db' });
      await http
        .get(`${B}/system/modules`)
        .set('Cookie', loginAs(h.redis, ['admin:users.read']).cookie)
        .expect(403);
    });
  });
});
