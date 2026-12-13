import { z } from 'zod';
import { AUDIT_CODE_PATTERN } from './audit-codes.js';

const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key/i;
const MAX_METADATA_BYTES = 8192;

/** Reemplaza valores de claves sensibles y acota la profundidad. */
export function redactMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redactMetadata(v, depth + 1));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? '[redacted]' : redactMetadata(v, depth + 1),
      ]),
    );
  }
  return value;
}

const identifier = (max: number) => z.string().trim().min(1).max(max);

export const auditEventBody = z.object({
  actor: z.object({ userId: identifier(128), provider: identifier(64) }),
  action: z
    .string()
    .max(100)
    .regex(
      /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/,
      'formato esperado: recurso.accion (ej. contacts.delete)',
    ),
  resource: z.object({ type: identifier(64), id: identifier(128).optional() }),
  module: z
    .string()
    .max(32)
    .regex(/^[a-z][a-z0-9-]*$/),
  outcome: z.enum(['success', 'failure']),
  metadata: z
    .record(z.string(), z.unknown())
    .refine((m) => JSON.stringify(m).length <= MAX_METADATA_BYTES, 'metadata excede 8 KB')
    .optional(),
  requestId: identifier(128).optional(),
  occurredAt: z.iso.datetime({ offset: true }),
});

export type AuditEventBody = z.infer<typeof auditEventBody>;

export const idempotencyKey = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const auditListQuery = z.object({
  actor: z.string().max(128).optional(),
  module: z.string().max(32).optional(),
  action: z.string().max(100).optional(),
  outcome: z.enum(['success', 'failure']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.uuid().optional(),
});

export type AuditListQuery = z.infer<typeof auditListQuery>;

// ---------------------------------------------------------------------------------------------
// Ecosistema de auditoría: ingest M2M y consultas públicas (contrato §9)
// ---------------------------------------------------------------------------------------------

export const RESERVED_SOURCES = ['konnectere', 'guardian', 'admin-bff'] as const;
const sourceId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/, 'source: minúsculas, dígitos y guiones')
  .refine((v) => !(RESERVED_SOURCES as readonly string[]).includes(v), 'source reservado');

const truncated = (max: number) => z.string().transform((v) => v.slice(0, max));
const detailValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const auditCode = z.string().regex(AUDIT_CODE_PATTERN, 'código: ^[A-Z][A-Z0-9_]{0,63}$');
export const auditResult = z.enum(['success', 'failure', 'denied']);

export const incomingAuditEvent = z.object({
  eventId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/),
  code: auditCode,
  outcome: auditResult,
  /** `user:<id>`, `service:<id>` o `system:<nombre>`. */
  actor: z.string().trim().min(1).max(200),
  resource: truncated(200).optional(),
  module: z
    .string()
    .max(32)
    .regex(/^[a-z][a-z0-9-]*$/)
    .optional(),
  traceId: truncated(128).optional(),
  ip: truncated(64).optional(),
  userAgent: truncated(200).optional(),
  detail: z
    .record(z.string(), detailValue)
    .refine((m) => JSON.stringify(m).length <= MAX_METADATA_BYTES, 'detail excede 8 KB')
    .optional(),
  occurredAt: z.iso.datetime({ offset: true }),
});

export const MAX_INGEST_BATCH = 500;

export const auditEventsBatchBody = z.object({
  source: sourceId,
  events: z.array(incomingAuditEvent).min(1).max(MAX_INGEST_BATCH),
});
export type AuditEventsBatchBody = z.infer<typeof auditEventsBatchBody>;

const dataRecord = z.record(z.string(), z.unknown());

export const incomingDataChange = z.object({
  seq: z.coerce.number().int().min(0),
  table: z.string().min(1).max(128),
  recordId: z.string().min(1).max(256),
  operation: z.enum(['I', 'U', 'D']),
  audVersion: z.number().int().min(1).nullable().optional(),
  changedColumns: z.array(z.string().max(128)).max(500).default([]),
  oldData: dataRecord.nullable().optional(),
  newData: dataRecord.nullable().optional(),
  checksum: z.string().max(128).nullable().optional(),
  prevSignature: z.string().max(128).nullable().optional(),
  changeSignature: z.string().max(128).nullable().optional(),
  actor: z.string().trim().min(1).max(200),
  reason: truncated(200).nullable().optional(),
  traceId: truncated(128).nullable().optional(),
  ip: truncated(64).nullable().optional(),
  userAgent: truncated(200).nullable().optional(),
  origin: truncated(64).nullable().optional(),
  at: z.iso.datetime({ offset: true }),
  prevRowHash: z.string().max(128).nullable().optional(),
  rowHash: z.string().max(128).nullable().optional(),
  /** Extensión: módulo de la tabla (si falta se deduce del id de la fuente). */
  module: z
    .string()
    .max(32)
    .regex(/^[a-z][a-z0-9-]*$/)
    .optional(),
});

export const dataChangesBatchBody = z.object({
  source: sourceId,
  module: z
    .string()
    .max(32)
    .regex(/^[a-z][a-z0-9-]*$/)
    .optional(),
  changes: z.array(incomingDataChange).min(1).max(MAX_INGEST_BATCH),
});
export type DataChangesBatchBody = z.infer<typeof dataChangesBatchBody>;

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();
const langField = z.enum(['es', 'en']).optional();
const isoDate = z.coerce.date().optional();
const limitField = z.coerce.number().int().min(1).max(100).default(50);

export const eventsQuery = z.object({
  source: optionalText(64),
  code: auditCode.optional(),
  module: optionalText(32),
  actor: optionalText(200),
  outcome: auditResult.optional(),
  resourceType: optionalText(200),
  resourceId: optionalText(128),
  traceId: optionalText(128),
  from: isoDate,
  to: isoDate,
  q: optionalText(100),
  lang: langField,
  cursor: optionalText(128),
  limit: limitField,
});
export type EventsQuery = z.infer<typeof eventsQuery>;

export const langQuery = z.object({ lang: langField });

export const dataChangesQuery = z.object({
  source: optionalText(64),
  module: optionalText(32),
  table: optionalText(128),
  recordId: optionalText(256),
  actor: optionalText(200),
  operation: z.enum(['insert', 'update', 'delete']).optional(),
  traceId: optionalText(128),
  from: isoDate,
  to: isoDate,
  cursor: optionalText(128),
  limit: limitField,
});
export type DataChangesQuery = z.infer<typeof dataChangesQuery>;

export const historyQuery = z.object({
  cursor: optionalText(128),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const compareQuery = z.object({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
});

export const verifyBody = z.object({
  source: optionalText(64),
  scope: z.enum(['events', 'data', 'all']),
});
export type VerifyBody = z.infer<typeof verifyBody>;
