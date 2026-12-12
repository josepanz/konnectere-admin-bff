import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

export interface ModuleStatus {
  id: string;
  url: string;
  status: 'up' | 'down';
  /** Motivo cuando está `down` (checks fallidos, HTTP, timeout). */
  detail: string | null;
  version: string | null;
  latencyMs: number | null;
  checkedAt: string;
}

export const SYSTEM_FETCH = Symbol('SYSTEM_FETCH');

@Injectable()
export class SystemService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SYSTEM_FETCH) private readonly fetchFn: typeof fetch,
  ) {}

  async modules(): Promise<ModuleStatus[]> {
    return Promise.all(this.config.systemModules.map((m) => this.probe(m.id, m.url)));
  }

  private async probe(id: string, url: string): Promise<ModuleStatus> {
    const started = Date.now();
    const checkedAt = new Date().toISOString();
    try {
      const response = await this.fetchFn(`${url}/health/ready`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.config.systemHealthTimeoutMs),
      });
      const latencyMs = Date.now() - started;
      const version = response.headers.get('x-service-version');
      if (response.ok)
        return { id, url, status: 'up', detail: null, version, latencyMs, checkedAt };
      let detail = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: Record<string, { message?: string }> };
        const failed = Object.entries(body.error ?? {}).map(
          ([name, info]) => `${name}${info.message ? `: ${info.message}` : ''}`,
        );
        if (failed.length > 0) detail = failed.join('; ');
      } catch {
        // cuerpo no JSON: se deja el código HTTP
      }
      return { id, url, status: 'down', detail, version, latencyMs, checkedAt };
    } catch (error) {
      const timeout = error instanceof Error && error.name === 'TimeoutError';
      return {
        id,
        url,
        status: 'down',
        detail: timeout ? 'timeout' : 'sin conexión',
        version: null,
        latencyMs: null,
        checkedAt,
      };
    }
  }
}
