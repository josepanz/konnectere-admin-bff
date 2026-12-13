import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { opt } from '../common/optional.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import type { Page } from '../common/pagination.js';
import { type AuditLocale, deriveCode, resolveCode } from './audit-codes.js';
import { verifyChain } from './audit-chain.js';
import type { DataChangesQuery, EventsQuery, VerifyBody } from './audit.dto.js';
import type {
  AuditEventItem,
  AuditResult,
  AuditSourceInfo,
  DataChangeFilter,
  DataChangeItem,
  DataChangeRecord,
  FieldDiff,
  VerifyItem,
} from './audit.model.js';
import { AuditRepository, type AuditEventRecord, type AuditFilter } from './audit.repository.js';
import { DataChangeRepository } from './data-change.repository.js';
import {
  compareVersions,
  summarize,
  toDataChangeItem,
  type HistorySummary,
} from './data-changes.js';
import {
  AuditSourceRegistry,
  OWN_SOURCE,
  type ResolvedSource,
} from './sources/audit-source.registry.js';
import { AuditSourceUnavailableException } from './sources/source-errors.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tope de cambios de datos de un evento / una traza (§9.1.2). */
export const TRACE_DATA_CAP = 200;
const TRACE_EVENTS_CAP = 200;

/** Registro (de una fuente) cuyo historial se consulta. */
export interface RecordRef {
  source: string;
  table: string;
  recordId: string;
}

export const OUTCOME_OF = (r: AuditEventRecord): AuditResult => r.result ?? r.outcome;

export interface HistoryPage {
  record: {
    source: string;
    module: string;
    table: string;
    recordId: string;
    currentVersion: number;
    createdAt: string;
    createdBy: string;
    lastChangedAt: string;
    lastChangedBy: string;
    deleted: boolean;
  };
  summary: HistorySummary;
  items: DataChangeItem[];
  nextCursor: string | null;
}

@Injectable()
export class AuditCenterService {
  constructor(
    private readonly events: AuditRepository,
    private readonly data: DataChangeRepository,
    private readonly registry: AuditSourceRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // -- Eventos ------------------------------------------------------------------------------

  toItem(r: AuditEventRecord, lang: AuditLocale, dataChangesCount = 0): AuditEventItem {
    const code = r.code ?? deriveCode(r.action);
    const detail = r.detail ?? r.metadata ?? undefined;
    const text = resolveCode(code, lang, detail ?? null, r.code ? undefined : r.action);
    const traceId = r.traceId ?? r.requestId ?? undefined;
    return {
      id: r.id,
      source: AuditSourceRegistry.publicEventSource(r.source),
      seq: r.seq ?? 0,
      at: r.occurredAt.toISOString(),
      code,
      name: text.name,
      description: text.description,
      outcome: OUTCOME_OF(r),
      actor: { id: r.actor.userId, provider: r.actor.provider },
      module: r.module,
      resource: { type: r.resource.type, ...opt('id', r.resource.id) },
      ...opt('traceId', traceId),
      ...opt('ip', r.ip),
      ...opt('userAgent', r.userAgent),
      ...opt('detail', detail),
      ...opt('hash', r.hash),
      dataChangesCount,
    };
  }

  private filterOf(q: EventsQuery, eventsSource?: string): Omit<AuditFilter, 'limit'> {
    return {
      source: eventsSource,
      code: q.code,
      module: q.module,
      actor: q.actor,
      outcome: q.outcome,
      resourceType: q.resourceType,
      resourceId: q.resourceId,
      traceId: q.traceId,
      q: q.q,
      from: q.from,
      to: q.to,
    };
  }

  private async withCounts(rows: AuditEventRecord[], lang: AuditLocale, canData: boolean) {
    const traceIds = canData
      ? [...new Set(rows.map((r) => r.traceId ?? r.requestId).filter((t): t is string => !!t))]
      : [];
    const counts = await this.data.countByTrace(traceIds);
    return rows.map((r) => this.toItem(r, lang, counts.get(r.traceId ?? r.requestId ?? '') ?? 0));
  }

  /** Sin `source`: todas las fuentes internas (guardian se consulta con `source=guardian`). */
  async listEvents(
    q: EventsQuery,
    lang: AuditLocale,
    canData: boolean,
  ): Promise<Page<AuditEventItem>> {
    const source = q.source ? await this.registry.resolve(q.source) : undefined;
    if (source?.external) return source.external.listEvents({ ...q, lang });
    return this.listDb(q, lang, canData, source?.eventsKey);
  }

  private async listDb(
    q: EventsQuery,
    lang: AuditLocale,
    canData: boolean,
    eventsSource: string | undefined,
  ): Promise<Page<AuditEventItem>> {
    if (q.cursor && !UUID.test(q.cursor)) throw new BadRequestException('cursor inválido');
    const rows = await this.events.list({
      ...this.filterOf(q, eventsSource),
      limit: q.limit + 1,
      ...(q.cursor ? { cursor: q.cursor } : {}),
    });
    const page = rows.slice(0, q.limit);
    return {
      items: await this.withCounts(page, lang, canData),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** Recorre el filtro completo para el CSV: hasta `maxRows` filas y si había más (`truncated`). */
  async collectEvents(
    q: Omit<EventsQuery, 'cursor' | 'limit'>,
    lang: AuditLocale,
    maxRows: number,
  ) {
    const items: AuditEventItem[] = [];
    let cursor: string | undefined;
    while (items.length <= maxRows) {
      const page = await this.listEvents(
        { ...q, limit: 100, ...(cursor ? { cursor } : {}) },
        lang,
        false,
      );
      items.push(...page.items);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return { items: items.slice(0, maxRows), truncated: items.length > maxRows };
  }

  async getEvent(sourceId: string, id: string, lang: AuditLocale, canData: boolean) {
    const source = await this.registry.resolve(sourceId);
    if (source.external) {
      const found = await source.external.getEvent(id, lang);
      if (!found) throw new NotFoundException('Evento no encontrado');
      return {
        ...found.event,
        dataChanges: canData ? found.dataChanges.slice(0, TRACE_DATA_CAP) : [],
        dataChangesTruncated: canData && found.dataChanges.length > TRACE_DATA_CAP,
      };
    }
    const row = UUID.test(id) ? await this.events.findById(id) : null;
    if (!row || row.source !== source.eventsKey)
      throw new NotFoundException('Evento no encontrado');
    const traceId = row.traceId ?? row.requestId;
    const changes = canData && traceId ? await this.data.byTrace(traceId, TRACE_DATA_CAP + 1) : [];
    const shown = changes.slice(0, TRACE_DATA_CAP);
    return {
      ...this.toItem(row, lang, changes.length),
      dataChanges: shown.map((c) => toDataChangeItem(c, c.source)),
      dataChangesTruncated: changes.length > TRACE_DATA_CAP,
    };
  }

  async trace(traceId: string, lang: AuditLocale, canData: boolean) {
    const rows = await this.events.list({ traceId, limit: TRACE_EVENTS_CAP });
    const items: AuditEventItem[] = rows.map((r) => this.toItem(r, lang));
    if (this.registry.guardian) {
      try {
        const g = await this.registry.guardian.listEvents({ traceId, limit: 100, lang });
        items.push(...g.items);
      } catch (error) {
        // guardian caído no bloquea la traza propia.
        if (!(error instanceof AuditSourceUnavailableException)) throw error;
      }
    }
    items.sort((a, b) => a.at.localeCompare(b.at));
    const changes = canData ? await this.data.byTrace(traceId, TRACE_DATA_CAP) : [];
    const template = this.config.logsUrlTemplate;
    return {
      traceId,
      events: items,
      dataChanges: changes.reverse().map((c) => toDataChangeItem(c, c.source)),
      ...(template
        ? { logsUrl: template.replaceAll('{traceId}', encodeURIComponent(traceId)) }
        : {}),
    };
  }

  // -- Datos ---------------------------------------------------------------------------------

  async listDataChanges(q: DataChangesQuery): Promise<Page<DataChangeItem>> {
    const resolved = q.source ? await this.registry.resolve(q.source) : undefined;
    if (resolved?.external) {
      return resolved.external.listData({
        table: q.table,
        recordId: q.recordId,
        actor: q.actor,
        operation: q.operation,
        from: q.from,
        to: q.to,
        cursor: q.cursor,
        limit: q.limit,
      });
    }
    if (q.cursor && !UUID.test(q.cursor)) throw new BadRequestException('cursor inválido');
    const filter: DataChangeFilter = {
      source: resolved?.dataKey,
      module: q.module,
      table: q.table,
      recordId: q.recordId,
      actor: q.actor,
      operation: q.operation
        ? ({ insert: 'I', update: 'U', delete: 'D' } as const)[q.operation]
        : undefined,
      traceId: q.traceId,
      from: q.from,
      to: q.to,
      cursor: q.cursor,
      limit: q.limit + 1,
    };
    const rows = await this.data.list(filter);
    const page = rows.slice(0, q.limit);
    return {
      items: page.map((c) => toDataChangeItem(c, c.source)),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async recordChanges(source: ResolvedSource, table: string, recordId: string) {
    const cap = this.config.auditRecordHistoryMax;
    const changes = source.external
      ? await source.external.recordChanges(table, recordId, cap)
      : await this.data.recordChanges(source.dataKey, table, recordId, cap);
    if (changes.length === 0) throw new NotFoundException('El registro no tiene historial');
    return changes;
  }

  async history(
    ref: RecordRef,
    page: { cursor?: string | undefined; limit: number },
  ): Promise<HistoryPage> {
    const { source: sourceId, table, recordId } = ref;
    const source = await this.registry.resolve(sourceId);
    const changes = await this.recordChanges(source, table, recordId);
    const first = changes[0] as DataChangeRecord;
    const last = changes.at(-1) as DataChangeRecord;
    const newestFirst = [...changes].reverse();
    let cursor: number | undefined;
    if (page.cursor !== undefined) {
      if (!/^\d+$/.test(page.cursor)) throw new BadRequestException('cursor inválido');
      cursor = Number(page.cursor);
    }
    const remaining =
      cursor === undefined ? newestFirst : newestFirst.filter((c) => c.seq < cursor);
    const items = remaining.slice(0, page.limit);
    return {
      record: {
        source: sourceId,
        module: last.module,
        table,
        recordId,
        currentVersion: last.version,
        createdAt: first.at.toISOString(),
        createdBy: first.actor,
        lastChangedAt: last.at.toISOString(),
        lastChangedBy: last.actor,
        deleted: last.operation === 'D',
      },
      summary: summarize(changes),
      items: items.map((c) => toDataChangeItem(c, sourceId)),
      nextCursor: remaining.length > page.limit ? String(items.at(-1)?.seq) : null,
    };
  }

  async compare(
    ref: RecordRef,
    range: { from: number; to: number },
  ): Promise<{ from: number; to: number; fields: FieldDiff[] }> {
    const { source: sourceId, table, recordId } = ref;
    const { from, to } = range;
    if (from > to) throw new BadRequestException('from debe ser menor o igual que to');
    const source = await this.registry.resolve(sourceId);
    const changes = await this.recordChanges(source, table, recordId);
    const versions = new Set(changes.map((c) => c.version));
    for (const v of [from, to]) {
      if (!versions.has(v)) throw new NotFoundException(`El registro no tiene la versión ${v}`);
    }
    return { from, to, fields: compareVersions(changes, from, to) };
  }

  // -- Fuentes, verificación, configuración ---------------------------------------------------

  sources(): Promise<AuditSourceInfo[]> {
    return this.registry.list();
  }

  configView() {
    const g = this.config.guardian;
    return {
      ...(this.config.logsUrlTemplate ? { logsUrlTemplate: this.config.logsUrlTemplate } : {}),
      guardian: { enabled: g !== undefined, ...(g ? { url: g.issuer } : {}) },
    };
  }

  private async verifyOwnEvents(): Promise<VerifyItem> {
    const result = await verifyChain((after, limit) => this.events.chainBatch(after, limit));
    return {
      source: OWN_SOURCE,
      scope: 'events',
      ok: result.ok,
      checked: result.checked,
      ...(result.brokenAt ? { brokenAt: result.brokenAt } : {}),
      verifiedAt: new Date().toISOString(),
    };
  }

  /**
   * §9.1.10: sin `source`, una entrada por fuente activa con capacidad `verify` (las caídas salen con
   * `ok:false, error:'unavailable'`); las fuentes sin esa capacidad se omiten.
   */
  async verify(body: VerifyBody): Promise<VerifyItem[]> {
    const all = await this.registry.list();
    let targets = all.filter((s) => s.capabilities.includes('verify') && s.status !== 'disabled');
    if (body.source) {
      if (!all.some((s) => s.id === body.source && s.status !== 'disabled')) {
        await this.registry.resolve(body.source); // lanza 404
      }
      targets = targets.filter((s) => s.id === body.source);
    }
    const scopes = body.scope === 'all' ? (['events', 'data'] as const) : ([body.scope] as const);
    const jobs: Promise<VerifyItem>[] = [];
    for (const target of targets) {
      for (const scope of scopes) {
        if (!supports(target, scope)) continue;
        jobs.push(this.verifyOne(target, scope));
      }
    }
    return Promise.all(jobs);
  }

  private async verifyOne(target: AuditSourceInfo, scope: 'events' | 'data'): Promise<VerifyItem> {
    const unavailable: VerifyItem = {
      source: target.id,
      scope,
      ok: false,
      checked: 0,
      verifiedAt: new Date().toISOString(),
      error: 'unavailable',
    };
    if (target.status === 'down') return unavailable;
    if (target.id === OWN_SOURCE) return this.verifyOwnEvents();
    const resolved = await this.registry.resolve(target.id);
    try {
      if (resolved.external) return await resolved.external.verify(scope);
      if (resolved.relay) return await resolved.relay.verify();
    } catch (error) {
      if (error instanceof AuditSourceUnavailableException) return unavailable;
      throw error;
    }
    return unavailable;
  }
}

/** Qué ámbitos verifica cada tipo de fuente: konnectere sus eventos, los BFF sus datos, guardian ambos. */
function supports(target: AuditSourceInfo, scope: 'events' | 'data'): boolean {
  if (target.id === OWN_SOURCE) return scope === 'events';
  if (target.kind === 'external') return target.capabilities.includes(scope);
  return scope === 'data' && target.capabilities.includes('data');
}
