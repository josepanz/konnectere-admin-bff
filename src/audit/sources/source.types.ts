import type {
  AuditEventItem,
  DataChangeItem,
  DataChangeRecord,
  SourceCapability,
  VerifyItem,
} from '../audit.model.js';
import type { AuditLocale } from '../audit-codes.js';

export interface ExternalEventsQuery {
  code?: string | undefined;
  module?: string | undefined;
  actor?: string | undefined;
  outcome?: 'success' | 'failure' | 'denied' | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  traceId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  q?: string | undefined;
  cursor?: string | undefined;
  limit: number;
  lang: AuditLocale;
}

export interface ExternalDataQuery {
  table?: string | undefined;
  recordId?: string | undefined;
  actor?: string | undefined;
  operation?: 'insert' | 'update' | 'delete' | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  cursor?: string | undefined;
  limit: number;
}

/** Fuente externa (guardian): lee su API y la mapea al modelo común. Un fallo lanza `AuditSourceUnavailableException`. */
export interface ExternalAuditSource {
  readonly id: string;
  readonly capabilities: readonly SourceCapability[];
  /** Último estado conocido (con caché corta); nunca lanza. */
  health(): Promise<{ up: boolean; lastSeenAt?: Date }>;
  listEvents(
    query: ExternalEventsQuery,
  ): Promise<{ items: AuditEventItem[]; nextCursor: string | null }>;
  getEvent(
    id: string,
    lang: AuditLocale,
  ): Promise<{ event: AuditEventItem; dataChanges: DataChangeItem[] } | null>;
  listData(
    query: ExternalDataQuery,
  ): Promise<{ items: DataChangeItem[]; nextCursor: string | null }>;
  /** Cambios de un registro, ascendente por versión, hasta `cap`. */
  recordChanges(table: string, recordId: string, cap: number): Promise<DataChangeRecord[]>;
  verify(scope: 'events' | 'data'): Promise<VerifyItem>;
}
