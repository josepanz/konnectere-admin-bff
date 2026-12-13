import type { DataChangeItem, DataChangeRecord, FieldDiff } from './audit.model.js';

type Row = Record<string, unknown>;

const OPERATION = { I: 'insert', U: 'update', D: 'delete' } as const;

export const operationName = (op: 'I' | 'U' | 'D') => OPERATION[op];

const has = (obj: Row | null, key: string) => obj !== null && Object.hasOwn(obj, key);

/**
 * Campos de un cambio (§9.1): insert = todos `added`; delete = todos `removed`; update = `changed`. Una columna
 * en `changedColumns` sin valor en ninguno de los dos lados es `redacted` (nunca se envía su valor).
 */
export function computeFields(
  operation: 'I' | 'U' | 'D',
  changedColumns: readonly string[],
  oldData: Row | null,
  newData: Row | null,
): FieldDiff[] {
  const keys = new Set<string>(changedColumns);
  if (operation === 'I') for (const k of Object.keys(newData ?? {})) keys.add(k);
  if (operation === 'D') for (const k of Object.keys(oldData ?? {})) keys.add(k);
  return [...keys].sort().map((field): FieldDiff => {
    const inOld = has(oldData, field);
    const inNew = has(newData, field);
    if (!inOld && !inNew) return { field, kind: 'redacted' };
    if (operation === 'I') return { field, kind: 'added', after: (newData as Row)[field] };
    if (operation === 'D') return { field, kind: 'removed', before: (oldData as Row)[field] };
    if (inOld && inNew)
      return {
        field,
        kind: 'changed',
        before: (oldData as Row)[field],
        after: (newData as Row)[field],
      };
    if (inNew) return { field, kind: 'added', after: (newData as Row)[field] };
    return { field, kind: 'removed', before: (oldData as Row)[field] };
  });
}

export function toDataChangeItem(r: DataChangeRecord, publicSource: string): DataChangeItem {
  return {
    id: r.id,
    source: publicSource,
    module: r.module,
    table: r.table,
    recordId: r.recordId,
    operation: operationName(r.operation),
    version: r.version,
    at: r.at.toISOString(),
    actor: r.actor,
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.traceId ? { traceId: r.traceId } : {}),
    changedColumns: r.changedColumns,
    fields: r.fields,
    ...(r.checksum ? { checksum: r.checksum } : {}),
  };
}

export interface HistorySummary {
  changes: number;
  fieldsTouched: number;
  additions: number;
  deletions: number;
  contributors: { actor: string; count: number }[];
}

/**
 * Resumen de todo el registro. `additions` cuenta valores agregados (campos `added` o `changed`, el nuevo valor) y
 * `deletions` valores quitados (`removed` o `changed`, el valor anterior), como el +/− de un diff.
 */
export function summarize(changes: readonly DataChangeRecord[]): HistorySummary {
  const touched = new Set<string>();
  const byActor = new Map<string, number>();
  let additions = 0;
  let deletions = 0;
  for (const change of changes) {
    byActor.set(change.actor, (byActor.get(change.actor) ?? 0) + 1);
    for (const f of change.fields) {
      touched.add(f.field);
      if (f.kind === 'added' || f.kind === 'changed') additions += 1;
      if (f.kind === 'removed' || f.kind === 'changed') deletions += 1;
    }
  }
  return {
    changes: changes.length,
    fieldsTouched: touched.size,
    additions,
    deletions,
    contributors: [...byActor]
      .map(([actor, count]) => ({ actor, count }))
      .sort((a, b) => b.count - a.count || a.actor.localeCompare(b.actor)),
  };
}

interface State {
  values: Row;
  /** Campos cuyo valor se desconoce (cambiaron y estaban redactados). */
  unknown: Set<string>;
  exists: boolean;
}

/** Estado del registro tras aplicar los cambios (ordenados por versión ascendente) hasta `version` inclusive. */
export function stateAt(changes: readonly DataChangeRecord[], version: number): State {
  const state: State = { values: {}, unknown: new Set(), exists: false };
  let first = true;
  for (const change of changes) {
    if (change.version > version) break;
    if (first && change.operation === 'U') {
      // Sin el insert (purgado), lo que se sabe del estado anterior son los valores `old_data` de la primera versión.
      Object.assign(state.values, change.oldData ?? {});
    }
    first = false;
    if (change.operation === 'D') {
      state.values = {};
      state.unknown = new Set();
      state.exists = false;
      continue;
    }
    if (change.operation === 'I') {
      state.values = {};
      state.unknown = new Set();
    }
    state.exists = true;
    const data = change.newData ?? {};
    for (const column of change.changedColumns) {
      if (!Object.hasOwn(data, column)) {
        delete state.values[column];
        state.unknown.add(column);
      }
    }
    for (const [k, v] of Object.entries(data)) {
      state.values[k] = v;
      state.unknown.delete(k);
    }
  }
  return state;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Row)[k], (b as Row)[k]))
  );
}

/** Diferencias entre el estado reconstruido en las versiones `from` y `to` (`from <= to`). */
export function compareVersions(
  changes: readonly DataChangeRecord[],
  from: number,
  to: number,
): FieldDiff[] {
  if (from === to) return [];
  const a = stateAt(changes, from);
  const b = stateAt(changes, to);
  const touched = new Set<string>();
  for (const c of changes) {
    if (c.version > from && c.version <= to) for (const col of c.changedColumns) touched.add(col);
  }
  const keys = new Set<string>([
    ...Object.keys(a.values),
    ...Object.keys(b.values),
    ...a.unknown,
    ...b.unknown,
  ]);
  const out: FieldDiff[] = [];
  for (const field of [...keys].sort()) {
    if (a.unknown.has(field) || b.unknown.has(field)) {
      if (touched.has(field) || a.unknown.has(field) !== b.unknown.has(field)) {
        out.push({ field, kind: 'redacted' });
      }
      continue;
    }
    const inA = Object.hasOwn(a.values, field);
    const inB = Object.hasOwn(b.values, field);
    if (inA && inB) {
      if (!deepEqual(a.values[field], b.values[field])) {
        out.push({ field, kind: 'changed', before: a.values[field], after: b.values[field] });
      }
    } else if (inB) out.push({ field, kind: 'added', after: b.values[field] });
    else if (inA) out.push({ field, kind: 'removed', before: a.values[field] });
  }
  return out;
}
