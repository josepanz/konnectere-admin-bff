import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { SettingsService } from '../settings/settings.service.js';
import { AuditRepository } from './audit.repository.js';

const DAY_MS = 86_400_000;
const FIRST_RUN_DELAY_MS = 60_000;

/**
 * Purga programada de la auditoría vencida según el setting `audit.retentionDays`. Corre cada
 * `AUDIT_PURGE_INTERVAL_MINUTES` (0 = desactivada). Es idempotente, así que varias réplicas pueden ejecutarla.
 */
@Injectable()
export class AuditRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditRetentionService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly repo: AuditRepository,
    private readonly settings: SettingsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    const minutes = this.config.auditPurgeIntervalMinutes;
    if (minutes <= 0 || this.config.nodeEnv === 'test') return;
    const loop = () => {
      void this.runOnce().finally(() => {
        this.timer = setTimeout(loop, minutes * 60_000);
        this.timer.unref();
      });
    };
    this.timer = setTimeout(loop, FIRST_RUN_DELAY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Una pasada de purga; nunca lanza (se registra el error y se reintenta en el próximo ciclo). */
  async runOnce(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const days = (await this.settings.get('audit.retentionDays')).value as number;
      const deleted = await this.repo.purgeOlderThan(new Date(now.getTime() - days * DAY_MS));
      if (deleted > 0)
        this.logger.log(`Auditoría: ${deleted} eventos anteriores a ${days} días purgados`);
      return deleted;
    } catch (error) {
      this.logger.error(
        `Falló la purga de auditoría: ${error instanceof Error ? error.message : 'error'}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
