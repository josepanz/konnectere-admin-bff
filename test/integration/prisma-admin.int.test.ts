import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaAuditRepository } from '../../src/audit/prisma-audit.repository.js';
import { PrismaService } from '../../src/prisma.service.js';
import { PrismaSettingsRepository } from '../../src/settings/prisma-settings.repository.js';

// Requiere Postgres con la migración aplicada: TEST_DATABASE_URL=postgresql://... pnpm test:integration
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('repositorios Prisma (Postgres real)', () => {
  const prisma = new PrismaService(url as string);
  const audit = new PrismaAuditRepository(prisma);
  const settings = new PrismaSettingsRepository(prisma);
  afterAll(async () => prisma.onModuleDestroy());
  const tag = randomUUID().slice(0, 8);
  const base = {
    actor: { userId: `u-${tag}`, provider: 'local' },
    action: 'it.create',
    resource: { type: 'thing', id: tag },
    module: 'it',
    outcome: 'success' as const,
    occurredAt: new Date(),
    source: 'test',
  };

  it('auditoría: idempotencia, filtros y cursor', async () => {
    const first = await audit.insert({ ...base, idempotencyKey: `k-${tag}`, bodyHash: 'h1' });
    expect(first.created).toBe(true);
    const again = await audit.insert({ ...base, idempotencyKey: `k-${tag}`, bodyHash: 'h1' });
    expect(again).toMatchObject({ created: false, record: { id: first.record.id } });
    await expect(
      audit.insert({ ...base, idempotencyKey: `k-${tag}`, bodyHash: 'otro' }),
    ).rejects.toMatchObject({ status: 409 });
    await audit.insert({ ...base, action: 'it.delete', outcome: 'failure', metadata: { a: 1 } });
    const all = await audit.list({ actor: `u-${tag}`, limit: 10 });
    expect(all.map((e) => e.action)).toEqual(['it.delete', 'it.create']);
    expect((await audit.list({ actor: `u-${tag}`, outcome: 'failure', limit: 10 })).length).toBe(1);
    expect((await audit.list({ actor: `u-${tag}`, action: 'CREATE', limit: 10 })).length).toBe(1);
    const page2 = await audit.list({ actor: `u-${tag}`, limit: 10, cursor: all[0]?.id });
    expect(page2.map((e) => e.action)).toEqual(['it.create']);
  });

  it('audit_event es append-only: UPDATE y DELETE se rechazan', async () => {
    const { record } = await audit.insert({ ...base, action: 'it.immutable' });
    await expect(
      prisma.auditEvent.update({ where: { id: record.id }, data: { action: 'x' } }),
    ).rejects.toThrow(/append-only/);
    await expect(prisma.auditEvent.delete({ where: { id: record.id } })).rejects.toThrow(
      /append-only/,
    );
    await expect(
      prisma.$executeRaw`DELETE FROM audit_event WHERE id = ${record.id}::uuid`,
    ).rejects.toThrow(/append-only/);
  });

  it('purga de retención: borra lo vencido y solo por esa vía (DELETE directo sigue rechazado)', async () => {
    const old = new Date(Date.now() - 1000 * 86_400_000);
    const { record } = await audit.insert({ ...base, action: 'it.old', occurredAt: old });
    const recent = await audit.insert({ ...base, action: 'it.recent' });
    expect(
      await audit.purgeOlderThan(new Date(Date.now() - 365 * 86_400_000), 1),
    ).toBeGreaterThanOrEqual(1);
    expect(await prisma.auditEvent.findUnique({ where: { id: record.id } })).toBeNull();
    expect(await prisma.auditEvent.findUnique({ where: { id: recent.record.id } })).not.toBeNull();
    await expect(
      prisma.$executeRaw`DELETE FROM audit_event WHERE id = ${recent.record.id}::uuid`,
    ).rejects.toThrow(/append-only/);
  });

  it('settings: upsert con historial transaccional y reset', async () => {
    const key = `it.${tag}`;
    await settings.set(key, 1, 'u1', 'r1');
    await settings.set(key, 2, 'u2');
    expect((await settings.get(key))?.value).toBe(2);
    expect(await settings.reset(key, 'u3')).toBe(true);
    expect(await settings.reset(key, 'u3')).toBe(false);
    const history = await settings.history(key, 10);
    expect(history.map((h) => [h.oldValue, h.newValue])).toEqual([
      [2, null],
      [1, 2],
      [null, 1],
    ]);
    await expect(prisma.settingHistory.deleteMany({ where: { key } })).rejects.toThrow(
      /append-only/,
    );
  });
});
