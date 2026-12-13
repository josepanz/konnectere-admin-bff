import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DataAuditService } from '@konnectere/bff-kit';
import { APP_CONFIG, type AppConfig } from '../../config/app-config.js';

/**
 * Anclaje periódico de la cadena de auditoría de datos (`DataAuditService.anchor()`): un ancla global por pasada
 * con las transacciones ya cerradas. `DATA_AUDIT_ANCHOR_INTERVAL_MS=0` lo desactiva. Es idempotente, así que
 * varias réplicas pueden ejecutarlo.
 */
@Injectable()
export class DataAuditAnchorJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DataAuditAnchorJob.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly audit: DataAuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    const interval = this.config.dataAuditAnchorIntervalMs;
    if (interval <= 0 || !this.config.dataAudit.enabled || this.config.nodeEnv === 'test') return;
    this.timer = setInterval(() => void this.runOnce(), interval);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Una pasada; nunca lanza. */
  async runOnce(): Promise<{ id: number; rows: number; digest: string } | null> {
    try {
      const anchor = await this.audit.anchor();
      if (anchor) this.logger.log(`Ancla ${anchor.id}: ${anchor.rows} filas`);
      return anchor;
    } catch (error) {
      this.logger.warn(`anclaje: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}
