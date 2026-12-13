import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { PROBLEM_JSON } from '@konnectere/bff-kit';
import {
  AuditSourceUnavailableException,
  SOURCE_UNAVAILABLE_TYPE,
} from './sources/source-errors.js';

/** 503 `application/problem+json` con `type` `.../audit-source-unavailable` (§9.1.9). */
@Catch(AuditSourceUnavailableException)
export class AuditProblemFilter implements ExceptionFilter<AuditSourceUnavailableException> {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: AuditSourceUnavailableException, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<{ url?: string; requestId?: string }>();
    const response: unknown = ctx.getResponse();
    const { httpAdapter } = this.adapterHost;
    httpAdapter.setHeader(response, 'Content-Type', PROBLEM_JSON);
    httpAdapter.reply(
      response,
      {
        type: SOURCE_UNAVAILABLE_TYPE,
        title: 'Fuente de auditoría no disponible',
        status: 503,
        detail: exception.message,
        instance: request.url,
        source: exception.sourceId,
        ...(request.requestId ? { requestId: request.requestId } : {}),
      },
      503,
    );
  }
}
