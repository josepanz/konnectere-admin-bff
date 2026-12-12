import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Page } from '../common/pagination.js';
import {
  AuditRepository,
  type AuditEventInput,
  type AuditEventRecord,
  type AuditFilter,
} from './audit.repository.js';
import { type AuditEventBody, redactMetadata } from './audit.dto.js';

export interface AuditEventView {
  id: string;
  occurredAt: string;
  receivedAt: string;
  actor: { userId: string; provider: string };
  action: string;
  resource: { type: string; id: string | null };
  module: string;
  outcome: 'success' | 'failure';
  metadata: Record<string, unknown> | null;
  requestId: string | null;
  source: string;
}

export const toView = (r: AuditEventRecord): AuditEventView => ({
  ...r,
  occurredAt: r.occurredAt.toISOString(),
  receivedAt: r.receivedAt.toISOString(),
});

const MAX_FUTURE_SKEW_MS = 5 * 60_000;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly repo: AuditRepository) {}

  /** Evento reportado por otro BFF (M2M). Idempotente por `Idempotency-Key`. */
  async ingest(
    body: AuditEventBody,
    key: string,
    source: string,
  ): Promise<{ id: string; duplicate: boolean }> {
    const occurredAt = new Date(body.occurredAt);
    const bodyHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const { record, created } = await this.repo.insert({
      actor: body.actor,
      action: body.action,
      resource: body.resource,
      module: body.module,
      outcome: body.outcome,
      ...(body.metadata
        ? { metadata: redactMetadata(body.metadata) as Record<string, unknown> }
        : {}),
      requestId: body.requestId,
      occurredAt: occurredAt.getTime() > Date.now() + MAX_FUTURE_SKEW_MS ? new Date() : occurredAt,
      source,
      idempotencyKey: `${source}:${key}`,
      bodyHash,
    });
    return { id: record.id, duplicate: !created };
  }

  /**
   * Auditoría de las mutaciones propias de admin-bff. Si la escritura falla se registra el error pero no se
   * revierte la operación ya hecha (el log estructurado conserva el evento).
   */
  async recordOwn(event: Omit<AuditEventInput, 'source' | 'module'>): Promise<void> {
    try {
      await this.repo.insert({ ...event, module: 'admin', source: 'admin-bff' });
    } catch (error) {
      this.logger.error(
        `No se pudo registrar auditoría ${event.action}: ${error instanceof Error ? error.message : 'error'}`,
      );
    }
  }

  async list(filter: AuditFilter): Promise<Page<AuditEventView>> {
    const rows = await this.repo.list({ ...filter, limit: filter.limit + 1 });
    const items = rows.slice(0, filter.limit);
    return {
      items: items.map(toView),
      nextCursor: rows.length > filter.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /** Recorre el filtro en páginas (cursor) sin cargar todo en memoria. */
  async *stream(filter: Omit<AuditFilter, 'limit' | 'cursor'>, maxRows: number, pageSize = 500) {
    let cursor: string | undefined;
    let sent = 0;
    while (sent < maxRows) {
      const take = Math.min(pageSize, maxRows - sent);
      const rows = await this.repo.list({ ...filter, limit: take, ...(cursor ? { cursor } : {}) });
      for (const row of rows) yield toView(row);
      sent += rows.length;
      if (rows.length < take) return;
      cursor = rows.at(-1)?.id;
    }
  }
}
