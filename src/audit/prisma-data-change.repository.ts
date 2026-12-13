import { Injectable } from '@nestjs/common';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import type { DataChangeFilter, DataChangeRecord, FieldDiff } from './audit.model.js';
import { DataChangeRepository, type DataChangeInput } from './data-change.repository.js';
import { computeFields } from './data-changes.js';

type Row = Prisma.DataChangeGetPayload<Record<string, never>>;

const json = (value: Record<string, unknown> | null) =>
  value === null ? Prisma.DbNull : (value as Prisma.InputJsonObject);

function toRecord(row: Row): DataChangeRecord {
  return {
    id: row.id,
    source: row.source,
    seq: Number(row.seq),
    module: row.module,
    table: row.tableName,
    recordId: row.recordId,
    operation: row.operation as 'I' | 'U' | 'D',
    version: row.version,
    changedColumns: row.changedColumns,
    fields: row.fields as unknown as FieldDiff[],
    oldData: (row.oldData as Record<string, unknown> | null) ?? null,
    newData: (row.newData as Record<string, unknown> | null) ?? null,
    checksum: row.checksum,
    actor: row.actor,
    reason: row.reason,
    traceId: row.traceId,
    at: row.at,
  };
}

@Injectable()
export class PrismaDataChangeRepository extends DataChangeRepository {
  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  async insertMany(inputs: DataChangeInput[]): Promise<{ inserted: number; duplicates: number }> {
    if (inputs.length === 0) return { inserted: 0, duplicates: 0 };
    const versions = await this.resolveVersions(inputs);
    const result = await this.prisma.dataChange.createMany({
      skipDuplicates: true,
      data: inputs.map((c, i) => ({
        source: c.source,
        seq: c.seq,
        module: c.module,
        tableName: c.table,
        recordId: c.recordId,
        operation: c.operation,
        version: versions[i] as number,
        changedColumns: c.changedColumns,
        fields: computeFields(
          c.operation,
          c.changedColumns,
          c.oldData,
          c.newData,
        ) as unknown as Prisma.InputJsonArray,
        oldData: json(c.oldData),
        newData: json(c.newData),
        checksum: c.checksum,
        prevSignature: c.prevSignature,
        changeSignature: c.changeSignature,
        prevRowHash: c.prevRowHash,
        rowHash: c.rowHash,
        actor: c.actor,
        reason: c.reason,
        traceId: c.traceId,
        ip: c.ip,
        userAgent: c.userAgent,
        origin: c.origin,
        at: c.at,
      })),
    });
    return { inserted: result.count, duplicates: inputs.length - result.count };
  }

  /** Versión informada por el origen; si falta, la mayor conocida del registro + 1 (base, y lote incluido). */
  private async resolveVersions(inputs: DataChangeInput[]): Promise<number[]> {
    const known = new Map<string, number>();
    const stored = new Map<string, number>();
    const out: number[] = [];
    for (const c of inputs) {
      const key = `${c.source}\u0000${c.table}\u0000${c.recordId}`;
      if (c.version !== null) {
        known.set(key, Math.max(known.get(key) ?? 0, c.version));
        out.push(c.version);
        continue;
      }
      if (!stored.has(key)) stored.set(key, await this.lastVersion(c));
      const base = Math.max(known.get(key) ?? 0, stored.get(key) ?? 0);
      const next = c.operation === 'I' ? 1 : base + 1;
      known.set(key, next);
      out.push(next);
    }
    return out;
  }

  private async lastVersion(c: DataChangeInput): Promise<number> {
    const last = await this.prisma.dataChange.findFirst({
      where: { source: c.source, tableName: c.table, recordId: c.recordId },
      orderBy: { seq: 'desc' },
      select: { version: true },
    });
    return last?.version ?? 0;
  }

  async list(filter: DataChangeFilter): Promise<DataChangeRecord[]> {
    const rows = await this.prisma.dataChange.findMany({
      where: {
        ...(filter.source ? { source: filter.source } : {}),
        ...(filter.module ? { module: filter.module } : {}),
        ...(filter.table ? { tableName: filter.table } : {}),
        ...(filter.recordId ? { recordId: filter.recordId } : {}),
        ...(filter.actor ? { actor: filter.actor } : {}),
        ...(filter.operation ? { operation: filter.operation } : {}),
        ...(filter.traceId ? { traceId: filter.traceId } : {}),
        ...(filter.from || filter.to
          ? {
              at: {
                ...(filter.from ? { gte: filter.from } : {}),
                ...(filter.to ? { lte: filter.to } : {}),
              },
            }
          : {}),
        ...(filter.cursor ? { id: { lt: filter.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: filter.limit,
    });
    return rows.map(toRecord);
  }

  async recordChanges(
    source: string,
    table: string,
    recordId: string,
    cap: number,
  ): Promise<DataChangeRecord[]> {
    const rows = await this.prisma.dataChange.findMany({
      where: { source, tableName: table, recordId },
      orderBy: { seq: 'desc' },
      take: cap,
    });
    // Con tope, se conservan los más recientes; se devuelve ascendente para reconstruir estados.
    return rows.reverse().map(toRecord);
  }

  async byTrace(traceId: string, limit: number): Promise<DataChangeRecord[]> {
    const rows = await this.prisma.dataChange.findMany({
      where: { traceId },
      orderBy: { id: 'desc' },
      take: limit,
    });
    return rows.map(toRecord);
  }

  async countByTrace(traceIds: string[]): Promise<Map<string, number>> {
    if (traceIds.length === 0) return new Map();
    const groups = await this.prisma.dataChange.groupBy({
      by: ['traceId'],
      where: { traceId: { in: traceIds } },
      _count: { _all: true },
    });
    return new Map(groups.flatMap((g) => (g.traceId ? [[g.traceId, g._count._all] as const] : [])));
  }

  async sources(): Promise<{ source: string; lastReceivedAt: Date }[]> {
    const groups = await this.prisma.dataChange.groupBy({
      by: ['source'],
      _max: { receivedAt: true },
    });
    return groups.map((g) => ({
      source: g.source,
      lastReceivedAt: g._max.receivedAt ?? new Date(0),
    }));
  }
}
