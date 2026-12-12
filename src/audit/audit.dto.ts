import { z } from 'zod';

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
