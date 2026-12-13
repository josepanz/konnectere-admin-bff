import { describe, expect, it, vi } from 'vitest';
import type { DataAuditConfig, DataAuditService, TransactionalClient } from '@konnectere/bff-kit';
import type { DataChange } from '@konnectere/contracts';
import { InMemoryAuditRepository } from '../../../test/support/fakes.js';
import type { AppConfig } from '../../config/app-config.js';
import { AuditService } from '../audit.service.js';
import type { AuditIngestService } from '../audit-ingest.service.js';
import { DataAuditAnchorJob } from './anchor.service.js';
import { SelfAuditEventSink } from './self-event-sink.js';
import { SelfDataRelay } from './self-relay.service.js';

const relayConfig = { relay: { enabled: true, batchSize: 2, intervalMs: 1000 } } as DataAuditConfig;
const change = (seq: number): DataChange => ({ seq }) as DataChange;

function relayWith(opts: { locked?: boolean; changes?: DataChange[]; cursorRow?: unknown[] }) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $queryRawUnsafe: vi.fn(async (sql: string, ...values: unknown[]) => {
      queries.push({ sql, values });
      if (sql.includes('pg_try_advisory_xact_lock')) return [{ ok: !opts.locked }];
      if (sql.includes('SELECT last_tx_id')) return opts.cursorRow ?? [];
      return [];
    }),
  };
  const client = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const audit = {
    source: 'konnectere',
    changesAfter: vi.fn(async () => ({ changes: opts.changes ?? [], last: { txId: 9, seq: 7 } })),
  };
  const ingest = {
    ingestDataChanges: vi.fn(async () => ({ received: 0, inserted: 0, duplicates: 0 })),
  };
  const relay = new SelfDataRelay(
    client as unknown as TransactionalClient,
    relayConfig,
    audit as unknown as DataAuditService,
    ingest as unknown as AuditIngestService,
  );
  return { relay, queries, audit, ingest };
}

describe('SelfDataRelay', () => {
  it('copia el lote con el cursor leído y lo avanza', async () => {
    const { relay, queries, audit, ingest } = relayWith({
      changes: [change(6), change(7)],
      cursorRow: [{ last_tx_id: '3', last_seq: 5n }],
    });
    expect(await relay.relayOnce()).toBe(2);
    expect(audit.changesAfter).toHaveBeenCalledWith({ txId: 3, seq: 5 }, 2, expect.anything());
    expect(ingest.ingestDataChanges).toHaveBeenCalledWith(
      { source: 'konnectere', changes: [change(6), change(7)] },
      'konnectere',
    );
    const upsert = queries.find((q) => q.sql.includes('INSERT INTO data_audit_relay_cursor'));
    expect(upsert?.values).toEqual(['konnectere', 9, 7]);
  });

  it('sin cambios o con el lock tomado por otra réplica no hace nada', async () => {
    expect(await relayWith({}).relay.relayOnce()).toBe(0);
    const locked = relayWith({ locked: true, changes: [change(1)] });
    expect(await locked.relay.relayOnce()).toBe(0);
    expect(locked.ingest.ingestDataChanges).not.toHaveBeenCalled();
  });

  it('un fallo del ingest propaga (el cursor no avanza porque la transacción se revierte)', async () => {
    const { relay, ingest } = relayWith({ changes: [change(1)] });
    ingest.ingestDataChanges.mockRejectedValueOnce(new Error('db'));
    await expect(relay.relayOnce()).rejects.toThrow('db');
  });
});

describe('DataAuditAnchorJob', () => {
  const job = (anchor: () => Promise<unknown>) =>
    new DataAuditAnchorJob(
      { anchor } as unknown as DataAuditService,
      {
        nodeEnv: 'test',
        dataAudit: { enabled: true },
        dataAuditAnchorIntervalMs: 1000,
      } as unknown as AppConfig,
    );

  it('devuelve el ancla y nunca lanza', async () => {
    expect(await job(async () => ({ id: 1, rows: 3, digest: 'd' })).runOnce()).toMatchObject({
      id: 1,
    });
    expect(await job(async () => null).runOnce()).toBeNull();
    expect(
      await job(async () => {
        throw new Error('db caída');
      }).runOnce(),
    ).toBeNull();
  });

  it('en test no programa el temporizador', () => {
    const j = job(async () => null);
    j.onModuleInit();
    j.onModuleDestroy();
  });
});

describe('SelfAuditEventSink', () => {
  it('escribe los eventos de bff-kit (PERMISSION_DENIED) directo en la cadena central', async () => {
    const repo = new InMemoryAuditRepository();
    const sink = new SelfAuditEventSink(new AuditService(repo));
    await sink.emit({
      code: 'PERMISSION_DENIED',
      outcome: 'denied',
      actor: 'user:42',
      resource: 'GET /api/admin/v1/users',
      traceId: 'trace-12345678',
      ip: '10.0.0.x',
      detail: { required: 'admin:users.read' },
    });
    expect(repo.events[0]).toMatchObject({
      source: 'admin-bff',
      code: 'PERMISSION_DENIED',
      result: 'denied',
      outcome: 'failure',
      actor: { userId: '42', provider: 'user' },
      traceId: 'trace-12345678',
      detail: { required: 'admin:users.read' },
    });
  });
});
