import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DataAuditService,
  auditPrisma,
  dataAuditConfigFromEnv,
  runWithAuditContext,
  type TransactionalClient,
} from '@konnectere/bff-kit';
import { verifyChain } from '../../src/audit/audit-chain.js';
import { AuditIngestService } from '../../src/audit/audit-ingest.service.js';
import { PrismaAuditRepository } from '../../src/audit/prisma-audit.repository.js';
import { PrismaDataChangeRepository } from '../../src/audit/prisma-data-change.repository.js';
import { SelfDataRelay } from '../../src/audit/data-audit/self-relay.service.js';
import type { AuditSourceRegistry } from '../../src/audit/sources/audit-source.registry.js';
import { PrismaService } from '../../src/prisma.service.js';

// Requiere Postgres con las migraciones aplicadas: TEST_DATABASE_URL=postgresql://... pnpm test:integration
// En el CI corre contra un service container de Postgres 18 (ver .github/workflows/ci.yml).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('ecosistema de auditoría (Postgres real, Prisma 7)', () => {
  const prisma = new PrismaService(url as string);
  const audited = auditPrisma(prisma);
  const config = dataAuditConfigFromEnv({
    DATA_AUDIT_ENABLED: 'true',
    AUDIT_SOURCE_ID: 'konnectere',
  });
  const service = new DataAuditService(prisma as unknown as TransactionalClient, config);
  const events = new PrismaAuditRepository(prisma);
  const data = new PrismaDataChangeRepository(prisma);
  afterAll(async () => prisma.onModuleDestroy());
  const tag = randomUUID().slice(0, 8);

  const ctx = (suffix: string) => ({
    actor: `user:${tag}-${suffix}`,
    reason: `motivo ${suffix}`,
    traceId: `trace-${tag}-${suffix}`,
    ip: '10.0.0.x',
    userAgent: 'Chrome / Windows',
  });
  const history = async (key: string) =>
    (await service.list({ table: 'setting', recordId: key, limit: 50 })).items;

  describe('auditPrisma contra Prisma 7 real: actor, motivo y traza llegan al log', () => {
    it('create / update / delete con contexto ambiente', async () => {
      const key = `it.${tag}.crud`;
      const c = ctx('crud');
      await runWithAuditContext(c, async () => {
        await audited.setting.create({ data: { key, value: 1, updatedBy: 'u' } });
        await audited.setting.update({ where: { key }, data: { value: 2 } });
        await audited.setting.delete({ where: { key } });
      });
      const rows = await history(key);
      expect(rows.map((r) => r.operation)).toEqual(['D', 'U', 'I']);
      for (const row of rows) {
        expect(row).toMatchObject({
          actor: c.actor,
          reason: c.reason,
          traceId: c.traceId,
          table: 'setting',
          recordId: key,
        });
      }
      const [, update, insert] = rows;
      expect(insert?.audVersion).toBe(1);
      expect(update?.audVersion).toBe(2);
      expect(update?.changedColumns).toContain('value');
      expect(update?.oldData).toMatchObject({ value: 1 });
      expect(update?.newData).toMatchObject({ value: 2 });
    });

    it('$transaction interactivo: todas las escrituras comparten el contexto', async () => {
      const key = `it.${tag}.interactive`;
      const c = ctx('interactive');
      await runWithAuditContext(c, () =>
        audited.$transaction(async (tx) => {
          await tx.setting.create({ data: { key, value: 1, updatedBy: 'u' } });
          await tx.setting.update({ where: { key }, data: { value: 2 } });
          await tx.settingHistory.create({ data: { key, newValue: 2, changedBy: 'u' } });
        }),
      );
      const rows = await history(key);
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.actor === c.actor && r.traceId === c.traceId)).toBe(true);
      expect(rows.every((r) => r.reason === c.reason)).toBe(true);
    });

    it('$transaction por lote y revertida: el rollback no deja rastro', async () => {
      const key = `it.${tag}.batch`;
      const c = ctx('batch');
      await runWithAuditContext(c, () =>
        audited.$transaction([
          audited.setting.create({ data: { key, value: 1, updatedBy: 'u' } }),
          audited.setting.update({ where: { key }, data: { value: 3 } }),
        ]),
      );
      expect((await history(key)).every((r) => r.actor === c.actor)).toBe(true);

      const failing = `it.${tag}.rollback`;
      await expect(
        runWithAuditContext(ctx('rollback'), () =>
          audited.$transaction(async (tx) => {
            await tx.setting.create({ data: { key: failing, value: 1, updatedBy: 'u' } });
            throw new Error('falla de negocio');
          }),
        ),
      ).rejects.toThrow('falla de negocio');
      expect(await history(failing)).toEqual([]);
    });

    it('sin contexto el trigger usa system:<application_name> y un no-op no genera versión', async () => {
      const key = `it.${tag}.system`;
      await audited.setting.create({ data: { key, value: 1, updatedBy: 'u' } });
      await prisma.$executeRaw`UPDATE setting SET value = '1'::jsonb WHERE key = ${key}`;
      const rows = await history(key);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actor).toMatch(/^system:/);
    });

    it('verify de la cadena y ancla periódica', async () => {
      expect(await service.verify()).toMatchObject({ ok: true });
      const anchor = await service.anchor();
      if (anchor) expect(anchor.rows).toBeGreaterThan(0);
      expect(await service.verify()).toMatchObject({ ok: true });
      expect(await service.verify({ table: 'setting', recordId: `it.${tag}.crud` })).toMatchObject({
        ok: true,
      });
    });
  });

  it('relay propio: copia el log a data_change (source + seq idempotente) con el contexto', async () => {
    const key = `it.${tag}.relay`;
    const c = ctx('relay');
    // `async` + `await`: una PrismaPromise es perezosa y, devuelta sin esperar, se ejecutaría fuera del contexto.
    await runWithAuditContext(c, async () => {
      await audited.setting.create({ data: { key, value: 5, updatedBy: 'u' } });
    });
    const ingest = new AuditIngestService(events, data, { invalidate() {} } as AuditSourceRegistry);
    const relay = new SelfDataRelay(
      prisma as unknown as TransactionalClient,
      config,
      service,
      ingest,
    );
    let copied = 0;
    for (let i = 0; i < 20; i += 1) {
      const n = await relay.relayOnce();
      copied += n;
      if (n === 0) break;
    }
    expect(copied).toBeGreaterThan(0);
    expect(await relay.relayOnce()).toBe(0);
    const stored = await data.recordChanges('konnectere', 'setting', key, 10);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      module: 'konnectere',
      operation: 'I',
      version: 1,
      actor: c.actor,
      reason: c.reason,
      traceId: c.traceId,
    });
    expect(stored[0]?.fields.some((f) => f.field === 'value' && f.kind === 'added')).toBe(true);
  });

  describe('eventos: cadena hash y filtros', () => {
    const base = {
      actor: { userId: `u-${tag}`, provider: 'user' },
      action: 'login.failed',
      code: 'LOGIN_FAILED',
      resource: { type: 'GET /x' },
      module: 'auth',
      outcome: 'failure' as const,
      occurredAt: new Date(),
      source: `it-${tag}`,
    };

    const chainOk = async () => verifyChain((after, limit) => events.chainBatch(after, limit));

    it('altas concurrentes de eventIds distintos: seq únicos, crecientes sin choques y cadena íntegra', async () => {
      // La cadena es global: otros tests/escritores pueden intercalar filas, así que no se exige que los seq
      // sean contiguos entre sí, sino únicos, y que la cadena completa (seq correlativos + hashes) verifique.
      for (let round = 0; round < 5; round += 1) {
        const inserted = await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            events.insert({ ...base, eventId: `e-${tag}-${round}-${i}`, detail: { round, i } }),
          ),
        );
        expect(inserted.every((r) => r.created)).toBe(true);
        const seqs = inserted.map((r) => r.record.seq as number);
        expect(new Set(seqs).size).toBe(8);
        expect(await chainOk()).toMatchObject({ ok: true });
      }
    });

    it('altas concurrentes del mismo eventId: una sola fila y el resto duplicados con el mismo id', async () => {
      for (let round = 0; round < 5; round += 1) {
        const eventId = `same-${tag}-${round}`;
        const results = await Promise.all(
          Array.from({ length: 8 }, () => events.insert({ ...base, eventId })),
        );
        expect(results.filter((r) => r.created)).toHaveLength(1);
        expect(new Set(results.map((r) => r.record.id)).size).toBe(1);
        const rows = await events.list({ source: base.source, limit: 100 });
        expect(rows.filter((r) => r.eventId === eventId)).toHaveLength(1);
      }
      expect(await chainOk()).toMatchObject({ ok: true });
    });

    it('idempotente por source + eventId tras la inserción', async () => {
      const first = await events.insert({ ...base, eventId: `idem-${tag}` });
      const again = await events.insert({ ...base, eventId: `idem-${tag}` });
      expect(again.created).toBe(false);
      expect(again.record.id).toBe(first.record.id);
    });

    it('filtros nuevos, resultado denied y descubrimiento de fuentes', async () => {
      await events.insert({
        ...base,
        eventId: `e-${tag}-d`,
        outcome: 'failure',
        result: 'denied',
        code: 'PERMISSION_DENIED',
        traceId: `td-${tag}`,
      });
      const denied = await events.list({ source: `it-${tag}`, outcome: 'denied', limit: 10 });
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ result: 'denied', outcome: 'failure' });
      const failures = await events.list({ source: `it-${tag}`, outcome: 'failure', limit: 50 });
      expect(failures.every((e) => e.result !== 'denied')).toBe(true);
      expect(await events.list({ traceId: `td-${tag}`, limit: 10 })).toHaveLength(1);
      expect(await events.list({ source: `it-${tag}`, q: 'permission', limit: 10 })).toHaveLength(
        1,
      );
      expect(
        await events.list({ source: `it-${tag}`, code: 'LOGIN_FAILED', limit: 2 }),
      ).toHaveLength(2);
      const found = await events.findById(denied[0]!.id);
      expect(found?.hash).toMatch(/^[0-9a-f]{64}$/);
      expect((await events.sources()).some((s) => s.source === `it-${tag}`)).toBe(true);
    });
  });

  describe('data_change: ingest idempotente e historial', () => {
    const source = `it-bff-${tag}`;
    const input = (seq: number, over: Record<string, unknown> = {}) => ({
      source,
      seq,
      module: 'it',
      table: 'contact',
      recordId: 'c1',
      operation: (seq === 1 ? 'I' : 'U') as 'I' | 'U',
      version: seq,
      changedColumns: ['name'],
      oldData: seq === 1 ? null : { name: `n${seq - 1}` },
      newData: { name: `n${seq}` },
      checksum: null,
      prevSignature: null,
      changeSignature: null,
      prevRowHash: null,
      rowHash: null,
      actor: 'user:a',
      reason: null,
      traceId: `dc-${tag}`,
      ip: null,
      userAgent: null,
      origin: 'http',
      at: new Date(2026, 0, seq),
      ...over,
    });

    it('createMany con skipDuplicates y versión calculada si el origen no la informa', async () => {
      expect(await data.insertMany([input(1), input(2), input(3, { version: null })])).toEqual({
        inserted: 3,
        duplicates: 0,
      });
      expect(await data.insertMany([input(2), input(4, { version: null })])).toEqual({
        inserted: 1,
        duplicates: 1,
      });
      const history = await data.recordChanges(source, 'contact', 'c1', 100);
      expect(history.map((h) => [h.seq, h.version])).toEqual([
        [1, 1],
        [2, 2],
        [3, 3],
        [4, 4],
      ]);
      expect(history[0]?.fields).toEqual([{ field: 'name', kind: 'added', after: 'n1' }]);
      expect(history[1]?.fields).toEqual([
        { field: 'name', kind: 'changed', before: 'n1', after: 'n2' },
      ]);
    });

    it('filtros, cursor, trazas y tope que conserva lo más reciente', async () => {
      const all = await data.list({ source, limit: 10 });
      expect(all.map((r) => r.seq)).toEqual([4, 3, 2, 1]);
      const page = await data.list({ source, limit: 2, cursor: all[1]?.id });
      expect(page.map((r) => r.seq)).toEqual([2, 1]);
      expect(await data.list({ source, operation: 'I', limit: 10 })).toHaveLength(1);
      expect(await data.list({ source, actor: 'user:b', limit: 10 })).toHaveLength(0);
      expect(await data.byTrace(`dc-${tag}`, 10)).toHaveLength(4);
      expect((await data.countByTrace([`dc-${tag}`, 'otra'])).get(`dc-${tag}`)).toBe(4);
      expect((await data.recordChanges(source, 'contact', 'c1', 2)).map((r) => r.seq)).toEqual([
        3, 4,
      ]);
      expect((await data.sources()).some((s) => s.source === source)).toBe(true);
    });

    it('data_change es append-only', async () => {
      await expect(prisma.dataChange.deleteMany({ where: { source } })).rejects.toThrow(
        /append-only/,
      );
      await expect(
        prisma.dataChange.updateMany({ where: { source }, data: { actor: 'x' } }),
      ).rejects.toThrow(/append-only/);
    });
  });
});
