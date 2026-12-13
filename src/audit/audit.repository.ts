import type { ChainRow } from './audit-chain.js';
import type { AuditResult } from './audit.model.js';

export type AuditOutcome = 'success' | 'failure';

export interface AuditEventInput {
  actor: { userId: string; provider: string };
  action: string;
  resource: { type: string; id?: string | undefined };
  module: string;
  outcome: AuditOutcome;
  metadata?: Record<string, unknown> | undefined;
  requestId?: string | undefined;
  occurredAt: Date;
  /** `admin-bff` o el id del servicio M2M que lo reportó. */
  source: string;
  idempotencyKey?: string | undefined;
  bodyHash?: string | undefined;
  // Ecosistema de auditoría (todo opcional: el formato anterior sigue valiendo).
  /** Id del evento en su origen; `source + eventId` deduplica. */
  eventId?: string | undefined;
  /** Código del catálogo; si falta se deriva de `action`. */
  code?: string | undefined;
  /** `denied` se guarda como `failure` en `outcome` y tal cual en `result`. */
  result?: AuditResult | undefined;
  traceId?: string | undefined;
  ip?: string | undefined;
  userAgent?: string | undefined;
  detail?: Record<string, unknown> | undefined;
}

export interface AuditEventRecord {
  id: string;
  occurredAt: Date;
  receivedAt: Date;
  actor: { userId: string; provider: string };
  action: string;
  resource: { type: string; id: string | null };
  module: string;
  outcome: AuditOutcome;
  metadata: Record<string, unknown> | null;
  requestId: string | null;
  source: string;
  eventId: string | null;
  code: string | null;
  result: AuditResult | null;
  traceId: string | null;
  ip: string | null;
  userAgent: string | null;
  detail: Record<string, unknown> | null;
  seq: number | null;
  hash: string | null;
  canonVersion: number | null;
}

export interface AuditFilter {
  actor?: string | undefined;
  module?: string | undefined;
  action?: string | undefined;
  outcome?: AuditResult | undefined;
  /** Id de origen tal como está guardado (`admin-bff` para los eventos propios). */
  source?: string | undefined;
  code?: string | undefined;
  traceId?: string | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  /** Texto libre sobre código, acción, recurso y actor. */
  q?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  limit: number;
  cursor?: string | undefined;
}

/**
 * Persistencia de auditoría. Sólo hay inserción y lectura (la tabla es append-only también en Postgres).
 */
export abstract class AuditRepository {
  abstract ping(): Promise<void>;
  /**
   * Inserta el evento. Si `idempotencyKey` ya existe con el mismo `bodyHash` devuelve el original
   * (`created: false`); con distinto `bodyHash` lanza 409.
   */
  abstract insert(input: AuditEventInput): Promise<{ record: AuditEventRecord; created: boolean }>;
  /** Más recientes primero; `cursor` = id del último elemento de la página anterior. */
  abstract list(filter: AuditFilter): Promise<AuditEventRecord[]>;
  abstract findById(id: string): Promise<AuditEventRecord | null>;
  /** Cuenta de eventos por origen y último recibido (descubrimiento de fuentes). */
  abstract sources(): Promise<{ source: string; lastReceivedAt: Date }[]>;
  /** Filas encadenadas (`seq` no nulo) con `seq > afterSeq`, ascendente, para verificar la cadena. */
  abstract chainBatch(afterSeq: number, limit: number): Promise<ChainRow[]>;
  /** Borra (en lotes) los eventos con `occurredAt` anterior a `cutoff`. Devuelve cuántos eliminó. */
  abstract purgeOlderThan(cutoff: Date, batchSize?: number): Promise<number>;
}
