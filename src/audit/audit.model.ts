// Modelo público de la auditoría (contrato `/api/admin/v1/audit/*`) y modelo interno de los datos.

import type { AuditOutcome, AuditSourceStatus } from '@konnectere/contracts';

export type AuditResult = AuditOutcome;
export type SourceStatus = AuditSourceStatus;
export type SourceCapability = 'events' | 'data' | 'verify';

export interface AuditSourceInfo {
  id: string;
  kind: 'internal' | 'external';
  status: SourceStatus;
  lastSeenAt?: string;
  capabilities: SourceCapability[];
}

export interface AuditEventItem {
  id: string;
  source: string;
  seq: number;
  at: string;
  code: string;
  name: string;
  description: string;
  outcome: AuditResult;
  actor: { id: string; provider?: string; display?: string };
  module: string;
  resource: { type: string; id?: string };
  traceId?: string;
  ip?: string;
  userAgent?: string;
  detail?: Record<string, unknown>;
  hash?: string;
  dataChangesCount: number;
}

export type FieldKind = 'added' | 'removed' | 'changed' | 'redacted';

/** `redacted` nunca lleva `before`/`after`; `added` no lleva `before`; `removed` no lleva `after`. */
export interface FieldDiff {
  field: string;
  before?: unknown;
  after?: unknown;
  kind: FieldKind;
}

export type DataOperation = 'insert' | 'update' | 'delete';

export interface DataChangeItem {
  id: string;
  source: string;
  module: string;
  table: string;
  recordId: string;
  operation: DataOperation;
  version: number;
  at: string;
  actor: string;
  reason?: string;
  traceId?: string;
  changedColumns: string[];
  fields: FieldDiff[];
  checksum?: string;
}

export interface VerifyItem {
  source: string;
  scope: 'events' | 'data';
  ok: boolean;
  checked: number;
  brokenAt?: { seq: number; code: string };
  verifiedAt: string;
  error?: 'unavailable';
}

/** Cambio de datos tal como se guarda (modelo interno, con los datos crudos para reconstruir estados). */
export interface DataChangeRecord {
  id: string;
  source: string;
  seq: number;
  module: string;
  table: string;
  recordId: string;
  operation: 'I' | 'U' | 'D';
  version: number;
  changedColumns: string[];
  fields: FieldDiff[];
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  checksum: string | null;
  actor: string;
  reason: string | null;
  traceId: string | null;
  at: Date;
}

export interface DataChangeFilter {
  /** Id de origen tal como está guardado. */
  source?: string | undefined;
  module?: string | undefined;
  table?: string | undefined;
  recordId?: string | undefined;
  actor?: string | undefined;
  operation?: 'I' | 'U' | 'D' | undefined;
  traceId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  /** Id (uuidv7) del último elemento de la página anterior. */
  cursor?: string | undefined;
  limit: number;
}
