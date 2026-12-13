import type { DataChangeFilter, DataChangeRecord } from './audit.model.js';

export interface DataChangeInput {
  source: string;
  seq: number;
  module: string;
  table: string;
  recordId: string;
  operation: 'I' | 'U' | 'D';
  /** Si el origen no la informa se calcula (anterior + 1). */
  version: number | null;
  changedColumns: string[];
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  checksum: string | null;
  prevSignature: string | null;
  changeSignature: string | null;
  prevRowHash: string | null;
  rowHash: string | null;
  actor: string;
  reason: string | null;
  traceId: string | null;
  ip: string | null;
  userAgent: string | null;
  origin: string | null;
  at: Date;
}

/** Persistencia de la copia central de cambios de datos (append-only, idempotente por `source + seq`). */
export abstract class DataChangeRepository {
  /** Inserta las filas nuevas y devuelve cuántas eran duplicadas (mismo `source + seq`). */
  abstract insertMany(inputs: DataChangeInput[]): Promise<{ inserted: number; duplicates: number }>;
  /** Más recientes primero. */
  abstract list(filter: DataChangeFilter): Promise<DataChangeRecord[]>;
  /** Todos los cambios del registro, por versión ascendente, hasta `cap` filas. */
  abstract recordChanges(
    source: string,
    table: string,
    recordId: string,
    cap: number,
  ): Promise<DataChangeRecord[]>;
  /** Cambios de una traza (más recientes primero) hasta `limit`. */
  abstract byTrace(traceId: string, limit: number): Promise<DataChangeRecord[]>;
  /** Cantidad de cambios por traza para los `traceIds` dados. */
  abstract countByTrace(traceIds: string[]): Promise<Map<string, number>>;
  abstract sources(): Promise<{ source: string; lastReceivedAt: Date }[]>;
}
