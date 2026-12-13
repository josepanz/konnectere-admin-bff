import { describe, expect, it } from 'vitest';
import { InMemoryAuditRepository, InMemorySettingsRepository } from '../../test/support/fakes.js';
import type { AppConfig } from '../config/app-config.js';
import { SettingsService } from '../settings/settings.service.js';
import { AuditRetentionService } from './audit-retention.service.js';

const DAY = 86_400_000;
const config = { auditPurgeIntervalMinutes: 0, nodeEnv: 'test' } as AppConfig;

async function setup() {
  const repo = new InMemoryAuditRepository();
  const settings = new SettingsService(new InMemorySettingsRepository());
  const now = new Date('2026-12-13T00:00:00Z');
  for (const ageDays of [1, 100, 400, 800]) {
    await repo.insert({
      actor: { userId: 'u', provider: 'p' },
      action: `a.${ageDays}`,
      resource: { type: 't' },
      module: 'm',
      outcome: 'success',
      occurredAt: new Date(now.getTime() - ageDays * DAY),
      source: 's',
    });
  }
  return { repo, settings, now, service: new AuditRetentionService(repo, settings, config) };
}

describe('AuditRetentionService', () => {
  it('purga lo anterior a audit.retentionDays (default 365)', async () => {
    const { repo, service, now } = await setup();
    expect(await service.runOnce(now)).toBe(2);
    expect(repo.events.map((e) => e.action)).toEqual(['a.1', 'a.100']);
  });
  it('respeta el setting configurado', async () => {
    const { repo, service, settings, now } = await setup();
    await settings.set('audit.retentionDays', 30, 'admin');
    expect(await service.runOnce(now)).toBe(3);
    expect(repo.events.map((e) => e.action)).toEqual(['a.1']);
  });
  it('no lanza si el repositorio falla', async () => {
    const { repo, service, now } = await setup();
    repo.purgeOlderThan = async () => {
      throw new Error('db caída');
    };
    expect(await service.runOnce(now)).toBe(0);
  });
});
