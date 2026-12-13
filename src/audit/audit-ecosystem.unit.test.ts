import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataChange } from '@konnectere/contracts';
import { InMemoryAuditRepository } from '../../test/support/fakes.js';
import { type FakeGuardian, startFakeGuardian } from '../../test/support/fake-guardian.js';
import { canonicalJson, verifyChain } from './audit-chain.js';
import { AUDIT_CODES, deriveCode, resolveCode } from './audit-codes.js';
import {
  maskIp,
  parseActor,
  parseResource,
  stripSecretColumns,
  summarizeUserAgent,
} from './audit-map.js';
import { dataChangesBatchBody, auditEventsBatchBody } from './audit.dto.js';
import type { DataChangeRecord } from './audit.model.js';
import { compareVersions, computeFields, stateAt, summarize } from './data-changes.js';
import { GuardianAdapter } from './sources/guardian.adapter.js';
import { CircuitBreaker, TtlValue } from './sources/http.js';
import { RelaySourceClient } from './sources/relay-source.js';
import { AuditSourceUnavailableException } from './sources/source-errors.js';

const base = {
  occurredAt: new Date('2026-01-01T00:00:00Z'),
  source: 'crm-bff',
  module: 'crm',
  outcome: 'success' as const,
  actor: { userId: '1', provider: 'user' },
  resource: { type: 'contact', id: '9' },
};

describe('cadena hash de eventos', () => {
  const build = async (n: number) => {
    const repo = new InMemoryAuditRepository();
    for (let i = 0; i < n; i += 1) {
      await repo.insert({
        ...base,
        action: 'contacts.create',
        eventId: `e${i}`,
        detail: { b: 2, a: i },
      });
    }
    return repo;
  };

  it('verifica una cadena íntegra y valida el orden canónico', async () => {
    const repo = await build(5);
    const result = await verifyChain((after, limit) => repo.chainBatch(after, limit), 2);
    expect(result).toEqual({ ok: true, checked: 5 });
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: undefined }] })).toBe('{"a":[{"d":1}],"b":1}');
  });

  it('detecta contenido alterado, hueco de seq y encadenado roto', async () => {
    const tampered = await build(4);
    (tampered.events[2] as { code: string }).code = 'OTRO';
    expect(await verifyChain((a, l) => tampered.chainBatch(a, l))).toMatchObject({
      ok: false,
      brokenAt: { seq: 3, code: 'HASH_MISMATCH' },
    });
    const gap = await build(4);
    gap.events.splice(1, 1);
    expect(await verifyChain((a, l) => gap.chainBatch(a, l))).toMatchObject({
      brokenAt: { seq: 3, code: 'SEQ_GAP' },
    });
    const prev = await build(3);
    (prev.events[2] as { prevHash: string }).prevHash = 'x'.repeat(64);
    expect(await verifyChain((a, l) => prev.chainBatch(a, l))).toMatchObject({
      brokenAt: { seq: 3, code: 'PREV_HASH_MISMATCH' },
    });
  });

  it('tras una purga del prefijo la primera fila presente es el ancla', async () => {
    const repo = await build(4);
    repo.events.splice(0, 2);
    expect(await verifyChain((a, l) => repo.chainBatch(a, l))).toEqual({ ok: true, checked: 2 });
  });
});

describe('catálogo y mapeos', () => {
  it('deriva códigos válidos y resuelve textos', () => {
    expect(deriveCode('users.create')).toBe('USERS_CREATE');
    expect(deriveCode('9x')).toMatch(/^[A-Z]/);
    expect(resolveCode('USERS_CREATE', 'en').name).toBe('User created');
    expect(
      resolveCode('PERMISSION_DENIED', 'es', { resource: 'GET /x', required: 'a:b.c' }).description,
    ).toContain('GET /x');
    expect(resolveCode('NOPE_X', 'es', null, 'legado')).toEqual({
      code: 'NOPE_X',
      name: 'legado',
      description: '',
    });
    expect(Object.keys(AUDIT_CODES)).toContain('LOGIN_FAILED');
  });

  it('actor, recurso, IP, user-agent y secretos', () => {
    expect(parseActor('user:42')).toEqual({ id: '42', provider: 'user' });
    expect(parseActor('solo')).toEqual({ id: 'solo' });
    expect(parseResource('user:42')).toEqual({ type: 'user', id: '42' });
    expect(parseResource('GET /api/x')).toEqual({ type: 'GET /api/x' });
    expect(parseResource(undefined)).toEqual({ type: '' });
    expect(maskIp('10.1.2.3')).toBe('10.1.2.x');
    expect(maskIp('::ffff:10.1.2.3')).toBe('10.1.2.x');
    expect(maskIp('2001:db8:1:2::1')).toBe('2001:db8:1::x');
    expect(maskIp('rara')).toBeUndefined();
    expect(summarizeUserAgent('Mozilla Chrome/120 Windows NT')).toBe('Chrome / Windows');
    expect(summarizeUserAgent('???')).toBeUndefined();
    expect(stripSecretColumns({ name: 'a', password_hash: 'x', api_token: 'y' })).toEqual({
      name: 'a',
    });
    expect(stripSecretColumns(null)).toBeNull();
  });

  it('el lote publicado por bff-kit (DataChange) cumple el esquema de ingest', () => {
    const change: DataChange = {
      source: 'crm-bff',
      seq: 1,
      table: 't',
      recordId: '1',
      operation: 'I',
      audVersion: 1,
      changedColumns: ['name'],
      oldData: null,
      newData: { name: 'a' },
      checksum: null,
      prevSignature: null,
      changeSignature: null,
      actor: 'user:1',
      reason: null,
      traceId: null,
      ip: null,
      userAgent: null,
      origin: 'http',
      at: '2026-01-01T00:00:00.000Z',
      prevRowHash: 'a',
      rowHash: 'b',
    };
    expect(dataChangesBatchBody.safeParse({ source: 'crm-bff', changes: [change] }).success).toBe(
      true,
    );
    expect(auditEventsBatchBody.safeParse({ source: 'guardian', events: [] }).success).toBe(false);
    expect(
      auditEventsBatchBody.safeParse({
        source: 'crm-bff',
        events: [
          {
            eventId: 'e1',
            code: 'login-bad',
            outcome: 'success',
            actor: 'u',
            occurredAt: '2026-01-01T00:00:00Z',
          },
        ],
      }).success,
    ).toBe(false);
  });
});

const rec = (
  over: Partial<DataChangeRecord> & Pick<DataChangeRecord, 'seq' | 'version' | 'operation'>,
): DataChangeRecord => {
  const oldData = over.oldData ?? null;
  const newData = over.newData ?? null;
  const changedColumns = over.changedColumns ?? [];
  return {
    id: `id-${over.seq}`,
    source: 'crm-bff',
    module: 'crm',
    table: 'contact',
    recordId: '1',
    fields: computeFields(over.operation, changedColumns, oldData, newData),
    checksum: null,
    actor: 'user:a',
    reason: null,
    traceId: null,
    at: new Date(2026, 0, over.seq),
    ...over,
    oldData,
    newData,
    changedColumns,
  };
};

describe('campos, resumen y comparación de versiones', () => {
  const history: DataChangeRecord[] = [
    rec({
      seq: 1,
      version: 1,
      operation: 'I',
      changedColumns: ['id', 'name', 'notes', 'secret_hash'],
      newData: { id: 1, name: 'Ana', notes: null },
    }),
    rec({
      seq: 2,
      version: 2,
      operation: 'U',
      actor: 'user:b',
      changedColumns: ['name', 'secret_hash'],
      oldData: { id: 1, name: 'Ana' },
      newData: { id: 1, name: 'Anita' },
    }),
    rec({
      seq: 3,
      version: 3,
      operation: 'U',
      changedColumns: ['notes', 'tags'],
      oldData: { notes: null },
      newData: { notes: 'hola', tags: { a: [1] } },
    }),
    rec({
      seq: 4,
      version: 4,
      operation: 'D',
      changedColumns: ['id', 'name', 'notes', 'tags'],
      oldData: { id: 1, name: 'Anita', notes: 'hola', tags: { a: [1] } },
    }),
  ];

  it('computeFields respeta las reglas 3 a 5 del contrato', () => {
    const insert = history[0]!.fields;
    expect(insert).toContainEqual({ field: 'name', kind: 'added', after: 'Ana' });
    expect(insert).toContainEqual({ field: 'notes', kind: 'added', after: null });
    expect(insert).toContainEqual({ field: 'secret_hash', kind: 'redacted' });
    expect(insert.find((f) => f.kind === 'added' && 'before' in f)).toBeUndefined();
    const redacted = history[1]!.fields.find((f) => f.field === 'secret_hash');
    expect(redacted).toEqual({ field: 'secret_hash', kind: 'redacted' });
    expect(history[1]!.fields.find((f) => f.field === 'name')).toEqual({
      field: 'name',
      kind: 'changed',
      before: 'Ana',
      after: 'Anita',
    });
    expect(history[2]!.fields.find((f) => f.field === 'tags')).toEqual({
      field: 'tags',
      kind: 'added',
      after: { a: [1] },
    });
    const del = history[3]!.fields;
    expect(del.every((f) => f.kind === 'removed' && !('after' in f))).toBe(true);
    expect(del.map((f) => f.field)).toEqual(['id', 'name', 'notes', 'tags']);
  });

  it('resumen de todo el registro con colaboradores', () => {
    const s = summarize(history);
    expect(s.changes).toBe(4);
    expect(s.contributors[0]).toEqual({ actor: 'user:a', count: 3 });
    expect(s.fieldsTouched).toBe(5);
    expect(s.additions).toBeGreaterThan(0);
    expect(s.deletions).toBeGreaterThan(0);
  });

  it('reconstruye el estado y compara dos versiones', () => {
    expect(stateAt(history, 2).values).toEqual({ id: 1, name: 'Anita', notes: null });
    expect(stateAt(history, 2).unknown.has('secret_hash')).toBe(true);
    expect(stateAt(history, 4).exists).toBe(false);
    expect(compareVersions(history, 2, 2)).toEqual([]);
    const diff = compareVersions(history, 1, 3);
    expect(diff).toContainEqual({ field: 'name', kind: 'changed', before: 'Ana', after: 'Anita' });
    expect(diff).toContainEqual({ field: 'notes', kind: 'changed', before: null, after: 'hola' });
    expect(diff).toContainEqual({ field: 'tags', kind: 'added', after: { a: [1] } });
    expect(diff).toContainEqual({ field: 'secret_hash', kind: 'redacted' });
    const toDeleted = compareVersions(history, 3, 4);
    expect(toDeleted.filter((f) => f.kind === 'removed').map((f) => f.field)).toEqual([
      'id',
      'name',
      'notes',
      'tags',
    ]);
  });

  it('sin el insert (purgado) usa el old_data de la primera versión como estado previo', () => {
    const partial = history.slice(1, 3);
    expect(compareVersions(partial, 2, 3)).toContainEqual({
      field: 'notes',
      kind: 'added',
      after: 'hola',
    });
    expect(compareVersions(partial, 2, 3).some((f) => f.field === 'id')).toBe(false);
  });
});

describe('circuito y caché', () => {
  it('abre tras N fallos, se cierra tras el enfriamiento o un éxito', () => {
    let now = 0;
    const b = new CircuitBreaker(2, 1000, () => now);
    b.failure();
    expect(b.isOpen).toBe(false);
    b.failure();
    expect(b.isOpen).toBe(true);
    now = 1500;
    expect(b.isOpen).toBe(false);
    b.failure();
    b.success();
    b.failure();
    expect(b.isOpen).toBe(false);
  });

  it('TtlValue cachea dentro del TTL', async () => {
    let now = 0;
    let loads = 0;
    const v = new TtlValue(100, () => now);
    const load = async () => ++loads;
    await v.get(load);
    await v.get(load);
    now = 200;
    await v.get(load);
    expect(loads).toBe(2);
  });
});

describe('adaptador de guardian (servidor HTTP fake)', () => {
  let fake: FakeGuardian;
  const config = (url: string) => ({
    issuer: url,
    tenantId: 't1',
    clientId: 'cid',
    clientSecret: 'csecret',
    timeoutMs: 1000,
    breakerFailures: 2,
    breakerCooldownMs: 60_000,
  });
  beforeAll(async () => {
    fake = await startFakeGuardian();
  });
  afterAll(async () => fake.close());

  it('autentica con client credentials una sola vez, lista y mapea eventos', async () => {
    const guardian = new GuardianAdapter(config(fake.url), fetch);
    const page = await guardian.listEvents({ limit: 2, lang: 'es' });
    expect(page.nextCursor).toBe('2');
    expect(page.items[0]).toMatchObject({
      id: '3',
      source: 'guardian',
      seq: 3,
      code: 'LOGIN_SUCCEEDED',
      outcome: 'success',
      actor: { id: 'u3', provider: 'user' },
      module: 'guardian',
      traceId: 'trace-aaaa1111',
      hash: 'h3',
    });
    const next = await guardian.listEvents({ limit: 2, lang: 'en', cursor: '2' });
    expect(next.nextCursor).toBeNull();
    expect(next.items[0]?.outcome).toBe('success');
    expect(fake.calls.filter((c) => c.path === '/oauth2/token')).toHaveLength(1);
    expect(
      (await guardian.listEvents({ limit: 5, lang: 'es', outcome: 'denied' })).items,
    ).toHaveLength(1);
    expect((await guardian.listEvents({ limit: 5, lang: 'es', module: 'crm' })).items).toEqual([]);
    expect((await guardian.listEvents({ limit: 5, lang: 'es', q: 'evento 3' })).items).toHaveLength(
      1,
    );
  });

  it('detalle con datos de la traza (campos no disponibles como redacted) y evento inexistente', async () => {
    const guardian = new GuardianAdapter(config(fake.url), fetch);
    const found = await guardian.getEvent('3', 'es');
    expect(found?.event.dataChangesCount).toBe(1);
    expect(found?.dataChanges[0]).toMatchObject({
      table: 'role',
      operation: 'update',
      version: 2,
      fields: [{ field: 'description', kind: 'redacted' }],
    });
    expect(await guardian.getEvent('2', 'es')).not.toBeNull();
    expect(await guardian.getEvent('99', 'es')).toBeNull();
    expect(await guardian.getEvent('abc', 'es')).toBeNull();
  });

  it('cambios de datos, historial de un registro y verificación', async () => {
    const guardian = new GuardianAdapter(config(fake.url), fetch);
    const page = await guardian.listData({ limit: 2, operation: 'update' });
    expect(page.items.map((c) => c.version)).toEqual([3, 2]);
    expect(page.items[0]).toMatchObject({
      source: 'guardian',
      operation: 'update',
      table: 'role',
      recordId: 'Rl3n',
    });
    const changes = await guardian.recordChanges('role', 'rec-1', 100);
    expect(changes.map((c) => c.seq)).toEqual([1, 2, 3]);
    expect(changes[0]?.fields[0]).toMatchObject({ kind: 'added' });
    expect(await guardian.verify('events')).toMatchObject({
      source: 'guardian',
      scope: 'events',
      ok: true,
      checked: 3,
    });
    expect(await guardian.verify('data')).toMatchObject({
      scope: 'data',
      ok: false,
      brokenAt: { seq: 7, code: 'DATA_CHAIN_BROKEN' },
    });
  });

  it('un token rechazado se renueva; credenciales malas lo dejan caído', async () => {
    const bad = new GuardianAdapter({ ...config(fake.url), clientSecret: 'mal' }, fetch);
    await expect(bad.listEvents({ limit: 1, lang: 'es' })).rejects.toBeInstanceOf(
      AuditSourceUnavailableException,
    );
    expect((await bad.health()).up).toBe(false);
  });

  it('si guardian cae: 503 sin bloquear, abre el circuito y se recupera', async () => {
    let now = 0;
    const guardian = new GuardianAdapter(config(fake.url), fetch, () => now);
    fake.down = true;
    await expect(guardian.listEvents({ limit: 1, lang: 'es' })).rejects.toBeInstanceOf(
      AuditSourceUnavailableException,
    );
    await expect(guardian.listEvents({ limit: 1, lang: 'es' })).rejects.toBeInstanceOf(
      AuditSourceUnavailableException,
    );
    const before = fake.calls.length;
    await expect(guardian.listEvents({ limit: 1, lang: 'es' })).rejects.toBeInstanceOf(
      AuditSourceUnavailableException,
    );
    expect(fake.calls.length).toBe(before); // circuito abierto: no llama
    expect((await guardian.health()).up).toBe(false);
    fake.down = false;
    now = 120_000;
    expect((await guardian.listEvents({ limit: 1, lang: 'es' })).items).toHaveLength(1);
  });

  it('timeout de red cuenta como caída', async () => {
    const guardian = new GuardianAdapter(config('http://127.0.0.1:1'), fetch);
    await expect(guardian.verify('events')).rejects.toBeInstanceOf(AuditSourceUnavailableException);
  });
});

describe('cliente de verify de un BFF', () => {
  it('mapea el resultado, y marca unavailable si no responde', async () => {
    const calls: { url: string; key: string | null }[] = [];
    const ok = (body: unknown): typeof fetch =>
      (async (url: string, init?: RequestInit) => {
        calls.push({ url, key: new Headers(init?.headers).get('x-api-key') });
        return new Response(JSON.stringify(body), { status: 200 });
      }) as unknown as typeof fetch;
    const cfg = { id: 'crm-bff', url: 'http://crm/api/crm/v1/internal/data-audit', apiKey: 'k1' };
    const good = await new RelaySourceClient(
      cfg,
      ok({ ok: true, checked: 10, verifiedAt: '2026-01-01T00:00:00.000Z' }),
      500,
    ).verify();
    expect(good).toMatchObject({ source: 'crm-bff', scope: 'data', ok: true, checked: 10 });
    expect(calls[0]).toEqual({
      url: 'http://crm/api/crm/v1/internal/data-audit/verify',
      key: 'k1',
    });
    const broken = await new RelaySourceClient(
      cfg,
      ok({ ok: false, checked: 4, brokenAtSeq: 5, failure: 'ROW_HASH_MISMATCH' }),
      500,
    ).verify();
    expect(broken.brokenAt).toEqual({ seq: 5, code: 'ROW_HASH_MISMATCH' });
    const failing = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    expect(await new RelaySourceClient(cfg, failing, 500).verify()).toMatchObject({
      ok: false,
      error: 'unavailable',
    });
    expect(
      await new RelaySourceClient(cfg, ok({ ok: false, unavailable: true }), 500).verify(),
    ).toMatchObject({ error: 'unavailable' });
    expect(await new RelaySourceClient(cfg, failing, 500).ping()).toBe(false);
    expect(await new RelaySourceClient(cfg, ok({}), 500).ping()).toBe(true);
  });
});
