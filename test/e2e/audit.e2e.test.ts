import { createHash } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { AuditRepository } from '../../src/audit/audit.repository.js';
import { DataChangeRepository } from '../../src/audit/data-change.repository.js';
import { AUDIT_FETCH } from '../../src/audit/sources/http.js';
import { configureApp } from '../../src/bootstrap.js';
import { SettingsRepository } from '../../src/settings/settings.repository.js';
import { type FakeGuardian, startFakeGuardian } from '../support/fake-guardian.js';
import {
  FakeRedis,
  InMemoryAuditRepository,
  InMemoryDataChangeRepository,
  InMemorySettingsRepository,
  loginAs,
  ORIGIN,
} from '../support/fakes.js';

const B = '/api/admin/v1';
const key = (name: string) => `${name}-key-123456`;
const hashed = (name: string) => createHash('sha256').update(key(name)).digest('hex');

interface Harness {
  app: NestExpressApplication;
  redis: FakeRedis;
  audit: InMemoryAuditRepository;
  data: InMemoryDataChangeRepository;
}

async function boot(extra: Record<string, string>, fetchImpl?: typeof fetch): Promise<Harness> {
  const redis = new FakeRedis();
  const audit = new InMemoryAuditRepository();
  const data = new InMemoryDataChangeRepository();
  const builder = Test.createTestingModule({
    imports: [
      AppModule.forRoot({
        redis,
        env: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
          REDIS_URL: 'redis://localhost:6379',
          APP_BASE_URL: ORIGIN,
          SERVICE_API_KEYS: `crm-bff:${hashed('crm-bff')},auth-bff:${hashed('auth-bff')}`,
          AUTH_INTERNAL_URL: 'http://auth.test/api/auth/v1/internal',
          AUTH_SERVICE_API_KEY: 'upstream-key-123',
          DATA_AUDIT_ENABLED: 'false',
          ...extra,
        },
      }),
    ],
  })
    .overrideProvider(AuditRepository)
    .useValue(audit)
    .overrideProvider(DataChangeRepository)
    .useValue(data)
    .overrideProvider(SettingsRepository)
    .useValue(new InMemorySettingsRepository());
  if (fetchImpl) builder.overrideProvider(AUDIT_FETCH).useValue(fetchImpl);
  const app = (await builder.compile()).createNestApplication<NestExpressApplication>();
  configureApp(app, '9.9.9');
  await app.init();
  return { app, redis, audit, data };
}

const event = (n: number, over: Record<string, unknown> = {}) => ({
  eventId: `evt-${n}-aaaa`,
  code: 'LOGIN_FAILED',
  outcome: 'failure',
  actor: `user:u${n}`,
  resource: 'GET /api/auth/v1/login',
  traceId: 'trace-0001-abcd',
  ip: '10.0.0.x',
  userAgent: 'Chrome / Windows',
  detail: { reason: 'bad_password', password: 'no-debe-verse' },
  occurredAt: new Date(2026, 0, n).toISOString(),
  ...over,
});

const change = (seq: number, over: Record<string, unknown> = {}) => ({
  seq,
  table: 'contact',
  recordId: 'c1',
  operation: seq === 1 ? 'I' : 'U',
  audVersion: seq,
  changedColumns: seq === 1 ? ['id', 'name', 'password_hash'] : ['name'],
  oldData: seq === 1 ? null : { id: 'c1', name: `n${seq - 1}` },
  newData: { id: 'c1', name: `n${seq}` },
  checksum: null,
  prevSignature: null,
  changeSignature: null,
  actor: seq === 3 ? 'user:b' : 'user:a',
  reason: seq === 2 ? 'corrección' : null,
  traceId: 'trace-0001-abcd',
  ip: null,
  userAgent: null,
  origin: 'http',
  at: new Date(2026, 0, seq).toISOString(),
  ...over,
});

describe('auditoría: ingest M2M', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;
  beforeEach(async () => {
    h = await boot({});
    http = request(h.app.getHttpServer());
  });
  afterEach(async () => h.app.close());

  it('eventos en lote: idempotente por source + eventId, redacta el detalle, no suplanta', async () => {
    const send = (body: object, who = 'crm-bff') =>
      http.post(`${B}/internal/audit-events`).set('X-Api-Key', key(who)).send(body);
    const first = await send({ source: 'crm-bff', events: [event(1), event(2)] }).expect(200);
    expect(first.body).toEqual({ received: 2, inserted: 2, duplicates: 0 });
    const again = await send({ source: 'crm-bff', events: [event(1), event(3)] }).expect(200);
    expect(again.body).toEqual({ received: 2, inserted: 1, duplicates: 1 });
    const stored = h.audit.events[0]!;
    expect(stored).toMatchObject({
      source: 'crm-bff',
      code: 'LOGIN_FAILED',
      result: 'failure',
      outcome: 'failure',
      module: 'crm',
      traceId: 'trace-0001-abcd',
      actor: { userId: 'u1', provider: 'user' },
      detail: { reason: 'bad_password', password: '[redacted]' },
    });
    expect(stored.seq).toBe(1);
    await send({ source: 'auth-bff', events: [event(9)] }).expect(403);
    await send({ source: 'guardian', events: [event(9)] }).expect(400);
    await send({ source: 'crm-bff', events: [event(1, { code: 'mal' })] }).expect(400);
    await http
      .post(`${B}/internal/audit-events`)
      .send({ source: 'crm-bff', events: [] })
      .expect(401);
  });

  it('el formato anterior de un evento con Idempotency-Key sigue funcionando', async () => {
    const legacy = {
      actor: { userId: 'u1', provider: 'local' },
      action: 'contacts.delete',
      resource: { type: 'contact', id: '7' },
      module: 'crm',
      outcome: 'success',
      occurredAt: new Date().toISOString(),
    };
    const post = () =>
      http
        .post(`${B}/internal/audit-events`)
        .set('X-Api-Key', key('crm-bff'))
        .set('Idempotency-Key', 'legacy-key-0001')
        .send(legacy);
    expect((await post().expect(201)).body.duplicate).toBe(false);
    expect((await post().expect(200)).body.duplicate).toBe(true);
    expect(h.audit.events[0]).toMatchObject({ code: 'CONTACTS_DELETE', seq: 1 });
    await http
      .post(`${B}/internal/audit-events`)
      .set('X-Api-Key', key('crm-bff'))
      .send(legacy)
      .expect(400);
  });

  it('cambios de datos: idempotente por source + seq, quita columnas secretas y valida el origen', async () => {
    const send = (body: object, who = 'crm-bff') =>
      http.post(`${B}/internal/data-changes`).set('X-Api-Key', key(who)).send(body);
    const body = {
      source: 'crm-bff',
      changes: [change(1, { newData: { id: 'c1', name: 'n1', password_hash: 'abc' } }), change(2)],
    };
    expect((await send(body).expect(200)).body).toEqual({
      received: 2,
      inserted: 2,
      duplicates: 0,
    });
    expect((await send(body).expect(200)).body).toEqual({
      received: 2,
      inserted: 0,
      duplicates: 2,
    });
    const row = h.data.rows[0]!;
    expect(row).toMatchObject({ module: 'crm', version: 1, operation: 'I' });
    expect(row.newData).toEqual({ id: 'c1', name: 'n1' });
    expect(row.fields).toContainEqual({ field: 'password_hash', kind: 'redacted' });
    await send({ source: 'auth-bff', changes: [change(1)] }).expect(403);
    await send({ source: 'crm-bff', changes: [change(1, { operation: 'X' })] }).expect(400);
  });
});

describe('auditoría: API pública', () => {
  let h: Harness;
  let http: ReturnType<typeof request>;
  let guardian: FakeGuardian;
  const perms = ['admin:audit.read', 'admin:audit.verify', 'admin:data-audit.read'];
  const session = (p: string[] = perms) => loginAs(h.redis, p);
  const get = (path: string, p?: string[]) =>
    http.get(`${B}${path}`).set('Cookie', session(p).cookie);
  const guardianEnv = () => ({
    AUDIT_EXTERNAL_SOURCES: 'guardian',
    GUARDIAN_ISSUER: guardian.url,
    GUARDIAN_TENANT_ID: 't1',
    GUARDIAN_CLIENT_ID: 'cid',
    GUARDIAN_CLIENT_SECRET: 'csecret',
    GUARDIAN_BREAKER_FAILURES: '50',
    AUDIT_DATA_SOURCES: 'crm-bff=http://crm.test/api/crm/v1/internal/data-audit',
    AUDIT_DATA_SOURCES_API_KEYS: 'crm-bff:m2m-key',
  });

  beforeAll(async () => {
    guardian = await startFakeGuardian();
  });
  afterAll(async () => guardian.close());
  beforeEach(async () => {
    guardian.down = false;
    h = await boot({
      ...guardianEnv(),
      LOGS_URL_TEMPLATE: 'https://logs.example.test/q?trace={traceId}',
      AUDIT_CSV_MAX_ROWS: '3',
    });
    http = request(h.app.getHttpServer());
    const post = (path: string, body: object) =>
      http.post(`${B}${path}`).set('X-Api-Key', key('crm-bff')).send(body).expect(200);
    await post('/internal/audit-events', {
      source: 'crm-bff',
      events: [1, 2, 3, 4].map((n) =>
        event(
          n,
          n === 4
            ? {
                outcome: 'denied',
                code: 'PERMISSION_DENIED',
                actor: 'user:u1',
                traceId: 'otra-traza-1',
              }
            : {},
        ),
      ),
    });
    await post('/internal/data-changes', {
      source: 'crm-bff',
      changes: [
        change(1),
        change(2),
        change(3),
        change(4, {
          operation: 'D',
          changedColumns: ['id', 'name'],
          oldData: { id: 'c1', name: 'n3' },
          newData: null,
        }),
      ],
    });
  });
  afterEach(async () => h.app.close());

  it('exige sesión y los permisos nuevos', async () => {
    await http.get(`${B}/audit/sources`).expect(401);
    await get('/audit/events', ['admin:users.read']).expect(403);
    await get('/audit/data-changes', ['admin:audit.read']).expect(403);
    await get('/audit/records/crm-bff/contact/c1/history', ['admin:audit.read']).expect(403);
    const { cookie, csrf } = session(['admin:audit.read']);
    await http
      .post(`${B}/audit/verify`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('Origin', ORIGIN)
      .send({ scope: 'all' })
      .expect(403);
    await get('/audit/events', ['platform:admin']).expect(200);
  });

  it('fuentes: konnectere, BFF descubierto/configurado, guardian con capacidades exactas', async () => {
    const res = await get('/audit/sources').expect(200);
    const byId = Object.fromEntries((res.body as { id: string }[]).map((s) => [s.id, s]));
    expect(byId.konnectere).toMatchObject({
      kind: 'internal',
      status: 'up',
      capabilities: ['events', 'verify'],
    });
    expect(byId['crm-bff']).toMatchObject({
      kind: 'internal',
      capabilities: ['events', 'data', 'verify'],
    });
    expect(byId.guardian).toMatchObject({
      kind: 'external',
      status: 'up',
      capabilities: ['events', 'data', 'verify'],
    });
  });

  it('guardian sin configurar queda disabled y su consulta da 404', async () => {
    const plain = await boot({});
    try {
      const cookie = loginAs(plain.redis, perms).cookie;
      const server = request(plain.app.getHttpServer());
      const res = await server.get(`${B}/audit/sources`).set('Cookie', cookie).expect(200);
      expect((res.body as { id: string }[]).find((s) => s.id === 'guardian')).toEqual({
        id: 'guardian',
        kind: 'external',
        status: 'disabled',
        capabilities: [],
      });
      await server.get(`${B}/audit/events?source=guardian`).set('Cookie', cookie).expect(404);
      const cfg = await server.get(`${B}/audit/config`).set('Cookie', cookie).expect(200);
      expect(cfg.body).toEqual({ guardian: { enabled: false } });
    } finally {
      await plain.app.close();
    }
  });

  it('config expone la plantilla de logs y guardian activo', async () => {
    const res = await get('/audit/config').expect(200);
    expect(res.body).toEqual({
      logsUrlTemplate: 'https://logs.example.test/q?trace={traceId}',
      guardian: { enabled: true, url: guardian.url },
    });
  });

  it('eventos: filtros, idioma, paginación por cursor y conteo de cambios de datos', async () => {
    const page1 = await get('/audit/events?limit=3&lang=en').expect(200);
    expect(page1.body.items).toHaveLength(3);
    expect(page1.body.nextCursor).toBeTruthy();
    const page2 = await get(`/audit/events?limit=3&cursor=${page1.body.nextCursor}`).expect(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.nextCursor).toBeNull();
    const failed = await get('/audit/events?code=LOGIN_FAILED&source=crm-bff&lang=en').expect(200);
    expect(failed.body.items).toHaveLength(3);
    expect(failed.body.items[0]).toMatchObject({
      source: 'crm-bff',
      code: 'LOGIN_FAILED',
      name: 'Failed sign-in',
      outcome: 'failure',
      actor: { id: 'u3', provider: 'user' },
      module: 'crm',
      resource: { type: 'GET /api/auth/v1/login' },
      traceId: 'trace-0001-abcd',
      dataChangesCount: 4,
    });
    expect(failed.body.items[0].detail.password).toBe('[redacted]');
    expect(failed.body.items[0].hash).toMatch(/^[0-9a-f]{64}$/);
    const header = await get('/audit/events?code=LOGIN_FAILED&limit=1').set(
      'Accept-Language',
      'en-US,es;q=0.5',
    );
    expect(header.body.items[0].name).toBe('Failed sign-in');
    expect((await get('/audit/events?outcome=denied').expect(200)).body.items).toHaveLength(1);
    expect((await get('/audit/events?traceId=otra-traza-1').expect(200)).body.items).toHaveLength(
      1,
    );
    expect((await get('/audit/events?q=permission').expect(200)).body.items).toHaveLength(1);
    const noData = await get('/audit/events?code=LOGIN_FAILED', ['admin:audit.read']).expect(200);
    expect(noData.body.items[0].dataChangesCount).toBe(0);
    await get('/audit/events?limit=500').expect(400);
    await get('/audit/events?lang=fr').expect(400);
    await get('/audit/events?cursor=no-es-uuid').expect(400);
    await get('/audit/events?source=nope').expect(404);
  });

  it('detalle de un evento con los cambios de su traza y tope de 200', async () => {
    const list = await get('/audit/events?code=LOGIN_FAILED&limit=1').expect(200);
    const id = list.body.items[0].id as string;
    const detail = await get(`/audit/events/crm-bff/${id}?lang=es`).expect(200);
    expect(detail.body.name).toBe('Inicio de sesión fallido');
    expect(detail.body.dataChanges).toHaveLength(4);
    expect(detail.body.dataChangesTruncated).toBe(false);
    const hidden = await get(`/audit/events/crm-bff/${id}`, ['admin:audit.read']).expect(200);
    expect(hidden.body.dataChanges).toEqual([]);
    await get(`/audit/events/konnectere/${id}`).expect(404);
    await get('/audit/events/crm-bff/no-uuid').expect(404);
    await get(`/audit/events/nope/${id}`).expect(404);
    for (let i = 0; i < 201; i += 1) {
      h.data.rows.push({
        ...h.data.rows[0]!,
        id: `x-${i}`,
        seq: 1000 + i,
        traceId: 'otra-traza-1',
      });
    }
    const other = await get('/audit/events?traceId=otra-traza-1').expect(200);
    const big = await get(`/audit/events/crm-bff/${other.body.items[0].id}`).expect(200);
    expect(big.body.dataChanges).toHaveLength(200);
    expect(big.body.dataChangesTruncated).toBe(true);
  });

  it('cambios de datos con filtros y campos según las reglas del contrato', async () => {
    const res = await get('/audit/data-changes?source=crm-bff&table=contact&limit=2').expect(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.nextCursor).toBeTruthy();
    const inserts = (await get('/audit/data-changes?operation=insert').expect(200)).body.items as {
      fields: Record<string, unknown>[];
      version: number;
      operation: string;
    }[];
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ version: 1, operation: 'insert' });
    expect(inserts[0]!.fields).toContainEqual({ field: 'name', kind: 'added', after: 'n1' });
    expect(inserts[0]!.fields).toContainEqual({ field: 'password_hash', kind: 'redacted' });
    const del = (await get('/audit/data-changes?operation=delete').expect(200)).body.items[0];
    expect(del.fields.every((f: { kind: string }) => f.kind === 'removed' && !('after' in f))).toBe(
      true,
    );
    expect((await get('/audit/data-changes?actor=user:b').expect(200)).body.items).toHaveLength(1);
    expect(
      (await get('/audit/data-changes?traceId=trace-0001-abcd').expect(200)).body.items,
    ).toHaveLength(4);
    await get('/audit/data-changes?operation=merge').expect(400);
  });

  it('historial del registro: resumen en todas las páginas, colaboradores y 404', async () => {
    const p1 = await get('/audit/records/crm-bff/contact/c1/history?limit=2').expect(200);
    expect(p1.body.record).toMatchObject({
      source: 'crm-bff',
      module: 'crm',
      table: 'contact',
      recordId: 'c1',
      currentVersion: 4,
      createdBy: 'user:a',
      lastChangedBy: 'user:a',
      deleted: true,
    });
    expect(p1.body.items.map((i: { version: number }) => i.version)).toEqual([4, 3]);
    expect(p1.body.nextCursor).toBeTruthy();
    expect(p1.body.summary).toMatchObject({
      changes: 4,
      contributors: [
        { actor: 'user:a', count: 3 },
        { actor: 'user:b', count: 1 },
      ],
    });
    const p2 = await get(
      `/audit/records/crm-bff/contact/c1/history?limit=2&cursor=${p1.body.nextCursor}`,
    ).expect(200);
    expect(p2.body.items.map((i: { version: number }) => i.version)).toEqual([2, 1]);
    expect(p2.body.nextCursor).toBeNull();
    expect(p2.body.summary).toEqual(p1.body.summary);
    await get('/audit/records/crm-bff/contact/inexistente/history').expect(404);
    await get('/audit/records/nope/contact/c1/history').expect(404);
    await get('/audit/records/crm-bff/contact/c1/history?cursor=x').expect(400);
  });

  it('compare reconstruye el estado: from > to es 400, from == to vacío, versión ausente 404', async () => {
    const res = await get('/audit/records/crm-bff/contact/c1/compare?from=1&to=3').expect(200);
    expect(res.body.from).toBe(1);
    expect(res.body.to).toBe(3);
    expect(res.body.fields).toContainEqual({
      field: 'name',
      kind: 'changed',
      before: 'n1',
      after: 'n3',
    });
    // password_hash sólo se tocó en la versión 1: entre 1 y 3 no hay diferencia que informar.
    expect(res.body.fields).toHaveLength(1);
    expect(
      (await get('/audit/records/crm-bff/contact/c1/compare?from=2&to=2').expect(200)).body.fields,
    ).toEqual([]);
    const toDeleted = await get('/audit/records/crm-bff/contact/c1/compare?from=3&to=4').expect(
      200,
    );
    expect(
      toDeleted.body.fields.every(
        (f: { kind: string }) => f.kind === 'removed' || f.kind === 'redacted',
      ),
    ).toBe(true);
    const bad = await get('/audit/records/crm-bff/contact/c1/compare?from=3&to=1').expect(400);
    expect(bad.headers['content-type']).toContain('application/problem+json');
    await get('/audit/records/crm-bff/contact/c1/compare?from=1&to=9').expect(404);
    await get('/audit/records/crm-bff/contact/c1/compare?from=a&to=2').expect(400);
  });

  it('traza: eventos propios y de guardian, cambios de datos y enlace a logs', async () => {
    const res = await get('/audit/traces/trace-0001-abcd').expect(200);
    expect(res.body.traceId).toBe('trace-0001-abcd');
    expect(res.body.events.filter((e: { source: string }) => e.source === 'crm-bff')).toHaveLength(
      3,
    );
    expect(res.body.dataChanges).toHaveLength(4);
    expect(res.body.logsUrl).toBe('https://logs.example.test/q?trace=trace-0001-abcd');
    const ats = res.body.events.map((e: { at: string }) => e.at) as string[];
    expect([...ats].sort()).toEqual(ats);
    const noData = await get('/audit/traces/trace-0001-abcd', ['admin:audit.read']).expect(200);
    expect(noData.body.dataChanges).toEqual([]);
    guardian.down = true;
    const degraded = await get('/audit/traces/trace-0001-abcd').expect(200);
    expect(degraded.body.events.every((e: { source: string }) => e.source !== 'guardian')).toBe(
      true,
    );
  });

  it('guardian transparente: eventos, detalle, datos e historial con source guardian', async () => {
    const events = await get('/audit/events?source=guardian&limit=2&lang=es').expect(200);
    expect(events.body.items.map((e: { id: string }) => e.id)).toEqual(['3', '2']);
    expect(events.body.items[0].source).toBe('guardian');
    expect(events.body.nextCursor).toBe('2');
    const detail = await get('/audit/events/guardian/3').expect(200);
    expect(detail.body.dataChanges).toHaveLength(1);
    await get('/audit/events/guardian/99').expect(404);
    const data = await get('/audit/data-changes?source=guardian&limit=2').expect(200);
    expect(data.body.items.map((d: { version: number }) => d.version)).toEqual([3, 2]);
    const hist = await get('/audit/records/guardian/role/rec-1/history?limit=1').expect(200);
    expect(hist.body.record).toMatchObject({
      source: 'guardian',
      currentVersion: 3,
      deleted: false,
    });
    expect(hist.body.summary.changes).toBe(3);
    const cmp = await get('/audit/records/guardian/role/rec-1/compare?from=1&to=3').expect(200);
    expect(cmp.body.fields).toEqual([
      { field: 'description', kind: 'changed', before: 'v1', after: 'v3' },
    ]);
  });

  it('guardian caído: 503 problem+json con type propio; el resto sigue funcionando', async () => {
    guardian.down = true;
    const res = await get('/audit/events?source=guardian').expect(503);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      status: 503,
      type: 'https://konnectere.dev/problems/audit-source-unavailable',
      source: 'guardian',
    });
    await get('/audit/records/guardian/role/rec-1/history').expect(503);
    expect((await get('/audit/events').expect(200)).body.items.length).toBeGreaterThan(0);
    const sources = (await get('/audit/sources').expect(200)).body as {
      id: string;
      status: string;
    }[];
    expect(sources.find((s) => s.id === 'guardian')?.status).toBe('down');
  });

  it('verify: cadena propia, delegación a BFF y a guardian, caídas con unavailable', async () => {
    await h.app.close();
    let crmDown = false;
    const upstream = vi.fn(async (url: unknown) => {
      const u = String(url);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (u.includes('crm.test')) return crmDown ? json({}, 500) : json({ ok: true, checked: 4 });
      if (u.endsWith('/oauth2/token')) return json({ access_token: 't', expires_in: 60 });
      if (u.endsWith('/audit/verify')) return json({ ok: true, length: 3 });
      if (u.includes('/data-audit/verify')) {
        return json({ ok: false, code: 'DATA_CHAIN_BROKEN', seq: 7 });
      }
      return json({ items: [], nextBefore: null });
    });
    h = await boot(guardianEnv(), upstream as unknown as typeof fetch);
    http = request(h.app.getHttpServer());
    await http
      .post(`${B}/internal/audit-events`)
      .set('X-Api-Key', key('crm-bff'))
      .send({ source: 'crm-bff', events: [event(1)] })
      .expect(200);
    const { cookie, csrf } = loginAs(h.redis, perms);
    const verify = (body: object) =>
      http
        .post(`${B}/audit/verify`)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('Origin', ORIGIN)
        .send(body);
    const all = (await verify({ scope: 'all' }).expect(201)).body as {
      source: string;
      scope: string;
      ok: boolean;
    }[];
    const by = (s: string, scope: string) => all.find((r) => r.source === s && r.scope === scope);
    expect(by('konnectere', 'events')).toMatchObject({ ok: true, checked: 1 });
    expect(by('crm-bff', 'data')).toMatchObject({ ok: true, checked: 4 });
    expect(by('guardian', 'events')).toMatchObject({ ok: true, checked: 3 });
    expect(by('guardian', 'data')).toMatchObject({
      ok: false,
      brokenAt: { seq: 7, code: 'DATA_CHAIN_BROKEN' },
    });
    expect(by('konnectere', 'data')).toBeUndefined();
    expect((await verify({ source: 'konnectere', scope: 'events' }).expect(201)).body).toHaveLength(
      1,
    );
    expect((await verify({ source: 'konnectere', scope: 'data' }).expect(201)).body).toEqual([]);
    await verify({ source: 'nope', scope: 'all' }).expect(404);
    await verify({ scope: 'otro' }).expect(400);
    crmDown = true;
    const degraded = (await verify({ scope: 'data' }).expect(201)).body as {
      source: string;
      ok: boolean;
      error?: string;
    }[];
    expect(degraded.find((r) => r.source === 'crm-bff')).toMatchObject({
      ok: false,
      error: 'unavailable',
    });
    expect(h.audit.events.some((e) => e.code === 'AUDIT_VERIFIED')).toBe(true);
    (h.audit.events[0] as { code: string }).code = 'MANIPULADO';
    const broken = (await verify({ source: 'konnectere', scope: 'events' }).expect(201)).body as {
      ok: boolean;
      brokenAt?: { seq: number };
    }[];
    expect(broken[0]).toMatchObject({ ok: false, brokenAt: { seq: 1, code: 'HASH_MISMATCH' } });
  });

  it('export CSV: BOM, columnas, nombre según lang, tope con X-Truncated y escape de fórmulas', async () => {
    await http
      .post(`${B}/internal/audit-events`)
      .set('X-Api-Key', key('crm-bff'))
      .send({ source: 'crm-bff', events: [event(7, { resource: '=HYPERLINK("x")' })] })
      .expect(200);
    const res = await get('/audit/events/export?lang=en').buffer(true).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['x-truncated']).toBe('true');
    const text = res.text;
    expect(
      text.startsWith(
        '﻿at,source,code,name,outcome,actor,module,resourceType,resourceId,traceId,ip',
      ),
    ).toBe(true);
    expect(text.trim().split('\r\n')).toHaveLength(4);
    expect(text).toContain('Failed sign-in');
    expect(text).toContain("'=HYPERLINK");
    const small = await get('/audit/events/export?code=PERMISSION_DENIED').expect(200);
    expect(small.headers['x-truncated']).toBeUndefined();
    await get('/audit/events/export', ['admin:users.read']).expect(403);
    expect(h.audit.events.some((e) => e.code === 'AUDIT_EXPORTED')).toBe(true);
  });

  it('GET /audit-events sigue vigente (deprecado) y lee eventos nuevos y anteriores', async () => {
    const res = await http
      .get(`${B}/audit-events?limit=5`)
      .set('Cookie', session().cookie)
      .expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0]).toMatchObject({ source: 'crm-bff', action: 'permission.denied' });
  });
});
