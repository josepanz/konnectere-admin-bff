import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  DATA_AUDIT_CONFIG,
  DataAuditService,
  type DataAuditConfig,
  type RelayCursor,
  type RawQueryClient,
  type TransactionalClient,
} from '@konnectere/bff-kit';
import { PRISMA_RAW } from '../../prisma.tokens.js';
import { AuditIngestService } from '../audit-ingest.service.js';

const LOCK_KEY = 'knx.data_audit_self_relay';

/**
 * Relay de las tablas propias de admin-bff: copia `data_audit_log` a la tabla central `data_change` sin pasar por
 * HTTP (misma base). Usa el mismo cursor persistido `(tx_id, seq)` y la misma idempotencia `source + seq` que el
 * relay de bff-kit, así que reintentar un lote no duplica.
 */
@Injectable()
export class SelfDataRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SelfDataRelay.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(PRISMA_RAW) private readonly client: TransactionalClient,
    @Inject(DATA_AUDIT_CONFIG) private readonly config: DataAuditConfig,
    private readonly audit: DataAuditService,
    private readonly ingest: AuditIngestService,
  ) {}

  onModuleInit(): void {
    if (!this.config.relay.enabled || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), this.config.relay.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      let sent: number;
      do {
        sent = await this.relayOnce();
      } while (sent >= this.config.relay.batchSize);
    } catch (error) {
      this.logger.warn(`relay propio: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Una pasada; devuelve cuántas filas copió. */
  async relayOnce(): Promise<number> {
    const { batchSize } = this.config.relay;
    return this.client.$transaction(
      async (tx: RawQueryClient) => {
        const lock = await tx.$queryRawUnsafe<{ ok: boolean }[]>(
          'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok',
          LOCK_KEY,
        );
        if (!lock[0]?.ok) return 0;
        const cursor = await this.readCursor(tx);
        const { changes, last } = await this.audit.changesAfter(cursor, batchSize, tx);
        if (changes.length === 0) return 0;
        await this.ingest.ingestDataChanges(
          { source: this.audit.source, changes },
          this.audit.source,
        );
        await tx.$queryRawUnsafe(
          `INSERT INTO data_audit_relay_cursor (source, last_tx_id, last_seq, updated_at)
           VALUES ($1, $2::bigint, $3::bigint, CURRENT_TIMESTAMP)
           ON CONFLICT (source) DO UPDATE SET last_tx_id = EXCLUDED.last_tx_id,
             last_seq = EXCLUDED.last_seq, updated_at = CURRENT_TIMESTAMP`,
          this.audit.source,
          last.txId,
          last.seq,
        );
        return changes.length;
      },
      { timeout: 30_000, maxWait: 5000 },
    );
  }

  private async readCursor(tx: RawQueryClient): Promise<RelayCursor> {
    const rows = await tx.$queryRawUnsafe<
      { last_tx_id: bigint | number | string; last_seq: bigint | number | string }[]
    >(
      'SELECT last_tx_id, last_seq FROM data_audit_relay_cursor WHERE source = $1',
      this.audit.source,
    );
    return { txId: Number(rows[0]?.last_tx_id ?? 0), seq: Number(rows[0]?.last_seq ?? 0) };
  }
}
