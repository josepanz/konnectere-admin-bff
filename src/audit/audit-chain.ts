import { createHash } from 'node:crypto';

/** Versión del formato canónico que entra al hash; si cambia, se incrementa y se sigue verificando la anterior. */
export const CANON_VERSION = 1;
export const GENESIS_HASH = '0'.repeat(64);

/** JSON con claves ordenadas: mismo contenido, mismo texto, sin depender del orden de inserción ni de jsonb. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export interface ChainFields {
  seq: number;
  source: string;
  eventId: string | null;
  code: string;
  result: string;
  actorUserId: string;
  actorProvider: string;
  resourceType: string;
  resourceId: string | null;
  module: string;
  traceId: string | null;
  ip: string | null;
  userAgent: string | null;
  occurredAt: Date;
  detail: unknown;
}

/** Hash del evento: compromete al hash previo y a todo el contenido relevante. */
export function eventHash(
  prevHash: string,
  fields: ChainFields,
  canonVersion = CANON_VERSION,
): string {
  // Sólo los campos canónicos: una fila con columnas extra (prevHash, hash...) debe dar el mismo hash.
  const body = canonicalJson({
    seq: fields.seq,
    source: fields.source,
    eventId: fields.eventId,
    code: fields.code,
    result: fields.result,
    actorUserId: fields.actorUserId,
    actorProvider: fields.actorProvider,
    resourceType: fields.resourceType,
    resourceId: fields.resourceId,
    module: fields.module,
    traceId: fields.traceId,
    ip: fields.ip,
    userAgent: fields.userAgent,
    occurredAt: fields.occurredAt.toISOString(),
    detail: fields.detail ?? null,
  });
  return createHash('sha256').update(`${canonVersion}|${prevHash}|${body}`).digest('hex');
}

export interface ChainRow extends ChainFields {
  prevHash: string;
  hash: string;
  canonVersion: number;
}

export interface ChainVerification {
  ok: boolean;
  checked: number;
  brokenAt?: { seq: number; code: 'HASH_MISMATCH' | 'PREV_HASH_MISMATCH' | 'SEQ_GAP' };
}

/**
 * Recorre la cadena en orden de `seq` por lotes. La primera fila presente se toma como ancla (la retención puede
 * haber purgado el prefijo); desde ahí el `seq` debe ser correlativo, cada `prevHash` debe ser el `hash` anterior y
 * cada `hash` debe recomputarse igual.
 */
export async function verifyChain(
  nextBatch: (afterSeq: number, limit: number) => Promise<ChainRow[]>,
  batchSize = 1000,
): Promise<ChainVerification> {
  let checked = 0;
  let cursor = 0;
  let previous: ChainRow | undefined;
  for (;;) {
    const rows = await nextBatch(cursor, batchSize);
    for (const row of rows) {
      let code: NonNullable<ChainVerification['brokenAt']>['code'] | undefined;
      if (previous && row.seq !== previous.seq + 1) code = 'SEQ_GAP';
      else if (previous && row.prevHash !== previous.hash) code = 'PREV_HASH_MISMATCH';
      else if (eventHash(row.prevHash, row, row.canonVersion) !== row.hash) code = 'HASH_MISMATCH';
      if (code) return { ok: false, checked, brokenAt: { seq: row.seq, code } };
      checked += 1;
      previous = row;
    }
    if (rows.length < batchSize) return { ok: true, checked };
    cursor = rows.at(-1)?.seq ?? cursor;
  }
}
