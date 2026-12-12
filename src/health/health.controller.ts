import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  type HealthIndicatorResult,
} from '@nestjs/terminus';
import { Inject, Optional } from '@nestjs/common';
import { Public, REDIS_CLIENT } from '@konnectere/bff-kit';
import { AuditRepository } from '../audit/audit.repository.js';

interface Pingable {
  ping(): Promise<unknown>;
}

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref()),
  ]);

@ApiTags('health')
@Controller('health')
@Public()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    private readonly audit: AuditRepository,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Partial<Pingable>,
  ) {}

  @Get()
  @HealthCheck()
  @ApiOperation({ summary: 'Liveness' })
  live() {
    return this.health.check([]);
  }

  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness (Postgres y Redis si la estrategia es redis)' })
  ready() {
    const checks: (() => Promise<HealthIndicatorResult>)[] = [
      () => this.probe('postgres', () => this.audit.ping()),
    ];
    if (this.redis && typeof this.redis.ping === 'function') {
      const redis = this.redis as Pingable;
      checks.push(() => this.probe('redis', () => redis.ping()));
    }
    return this.health.check(checks);
  }

  private async probe(key: string, fn: () => Promise<unknown>): Promise<HealthIndicatorResult> {
    const session = this.indicators.check(key);
    try {
      await withTimeout(fn(), 3000);
      return session.up();
    } catch (error) {
      return session.down(error instanceof Error ? error.message : 'error');
    }
  }
}
