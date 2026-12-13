import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import {
  CANON_VERSION,
  GENESIS_HASH,
  eventHash,
  type ChainFields,
  type ChainRow,
} from './audit-chain.js';
import { opt } from '../common/optional.js';
import { deriveCode } from './audit-codes.js';
import type { AuditResult } from './audit.model.js';
import {
  AuditRepository,
  type AuditEventInput,
  type AuditEventRecord,
  type AuditFilter,
} from './audit.repository.js';

type Row = Prisma.AuditEventGetPayload<Record<string, never>>;

function toRecord(row: Row): AuditEventRecord {
  return {
    id: row.id,
    occurredAt: row.occurredAt,
    receivedAt: row.receivedAt,
    actor: { userId: row.actorUserId, provider: row.actorProvider },
    action: row.action,
    resource: { type: row.resourceType, id: row.resourceId },
    module: row.module,
    outcome: row.outcome,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    requestId: row.requestId,
    source: row.source,
    eventId: row.eventId,
    code: row.code,
    result: (row.result as AuditResult | null) ?? null,
    traceId: row.traceId,
    ip: row.ip,
    userAgent: row.userAgent,
    detail: (row.detail as Record<string, unknown> | null) ?? null,
    seq: row.seq === null ? null : Number(row.seq),
    hash: row.hash,
    canonVersion: row.canonVersion,
  };
}

type Where = Prisma.AuditEventWhereInput | undefined;

function outcomeClause(outcome: AuditFilter['outcome']): Where {
  if (!outcome) return undefined;
  if (outcome === 'denied') return { result: 'denied' };
  // Filas anteriores al ecosistema: sin `result`, rige el enum `outcome`.
  return { OR: [{ result: outcome }, { result: null, outcome }] };
}

function traceClause(traceId: string | undefined): Where {
  return traceId ? { OR: [{ traceId }, { requestId: traceId }] } : undefined;
}

function textClause(q: string | undefined): Where {
  if (!q) return undefined;
  const contains = { contains: q, mode: 'insensitive' as const };
  return {
    OR: [
      { code: contains },
      { action: contains },
      { resourceType: contains },
      { resourceId: contains },
      { actorUserId: contains },
    ],
  };
}

/** Campos que entran al hash (y se persisten) de un evento nuevo. */
function chainFieldsOf(input: AuditEventInput, seq: number): ChainFields {
  return {
    seq,
    source: input.source,
    eventId: input.eventId ?? null,
    code: input.code ?? deriveCode(input.action),
    result: input.result ?? input.outcome,
    actorUserId: input.actor.userId,
    actorProvider: input.actor.provider,
    resourceType: input.resource.type,
    resourceId: input.resource.id ?? null,
    module: input.module,
    traceId: input.traceId ?? input.requestId ?? null,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    occurredAt: input.occurredAt,
    detail: input.detail ?? input.metadata ?? null,
  };
}

const CHAIN_LOCK = 'knx.audit_event_chain';

@Injectable()
export class PrismaAuditRepository extends AuditRepository {
  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  private async findExisting(input: AuditEventInput): Promise<Row | null> {
    if (input.idempotencyKey) {
      return this.prisma.auditEvent.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    }
    if (input.eventId) {
      return this.prisma.auditEvent.findUnique({
        where: { source_eventId: { source: input.source, eventId: input.eventId } },
      });
    }
    return null;
  }

  private duplicate(existing: Row, input: AuditEventInput) {
    if (input.idempotencyKey && existing.bodyHash !== (input.bodyHash ?? null)) {
      throw new ConflictException('Idempotency-Key reutilizada con un cuerpo distinto');
    }
    return { record: toRecord(existing), created: false };
  }

  async insert(input: AuditEventInput): Promise<{ record: AuditEventRecord; created: boolean }> {
    const existing = await this.findExisting(input);
    if (existing) return this.duplicate(existing, input);
    try {
      const row = await this.prisma.$transaction((tx) => this.appendChained(tx, input));
      return { record: toRecord(row), created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.findExisting(input);
        if (raced) return this.duplicate(raced, input);
      }
      throw error;
    }
  }

  /**
   * Agrega el evento a la cadena hash. El lock transaccional serializa las altas (el `seq` es correlativo y cada
   * hash compromete al anterior); el costo es una escritura de auditoría a la vez, aceptable para este volumen.
   */
  private async appendChained(tx: Prisma.TransactionClient, input: AuditEventInput): Promise<Row> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CHAIN_LOCK}))`;
    const last = await tx.auditEvent.findFirst({
      where: { seq: { not: null } },
      orderBy: { seq: 'desc' },
      select: { seq: true, hash: true },
    });
    const seq = Number(last?.seq ?? 0) + 1;
    const prevHash = last?.hash ?? GENESIS_HASH;
    const fields = chainFieldsOf(input, seq);
    const detail = fields.detail as Prisma.InputJsonObject | null;
    return tx.auditEvent.create({
      data: {
        occurredAt: input.occurredAt,
        actorUserId: input.actor.userId,
        actorProvider: input.actor.provider,
        action: input.action,
        resourceType: input.resource.type,
        resourceId: fields.resourceId,
        module: input.module,
        outcome: input.outcome,
        // `metadata` sigue escribiéndose para que la versión anterior lea estos eventos.
        ...(input.metadata ? { metadata: input.metadata as Prisma.InputJsonObject } : {}),
        requestId: input.requestId ?? null,
        source: input.source,
        idempotencyKey: input.idempotencyKey ?? null,
        bodyHash: input.bodyHash ?? null,
        eventId: fields.eventId,
        code: fields.code,
        result: fields.result,
        traceId: fields.traceId,
        ip: fields.ip,
        userAgent: fields.userAgent,
        ...(detail ? { detail } : {}),
        seq,
        prevHash,
        hash: eventHash(prevHash, fields),
        canonVersion: CANON_VERSION,
      },
    });
  }

  private where(filter: Omit<AuditFilter, 'limit'>): Prisma.AuditEventWhereInput {
    const and = [outcomeClause(filter.outcome), traceClause(filter.traceId), textClause(filter.q)];
    const clauses = and.filter((c): c is Prisma.AuditEventWhereInput => c !== undefined);
    return {
      ...opt('actorUserId', filter.actor),
      ...opt('module', filter.module),
      ...opt('source', filter.source),
      ...opt('code', filter.code),
      ...opt('resourceType', filter.resourceType),
      ...opt('resourceId', filter.resourceId),
      ...(filter.action ? { action: { contains: filter.action, mode: 'insensitive' } } : {}),
      ...(filter.from || filter.to
        ? { occurredAt: { ...opt('gte', filter.from), ...opt('lte', filter.to) } }
        : {}),
      ...(filter.cursor ? { id: { lt: filter.cursor } } : {}),
      ...(clauses.length > 0 ? { AND: clauses } : {}),
    };
  }

  async list(filter: AuditFilter): Promise<AuditEventRecord[]> {
    const rows = await this.prisma.auditEvent.findMany({
      where: this.where(filter),
      orderBy: { id: 'desc' },
      take: filter.limit,
    });
    return rows.map(toRecord);
  }

  async findById(id: string): Promise<AuditEventRecord | null> {
    const row = await this.prisma.auditEvent.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async sources(): Promise<{ source: string; lastReceivedAt: Date }[]> {
    const groups = await this.prisma.auditEvent.groupBy({
      by: ['source'],
      _max: { receivedAt: true },
    });
    return groups.map((g) => ({
      source: g.source,
      lastReceivedAt: g._max.receivedAt ?? new Date(0),
    }));
  }

  async chainBatch(afterSeq: number, limit: number): Promise<ChainRow[]> {
    const rows = await this.prisma.auditEvent.findMany({
      where: { seq: { gt: afterSeq } },
      orderBy: { seq: 'asc' },
      take: limit,
    });
    return rows.map((r) => ({
      seq: Number(r.seq),
      source: r.source,
      eventId: r.eventId,
      code: r.code ?? '',
      result: r.result ?? r.outcome,
      actorUserId: r.actorUserId,
      actorProvider: r.actorProvider,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      module: r.module,
      traceId: r.traceId,
      ip: r.ip,
      userAgent: r.userAgent,
      occurredAt: r.occurredAt,
      detail: r.detail ?? null,
      prevHash: r.prevHash ?? '',
      hash: r.hash ?? '',
      canonVersion: r.canonVersion ?? CANON_VERSION,
    }));
  }

  /**
   * La tabla es append-only por trigger; la purga lo declara con `set_config(..., true)` (local a la transacción),
   * por lo que fuera de este método DELETE sigue rechazado.
   */
  async purgeOlderThan(cutoff: Date, batchSize = 5000): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('konnectere.audit_purge', 'on', true)`;
        return tx.$executeRaw`DELETE FROM audit_event WHERE id IN (SELECT id FROM audit_event WHERE occurred_at < ${cutoff} LIMIT ${batchSize})`;
      });
      total += deleted;
      if (deleted < batchSize) return total;
    }
  }
}
