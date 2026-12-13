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
}

export interface AuditFilter {
  actor?: string | undefined;
  module?: string | undefined;
  action?: string | undefined;
  outcome?: AuditOutcome | undefined;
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
  /** Borra (en lotes) los eventos con `occurredAt` anterior a `cutoff`. Devuelve cuántos eliminó. */
  abstract purgeOlderThan(cutoff: Date, batchSize?: number): Promise<number>;
}
