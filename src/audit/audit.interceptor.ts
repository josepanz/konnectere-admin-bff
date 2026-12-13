import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RequestLike } from '@konnectere/bff-kit';
import { type Observable, catchError, concatMap, from, throwError } from 'rxjs';
import { AuditService } from './audit.service.js';
import { redactMetadata } from './audit.dto.js';
import { maskIp, summarizeUserAgent } from './audit-map.js';

export const AUDIT_META = 'konnectere:audit';

export interface AuditMeta {
  action: string;
  resourceType: string;
  /** Código del catálogo; si falta se deriva de `action` (`users.create` → `USERS_CREATE`). */
  code?: string;
}

/** Marca un handler de mutación para que quede en la auditoría central (éxito o fallo). */
export const Audit = (action: string, resourceType: string, code?: string): MethodDecorator =>
  SetMetadata(AUDIT_META, { action, resourceType, ...(code ? { code } : {}) } satisfies AuditMeta);

interface AuditedRequest extends RequestLike {
  ip?: string;
  params?: Record<string, string | undefined>;
  body?: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function resourceId(params: AuditedRequest['params'], result: unknown): string | undefined {
  const fromResult = asRecord(result);
  const nested = asRecord(fromResult?.user);
  const candidate = params?.id ?? params?.key ?? fromResult?.id ?? nested?.id;
  return typeof candidate === 'string' ? candidate : undefined;
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.get<AuditMeta | undefined>(AUDIT_META, context.getHandler());
    if (!meta) return next.handle();
    const request = context.switchToHttp().getRequest<AuditedRequest>();
    const requestIdHeader = request.headers['x-request-id'];
    const requestId = Array.isArray(requestIdHeader) ? requestIdHeader[0] : requestIdHeader;

    const ip = maskIp(request.ip);
    const userAgentHeader = request.headers['user-agent'];
    const userAgent = summarizeUserAgent(
      Array.isArray(userAgentHeader) ? userAgentHeader[0] : userAgentHeader,
    );

    const record = async (outcome: 'success' | 'failure', result: unknown, error?: unknown) => {
      const session = request.session;
      if (!session) return;
      const body = redactMetadata(request.body);
      const id = resourceId(request.params, result);
      await this.audit.recordOwn({
        actor: { userId: session.userId, provider: session.provider },
        action: meta.action,
        ...(meta.code ? { code: meta.code } : {}),
        resource: { type: meta.resourceType, ...(id ? { id } : {}) },
        outcome,
        metadata: {
          ...(request.params && Object.keys(request.params).length > 0
            ? { params: request.params }
            : {}),
          ...(JSON.stringify(body ?? null).length <= 4096 && body !== undefined ? { body } : {}),
          ...(error instanceof Error ? { error: error.message.slice(0, 300) } : {}),
        },
        ...(requestId ? { requestId } : {}),
        ...(ip ? { ip } : {}),
        ...(userAgent ? { userAgent } : {}),
        occurredAt: new Date(),
      });
    };

    return next.handle().pipe(
      concatMap((result: unknown) =>
        from(record('success', result)).pipe(concatMap(() => [result])),
      ),
      catchError((error: unknown) =>
        from(record('failure', undefined, error)).pipe(concatMap(() => throwError(() => error))),
      ),
    );
  }
}
