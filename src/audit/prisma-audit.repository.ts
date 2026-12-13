import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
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
  };
}

@Injectable()
export class PrismaAuditRepository extends AuditRepository {
  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  async insert(input: AuditEventInput): Promise<{ record: AuditEventRecord; created: boolean }> {
    try {
      const row = await this.prisma.auditEvent.create({
        data: {
          occurredAt: input.occurredAt,
          actorUserId: input.actor.userId,
          actorProvider: input.actor.provider,
          action: input.action,
          resourceType: input.resource.type,
          resourceId: input.resource.id ?? null,
          module: input.module,
          outcome: input.outcome,
          ...(input.metadata ? { metadata: input.metadata as Prisma.InputJsonObject } : {}),
          requestId: input.requestId ?? null,
          source: input.source,
          idempotencyKey: input.idempotencyKey ?? null,
          bodyHash: input.bodyHash ?? null,
        },
      });
      return { record: toRecord(row), created: true };
    } catch (error) {
      if (
        input.idempotencyKey &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.auditEvent.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) {
          if (existing.bodyHash !== (input.bodyHash ?? null)) {
            throw new ConflictException('Idempotency-Key reutilizada con un cuerpo distinto');
          }
          return { record: toRecord(existing), created: false };
        }
      }
      throw error;
    }
  }

  async list(filter: AuditFilter): Promise<AuditEventRecord[]> {
    const rows = await this.prisma.auditEvent.findMany({
      where: {
        ...(filter.actor ? { actorUserId: filter.actor } : {}),
        ...(filter.module ? { module: filter.module } : {}),
        ...(filter.action ? { action: { contains: filter.action, mode: 'insensitive' } } : {}),
        ...(filter.outcome ? { outcome: filter.outcome } : {}),
        ...(filter.from || filter.to
          ? {
              occurredAt: {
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
