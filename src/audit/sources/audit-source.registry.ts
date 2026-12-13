import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config.js';
import type { AuditSourceInfo, SourceCapability } from '../audit.model.js';
import { AuditRepository } from '../audit.repository.js';
import { DataChangeRepository } from '../data-change.repository.js';
import { GuardianAdapter } from './guardian.adapter.js';
import { AUDIT_FETCH, type FetchFn, TtlValue } from './http.js';
import { RelaySourceClient } from './relay-source.js';
import { UnknownAuditSourceException } from './source-errors.js';
import type { ExternalAuditSource } from './source.types.js';

export const OWN_SOURCE = 'konnectere';
/** Id con el que `audit_event` guarda los eventos propios de admin-bff (filas anteriores al ecosistema). */
export const OWN_EVENTS_KEY = 'admin-bff';
const DISCOVERY_TTL_MS = 30_000;
const PROBE_TTL_MS = 15_000;

export interface ResolvedSource {
  info: AuditSourceInfo;
  /** Valor de `audit_event.source`. */
  eventsKey: string;
  /** Valor de `data_change.source`. */
  dataKey: string;
  external?: ExternalAuditSource;
  relay?: RelaySourceClient;
}

interface Discovery {
  events: Map<string, Date>;
  data: Map<string, Date>;
}

/**
 * Fuentes de auditoría: konnectere (propia), los BFF que relayan (descubiertos por ingest y/o configurados en
 * `AUDIT_DATA_SOURCES`) y guardian (opcional). Una fuente se declara solo con lo que realmente tiene.
 */
@Injectable()
export class AuditSourceRegistry {
  private readonly logger = new Logger(AuditSourceRegistry.name);
  private discoveryCache = new TtlValue<Discovery>(DISCOVERY_TTL_MS);
  private readonly relays = new Map<string, RelaySourceClient>();
  private readonly probes = new Map<string, TtlValue<boolean>>();
  readonly guardian: GuardianAdapter | undefined;

  constructor(
    private readonly events: AuditRepository,
    private readonly data: DataChangeRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(AUDIT_FETCH) fetchFn: FetchFn,
  ) {
    for (const warning of config.auditWarnings) this.logger.warn(warning);
    for (const source of config.auditDataSources) {
      this.relays.set(
        source.id,
        new RelaySourceClient(source, fetchFn, config.auditDataSourceTimeoutMs),
      );
      this.probes.set(source.id, new TtlValue<boolean>(PROBE_TTL_MS));
    }
    this.guardian = config.guardian ? new GuardianAdapter(config.guardian, fetchFn) : undefined;
  }

  /** Descarta lo descubierto (se llama tras un ingest para que una fuente nueva aparezca enseguida). */
  invalidate(): void {
    this.discoveryCache = new TtlValue<Discovery>(DISCOVERY_TTL_MS);
  }

  private async discover(): Promise<Discovery> {
    return this.discoveryCache.get(async () => {
      const [events, data] = await Promise.all([this.events.sources(), this.data.sources()]);
      return {
        events: new Map(events.map((e) => [e.source, e.lastReceivedAt])),
        data: new Map(data.map((d) => [d.source, d.lastReceivedAt])),
      };
    });
  }

  private async probe(id: string): Promise<boolean> {
    const relay = this.relays.get(id);
    const cache = this.probes.get(id);
    if (!relay || !cache) return true;
    return cache.get(() => relay.ping());
  }

  async list(): Promise<AuditSourceInfo[]> {
    const found = await this.discover();
    const out: AuditSourceInfo[] = [];

    const ownData = found.data.get(OWN_SOURCE);
    const ownEvents = found.events.get(OWN_EVENTS_KEY);
    const ownSeen = [ownEvents, ownData].filter((d): d is Date => d !== undefined);
    out.push({
      id: OWN_SOURCE,
      kind: 'internal',
      status: 'up',
      ...(ownSeen.length > 0
        ? { lastSeenAt: new Date(Math.max(...ownSeen.map((d) => d.getTime()))).toISOString() }
        : {}),
      capabilities: ['events', ...(ownData ? ['data' as const] : []), 'verify'],
    });

    const ids = new Set<string>([
      ...found.events.keys(),
      ...found.data.keys(),
      ...this.relays.keys(),
    ]);
    ids.delete(OWN_EVENTS_KEY);
    ids.delete(OWN_SOURCE);
    ids.delete('guardian');
    const relayInfos = await Promise.all(
      [...ids].sort().map(async (id): Promise<AuditSourceInfo> => {
        const configured = this.relays.has(id);
        const capabilities: SourceCapability[] = [];
        if (found.events.has(id)) capabilities.push('events');
        if (found.data.has(id) || configured) capabilities.push('data');
        if (configured) capabilities.push('verify');
        const seen = [found.events.get(id), found.data.get(id)].filter(
          (d): d is Date => d !== undefined,
        );
        return {
          id,
          kind: 'internal',
          status: (await this.probe(id)) ? 'up' : 'down',
          ...(seen.length > 0
            ? { lastSeenAt: new Date(Math.max(...seen.map((d) => d.getTime()))).toISOString() }
            : {}),
          capabilities,
        };
      }),
    );
    out.push(...relayInfos);

    if (this.guardian) {
      const health = await this.guardian.health();
      out.push({
        id: 'guardian',
        kind: 'external',
        status: health.up ? 'up' : 'down',
        ...(health.lastSeenAt ? { lastSeenAt: health.lastSeenAt.toISOString() } : {}),
        capabilities: [...this.guardian.capabilities],
      });
    } else {
      out.push({ id: 'guardian', kind: 'external', status: 'disabled', capabilities: [] });
    }
    return out;
  }

  /** Resuelve una fuente activa. Desconocida o `disabled` → 404. */
  async resolve(id: string): Promise<ResolvedSource> {
    if (id === 'guardian') {
      if (!this.guardian) throw new UnknownAuditSourceException(id);
      const health = await this.guardian.health();
      return {
        info: {
          id,
          kind: 'external',
          status: health.up ? 'up' : 'down',
          capabilities: [...this.guardian.capabilities],
        },
        eventsKey: id,
        dataKey: id,
        external: this.guardian,
      };
    }
    const info = (await this.list()).find((s) => s.id === id);
    if (!info || info.status === 'disabled') throw new UnknownAuditSourceException(id);
    const relay = this.relays.get(id);
    return {
      info,
      eventsKey: id === OWN_SOURCE ? OWN_EVENTS_KEY : id,
      dataKey: id,
      ...(relay ? { relay } : {}),
    };
  }

  /** Id público de una fila de `audit_event`. */
  static publicEventSource(stored: string): string {
    return stored === OWN_EVENTS_KEY ? OWN_SOURCE : stored;
  }
}
