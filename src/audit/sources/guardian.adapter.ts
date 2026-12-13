import { Logger } from '@nestjs/common';
import type { GuardianConfig } from '../../config/app-config.js';
import type { AuditEventItem, AuditResult, DataChangeRecord, VerifyItem } from '../audit.model.js';
import type { AuditLocale } from '../audit-codes.js';
import { parseActor } from '../audit-map.js';
import { computeFields, toDataChangeItem } from '../data-changes.js';
import { CircuitBreaker, type FetchFn, TtlValue, UpstreamError, requestJson } from './http.js';
import { AuditSourceUnavailableException } from './source-errors.js';
import type {
  ExternalAuditSource,
  ExternalDataQuery,
  ExternalEventsQuery,
} from './source.types.js';

const SOURCE_ID = 'guardian';
const TOKEN_SKEW_MS = 30_000;
const HEALTH_TTL_MS = 15_000;

interface GuardianDataChange {
  seq: number;
  table: string;
  recordId: string | null;
  recordPublicId?: string | null;
  operation: 'insert' | 'update' | 'delete';
  version: number | null;
  changedColumns: string[];
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
  actor: string;
  reason?: string | null;
  traceId?: string | null;
  ip?: string | null;
  at?: string;
}

interface GuardianEvent {
  seq: number;
  at: string;
  actor: string;
  action: string;
  resource: string;
  outcome: string;
  reason?: string;
  traceId: string | null;
  hash: string;
  code: string;
  name: string;
  description: string;
  detail: Record<string, unknown> | null;
  dataChanges?: GuardianDataChange[];
}

const OP = { insert: 'I', update: 'U', delete: 'D' } as const;

function outcomeOf(value: string): AuditResult {
  return value === 'success' || value === 'denied' ? value : 'failure';
}

function toDataRecord(c: GuardianDataChange, fallbackVersion: number): DataChangeRecord {
  const op = OP[c.operation];
  const oldData = c.oldData ?? null;
  const newData = c.newData ?? null;
  return {
    id: String(c.seq),
    source: SOURCE_ID,
    seq: c.seq,
    module: SOURCE_ID,
    table: c.table,
    recordId: c.recordPublicId ?? c.recordId ?? '',
    operation: op,
    version: c.version ?? fallbackVersion,
    changedColumns: c.changedColumns,
    fields: computeFields(op, c.changedColumns, oldData, newData),
    oldData,
    newData,
    checksum: null,
    actor: c.actor,
    reason: c.reason ?? null,
    traceId: c.traceId ?? null,
    at: c.at ? new Date(c.at) : new Date(0),
  };
}

/**
 * Adaptador de guardian (`https://github.com/josepanz/guardian`, `docs/guide/04b-api-administracion.md` §13).
 * Autentica con client credentials, aplica timeout y un circuito simple, y mapea al modelo común con
 * `source: 'guardian'`. Si guardian cae, lanza `AuditSourceUnavailableException`: nunca bloquea al resto.
 */
export class GuardianAdapter implements ExternalAuditSource {
  readonly id = SOURCE_ID;
  readonly capabilities = ['events', 'data', 'verify'] as const;
  private readonly logger = new Logger(GuardianAdapter.name);
  private readonly breaker: CircuitBreaker;
  private readonly healthCache = new TtlValue<{ up: boolean }>(HEALTH_TTL_MS);
  private token?: { value: string; expiresAt: number };
  private lastSuccess?: Date;

  constructor(
    private readonly config: GuardianConfig,
    private readonly fetchFn: FetchFn,
    private readonly now: () => number = Date.now,
  ) {
    this.breaker = new CircuitBreaker(config.breakerFailures, config.breakerCooldownMs, now);
  }

  private get base(): string {
    return `${this.config.issuer}/v1/admin/tenants/${encodeURIComponent(this.config.tenantId)}`;
  }

  private async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.expiresAt - TOKEN_SKEW_MS > this.now()) {
      return this.token.value;
    }
    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    if (this.config.scope) body.set('scope', this.config.scope);
    const basic = Buffer.from(
      `${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`,
    ).toString('base64');
    const response = await requestJson<{ access_token?: string; expires_in?: number }>(
      this.fetchFn,
      `${this.config.issuer}/oauth2/token`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${basic}`,
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body,
      },
      this.config.timeoutMs,
    );
    if (!response.access_token) throw new UpstreamError('token sin access_token', 502);
    this.token = {
      value: response.access_token,
      expiresAt: this.now() + (response.expires_in ?? 300) * 1000,
    };
    return this.token.value;
  }

  /** Llamada autenticada con circuito y un reintento si el token fue rechazado (401). */
  private async call<T>(url: string, init: { method?: string; body?: string } = {}): Promise<T> {
    if (this.breaker.isOpen) throw new AuditSourceUnavailableException(SOURCE_ID);
    try {
      const run = async (force: boolean) =>
        requestJson<T>(
          this.fetchFn,
          url,
          {
            method: init.method ?? 'GET',
            headers: {
              authorization: `Bearer ${await this.accessToken(force)}`,
              accept: 'application/json',
              ...(init.body ? { 'content-type': 'application/json' } : {}),
            },
            ...(init.body ? { body: init.body } : {}),
          },
          this.config.timeoutMs,
        );
      let result: T;
      try {
        result = await run(false);
      } catch (error) {
        if (!(error instanceof UpstreamError && error.status === 401)) throw error;
        result = await run(true);
      }
      this.breaker.success();
      this.lastSuccess = new Date(this.now());
      return result;
    } catch (error) {
      const upstream = error instanceof UpstreamError ? error : undefined;
      if (!upstream || upstream.transient || upstream.status === 401) this.breaker.failure();
      this.logger.warn(`guardian: ${error instanceof Error ? error.message : 'error'}`);
      throw new AuditSourceUnavailableException(SOURCE_ID);
    }
  }

  async health(): Promise<{ up: boolean; lastSeenAt?: Date }> {
    if (this.breaker.isOpen) {
      return { up: false, ...(this.lastSuccess ? { lastSeenAt: this.lastSuccess } : {}) };
    }
    const state = await this.healthCache.get(async () => {
      try {
        await this.call(`${this.base}/audit?limit=1`);
        return { up: true };
      } catch {
        return { up: false };
      }
    });
    return { up: state.up, ...(this.lastSuccess ? { lastSeenAt: this.lastSuccess } : {}) };
  }

  private mapEvent(e: GuardianEvent): AuditEventItem {
    const detail = { ...(e.detail ?? {}), ...(e.reason ? { reason: e.reason } : {}) };
    return {
      id: String(e.seq),
      source: SOURCE_ID,
      seq: e.seq,
      at: e.at,
      code: e.code,
      name: e.name,
      description: e.description,
      outcome: outcomeOf(e.outcome),
      actor: parseActor(e.actor),
      module: SOURCE_ID,
      resource: { type: e.resource },
      ...(e.traceId ? { traceId: e.traceId } : {}),
      ...(Object.keys(detail).length > 0 ? { detail } : {}),
      hash: e.hash,
      dataChangesCount: e.dataChanges?.length ?? 0,
    };
  }

  async listEvents(q: ExternalEventsQuery) {
    // Guardian sólo emite su propio módulo: otro filtro de módulo no puede coincidir.
    if (q.module && q.module !== SOURCE_ID) return { items: [], nextCursor: null };
    const params = new URLSearchParams({ limit: String(q.limit), lang: q.lang });
    if (q.cursor && /^\d+$/.test(q.cursor)) params.set('before', q.cursor);
    if (q.code) params.set('code', q.code);
    if (q.actor) params.set('actor', q.actor);
    if (q.outcome) params.set('outcome', q.outcome);
    if (q.traceId) params.set('traceId', q.traceId);
    if (q.from) params.set('from', q.from.toISOString());
    if (q.to) params.set('to', q.to.toISOString());
    const page = await this.call<{ items: GuardianEvent[]; nextBefore: number | null }>(
      `${this.base}/audit?${params}`,
    );
    // Guardian no filtra por recurso ni texto libre: se aplican sobre la página recibida (mejor esfuerzo).
    const items = page.items
      .map((e) => this.mapEvent(e))
      .filter(
        (e) =>
          !q.resourceType || e.resource.type.toLowerCase().includes(q.resourceType.toLowerCase()),
      )
      .filter(
        (e) =>
          !q.q ||
          `${e.code} ${e.name} ${e.resource.type} ${e.actor.id}`
            .toLowerCase()
            .includes(q.q.toLowerCase()),
      );
    return { items, nextCursor: page.nextBefore === null ? null : String(page.nextBefore) };
  }

  async getEvent(id: string, lang: AuditLocale) {
    if (!/^\d+$/.test(id)) return null;
    const seq = Number(id);
    const url = (includeData: boolean) =>
      `${this.base}/audit?limit=1&before=${seq + 1}&lang=${lang}${includeData ? '&includeData=true' : ''}`;
    let page: { items: GuardianEvent[] };
    try {
      page = await this.call(url(true));
    } catch {
      // Sin `data-audit:read` guardian responde 403: se reintenta sin datos antes de darla por caída.
      page = await this.call(url(false));
    }
    const found = page.items[0];
    if (found?.seq !== seq) return null;
    const dataChanges = (found.dataChanges ?? []).map((c) =>
      toDataChangeItem(
        {
          ...toDataRecord({ ...c, traceId: found.traceId, at: found.at }, c.version ?? 1),
          // La vista unificada de guardian no trae valores: los campos se informan como no disponibles.
          fields: c.changedColumns.map((field) => ({ field, kind: 'redacted' as const })),
        },
        SOURCE_ID,
      ),
    );
    return { event: this.mapEvent(found), dataChanges };
  }

  private async fetchData(params: URLSearchParams) {
    return this.call<{ items: GuardianDataChange[]; nextBefore: number | null }>(
      `${this.base}/data-audit?${params}`,
    );
  }

  async listData(q: ExternalDataQuery) {
    const params = new URLSearchParams({ limit: String(q.limit) });
    if (q.cursor && /^\d+$/.test(q.cursor)) params.set('before', q.cursor);
    if (q.table) params.set('table', q.table);
    if (q.recordId) params.set('recordId', q.recordId);
    if (q.actor) params.set('actor', q.actor);
    if (q.from) params.set('from', q.from.toISOString());
    if (q.to) params.set('to', q.to.toISOString());
    const page = await this.fetchData(params);
    const items = page.items
      .filter((c) => !q.operation || c.operation === q.operation)
      .map((c) => toDataChangeItem(toDataRecord(c, c.version ?? 0), SOURCE_ID));
    return { items, nextCursor: page.nextBefore === null ? null : String(page.nextBefore) };
  }

  async recordChanges(table: string, recordId: string, cap: number): Promise<DataChangeRecord[]> {
    const collected: GuardianDataChange[] = [];
    let before: number | null = null;
    while (collected.length < cap) {
      const params = new URLSearchParams({ limit: '100', table, recordId });
      if (before !== null) params.set('before', String(before));
      const page = await this.fetchData(params);
      collected.push(...page.items);
      if (page.nextBefore === null || page.items.length === 0) break;
      before = page.nextBefore;
    }
    const ascending = collected.slice(0, cap).sort((a, b) => a.seq - b.seq);
    return ascending.map((c, i) => toDataRecord(c, i + 1));
  }

  async verify(scope: 'events' | 'data'): Promise<VerifyItem> {
    const verifiedAt = new Date(this.now()).toISOString();
    if (scope === 'events') {
      const r = await this.call<{ ok: boolean; length?: number; code?: string }>(
        `${this.base}/audit/verify`,
        { method: 'POST', body: '{}' },
      );
      return {
        source: SOURCE_ID,
        scope,
        ok: r.ok,
        checked: r.length ?? 0,
        // Guardian no informa el seq roto en la cadena de eventos: 0 significa "no informado".
        ...(r.ok ? {} : { brokenAt: { seq: 0, code: r.code ?? 'AUDIT_CHAIN_BROKEN' } }),
        verifiedAt,
      };
    }
    const r = await this.call<{ ok: boolean; dataRows?: number; code?: string; seq?: number }>(
      `${this.config.issuer}/v1/admin/platform/data-audit/verify`,
      { method: 'POST', body: '{}' },
    );
    return {
      source: SOURCE_ID,
      scope,
      ok: r.ok,
      checked: r.dataRows ?? 0,
      ...(r.ok ? {} : { brokenAt: { seq: r.seq ?? 0, code: r.code ?? 'DATA_CHAIN_BROKEN' } }),
      verifiedAt,
    };
  }
}
