import type { VerifyResult } from '@konnectere/contracts';
import type { AuditDataSourceConfig } from '../../config/app-config.js';
import type { VerifyItem } from '../audit.model.js';
import { type FetchFn, UpstreamError, requestJson } from './http.js';

/** Respuesta de `POST /internal/data-audit/verify` de bff-kit. */
type BffVerifyResult = Pick<VerifyResult, 'ok'> &
  Partial<Pick<VerifyResult, 'checked' | 'brokenAtSeq' | 'failure' | 'unavailable' | 'verifiedAt'>>;

/**
 * Cliente de un BFF que relaya cambios de datos: su `/internal/data-audit` (`bff-kit`). Sirve para verificar
 * la cadena en el origen y para sondear si está vivo; los datos ya están copiados en admin-bff.
 */
export class RelaySourceClient {
  constructor(
    readonly config: AuditDataSourceConfig,
    private readonly fetchFn: FetchFn,
    private readonly timeoutMs: number,
  ) {}

  private headers(): Record<string, string> {
    return {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(this.config.apiKey ? { 'x-api-key': this.config.apiKey } : {}),
    };
  }

  async ping(): Promise<boolean> {
    try {
      await requestJson(
        this.fetchFn,
        `${this.config.url}?limit=1`,
        { headers: this.headers() },
        this.timeoutMs,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Delega la verificación al BFF de origen. Si no responde: `ok:false, error:'unavailable'`. */
  async verify(): Promise<VerifyItem> {
    try {
      const r = await requestJson<BffVerifyResult>(
        this.fetchFn,
        `${this.config.url}/verify`,
        { method: 'POST', headers: this.headers(), body: '{}' },
        this.timeoutMs,
      );
      if (r.unavailable) return this.unavailable();
      return {
        source: this.config.id,
        scope: 'data',
        ok: r.ok,
        checked: r.checked ?? 0,
        ...(r.ok ? {} : { brokenAt: { seq: r.brokenAtSeq ?? 0, code: r.failure ?? 'BROKEN' } }),
        verifiedAt: r.verifiedAt ?? new Date().toISOString(),
      };
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      return this.unavailable();
    }
  }

  private unavailable(): VerifyItem {
    return {
      source: this.config.id,
      scope: 'data',
      ok: false,
      checked: 0,
      verifiedAt: new Date().toISOString(),
      error: 'unavailable',
    };
  }
}
