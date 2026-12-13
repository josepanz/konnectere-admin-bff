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
    const inputs = body.changes.map((c) => toChangeInput(body, c));
    const result = await this.data.insertMany(inputs);
    this.registry.invalidate();
    return { received: inputs.length, ...result };
  }
}

const orNull = <T>(value: T | null | undefined): T | null => value ?? null;

/** Columnas con nombre de secreto que `stripSecretColumns` quitó: siguen figurando como cambiadas (`redacted`). */
function strippedKeys(
  original: Record<string, unknown> | null | undefined,
  kept: Record<string, unknown> | null,
): string[] {
  return Object.keys(original ?? {}).filter((k) => !kept || !(k in kept));
}

function toChangeInput(
  body: DataChangesBatchBody,
  c: DataChangesBatchBody['changes'][number],
): DataChangeInput {
  const oldData = stripSecretColumns(c.oldData);
  const newData = stripSecretColumns(c.newData);
  const changedColumns = [
    ...new Set([
      ...c.changedColumns,
      ...strippedKeys(c.oldData, oldData),
      ...strippedKeys(c.newData, newData),
    ]),
  ];
  return {
    source: body.source,
    seq: c.seq,
    module: c.module ?? body.module ?? moduleOfSource(body.source),
    table: c.table,
    recordId: c.recordId,
    operation: c.operation,
    version: orNull(c.audVersion),
    changedColumns,
    oldData,
    newData,
    checksum: orNull(c.checksum),
    prevSignature: orNull(c.prevSignature),
    changeSignature: orNull(c.changeSignature),
    prevRowHash: orNull(c.prevRowHash),
    rowHash: orNull(c.rowHash),
    actor: c.actor,
    reason: orNull(c.reason),
    traceId: orNull(c.traceId),
    ip: orNull(c.ip),
    userAgent: orNull(c.userAgent),
    origin: orNull(c.origin),
    at: new Date(c.at),
  };
}
