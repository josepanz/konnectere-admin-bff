import { createHash } from 'node:crypto';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuditRepository } from './audit.repository.js';
import type { AuditEventsBatchBody, DataChangesBatchBody } from './audit.dto.js';
import { redactMetadata } from './audit.dto.js';
import { moduleOfSource, parseActor, parseResource, stripSecretColumns } from './audit-map.js';
import { DataChangeRepository, type DataChangeInput } from './data-change.repository.js';
import { AuditSourceRegistry } from './sources/audit-source.registry.js';

const MAX_FUTURE_SKEW_MS = 5 * 60_000;

export interface IngestResult {
  received: number;
  inserted: number;
  duplicates: number;
}

/** Ingest M2M del ecosistema de auditoría: eventos (`source + eventId`) y cambios de datos (`source + seq`). */
@Injectable()
export class AuditIngestService {
  constructor(
    private readonly events: AuditRepository,
    private readonly data: DataChangeRepository,
    private readonly registry: AuditSourceRegistry,
  ) {}

  /** El servicio autenticado sólo puede reportar como sí mismo (no suplantar el origen de otro). */
  private assertSource(claimed: string, serviceId: string): void {
    if (claimed !== serviceId) {
      throw new ForbiddenException(
        `El servicio "${serviceId}" no puede reportar como "${claimed}"`,
      );
    }
  }

  async ingestEvents(body: AuditEventsBatchBody, serviceId: string): Promise<IngestResult> {
    this.assertSource(body.source, serviceId);
    let inserted = 0;
    // En orden: la cadena hash asigna `seq` correlativos según el orden de llegada.
    for (const event of body.events) {
      const occurredAt = new Date(event.occurredAt);
      const actor = parseActor(event.actor);
      const resource = parseResource(event.resource);
      const { created } = await this.events.insert({
        actor: { userId: actor.id, provider: actor.provider ?? 'system' },
        action: event.code.toLowerCase().replaceAll('_', '.'),
        resource,
        module: event.module ?? moduleOfSource(body.source),
        outcome: event.outcome === 'success' ? 'success' : 'failure',
        result: event.outcome,
        eventId: event.eventId,
        code: event.code,
        traceId: event.traceId,
        ip: event.ip,
        userAgent: event.userAgent,
        ...(event.detail
          ? { detail: redactMetadata(event.detail) as Record<string, unknown> }
          : {}),
        occurredAt:
          occurredAt.getTime() > Date.now() + MAX_FUTURE_SKEW_MS ? new Date() : occurredAt,
        source: body.source,
        bodyHash: createHash('sha256').update(JSON.stringify(event)).digest('hex'),
      });
      if (created) inserted += 1;
    }
    this.registry.invalidate();
    return { received: body.events.length, inserted, duplicates: body.events.length - inserted };
  }

  async ingestDataChanges(body: DataChangesBatchBody, serviceId: string): Promise<IngestResult> {
    this.assertSource(body.source, serviceId);
    const inputs: DataChangeInput[] = body.changes.map((c) => {
      const oldData = stripSecretColumns(c.oldData);
      const newData = stripSecretColumns(c.newData);
      // Una columna quitada por nombre de secreto sigue figurando como cambiada (se informa `redacted`).
      const stripped = [
        ...Object.keys(c.oldData ?? {}).filter((k) => !(oldData && k in oldData)),
        ...Object.keys(c.newData ?? {}).filter((k) => !(newData && k in newData)),
      ];
      const changedColumns = [...new Set([...c.changedColumns, ...stripped])];
      return {
        source: body.source,
        seq: c.seq,
        module: c.module ?? body.module ?? moduleOfSource(body.source),
        table: c.table,
        recordId: c.recordId,
        operation: c.operation,
        version: c.audVersion ?? null,
        changedColumns,
        oldData,
        newData,
        checksum: c.checksum ?? null,
        prevSignature: c.prevSignature ?? null,
        changeSignature: c.changeSignature ?? null,
        prevRowHash: c.prevRowHash ?? null,
        rowHash: c.rowHash ?? null,
        actor: c.actor,
        reason: c.reason ?? null,
        traceId: c.traceId ?? null,
        ip: c.ip ?? null,
        userAgent: c.userAgent ?? null,
        origin: c.origin ?? null,
        at: new Date(c.at),
      };
    });
    const result = await this.data.insertMany(inputs);
    this.registry.invalidate();
    return { received: inputs.length, ...result };
  }
}
