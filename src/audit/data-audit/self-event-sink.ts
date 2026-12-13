import { Injectable } from '@nestjs/common';
import type { AuditEventDraft, AuditEventSink } from '@konnectere/bff-kit';
import { AuditService } from '../audit.service.js';
import { parseActor, parseResource } from '../audit-map.js';

/**
 * Destino de los eventos que emite bff-kit en admin-bff (p. ej. `PERMISSION_DENIED` de los guards): se escriben
 * directo en la cadena central, sin outbox ni HTTP. Nunca lanza (`recordOwn` ya absorbe los errores).
 */
@Injectable()
export class SelfAuditEventSink implements AuditEventSink {
  constructor(private readonly audit: AuditService) {}

  async emit(draft: AuditEventDraft): Promise<void> {
    const actor = parseActor(draft.actor);
    await this.audit.recordOwn({
      actor: { userId: actor.id, provider: actor.provider ?? 'system' },
      action: draft.code.toLowerCase().replaceAll('_', '.'),
      code: draft.code,
      resource: parseResource(draft.resource),
      outcome: draft.outcome === 'success' ? 'success' : 'failure',
      result: draft.outcome,
      eventId: crypto.randomUUID(),
      ...(draft.traceId ? { traceId: draft.traceId } : {}),
      ...(draft.ip ? { ip: draft.ip } : {}),
      ...(draft.userAgent ? { userAgent: draft.userAgent } : {}),
      ...(draft.detail ? { detail: { ...draft.detail } } : {}),
      occurredAt: draft.occurredAt ? new Date(draft.occurredAt) : new Date(),
    });
  }
}
