import {
  Controller,
  Get,
  Inject,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  Body,
  Headers,
  HttpCode,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  CurrentService,
  type ServiceIdentity,
  RequirePermissions,
  ServiceAuthGuard,
  type RequestLike,
} from '@konnectere/bff-kit';
import type { Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { parseOrBadRequest } from '../common/zod.js';
import { UserAuth } from '../common/user-auth.js';
import {
  auditEventBody,
  auditEventsBatchBody,
  auditListQuery,
  dataChangesBatchBody,
  idempotencyKey,
} from './audit.dto.js';
import { AuditIngestService } from './audit-ingest.service.js';
import { AuditService } from './audit.service.js';
import { csvRow } from './csv.js';
import { BadRequestException } from '@nestjs/common';

const CSV_HEADER = [
  'id',
  'occurredAt',
  'actorUserId',
  'actorProvider',
  'action',
  'resourceType',
  'resourceId',
  'module',
  'outcome',
  'requestId',
  'source',
  'metadata',
];

/** @deprecated Versión anterior de admin-web: se mantiene hasta la próxima major; usar `GET /audit/events`. */
@ApiTags('audit')
@Controller('audit-events')
@UserAuth()
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @RequirePermissions('admin:audit.read')
  @ApiOperation({
    deprecated: true,
    summary: 'DEPRECADO (usar GET /audit/events): eventos de auditoría con el formato anterior',
  })
  list(@Query() query: unknown) {
    return this.audit.list(parseOrBadRequest(auditListQuery, query));
  }

  @Get('export.csv')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({
    deprecated: true,
    summary:
      'DEPRECADO (usar GET /audit/events/export): CSV en streaming (tope AUDIT_EXPORT_MAX_ROWS)',
  })
  async exportCsv(
    @Query() query: unknown,
    @Req() req: RequestLike,
    @Res() res: Response,
  ): Promise<void> {
    const { limit: _limit, cursor: _cursor, ...filter } = parseOrBadRequest(auditListQuery, query);
    res.status(200);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader(
      'content-disposition',
      `attachment; filename="audit-events-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.setHeader('cache-control', 'no-store');
    res.write('﻿' + csvRow(CSV_HEADER));
    let rows = 0;
    let failure: string | undefined;
    try {
      for await (const event of this.audit.stream(filter, this.config.auditExportMaxRows)) {
        if (res.destroyed) {
          failure = 'client-aborted';
          return;
        }
        rows += 1;
        const ok = res.write(
          csvRow([
            event.id,
            event.occurredAt,
            event.actor.userId,
            event.actor.provider,
            event.action,
            event.resource.type,
            event.resource.id,
            event.module,
            event.outcome,
            event.requestId,
            event.source,
            event.metadata,
          ]),
        );
        if (!ok) await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    } catch (error) {
      failure = error instanceof Error ? error.message.slice(0, 300) : 'stream-error';
      // Las cabeceras ya salieron: cortar la conexión para que el cliente note que el CSV quedó truncado.
      res.destroy();
    } finally {
      if (!res.destroyed) res.end();
      const session = req.session;
      if (session) {
        await this.audit.recordOwn({
          actor: { userId: session.userId, provider: session.provider },
          action: 'audit.export',
          resource: { type: 'audit-events' },
          outcome: failure === undefined ? 'success' : 'failure',
          metadata: {
            rows,
            filter: JSON.parse(JSON.stringify(filter)) as Record<string, unknown>,
            ...(failure === undefined ? {} : { error: failure }),
          },
          occurredAt: new Date(),
        });
      }
    }
  }
}

@ApiTags('internal')
@Controller('internal/audit-events')
@UseGuards(ServiceAuthGuard)
@SkipThrottle()
@ApiSecurity('api-key')
export class InternalAuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly ingest: AuditIngestService,
  ) {}

  @Post()
  @ApiHeader({ name: 'X-Api-Key', required: true })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Obligatorio en el formato anterior (un evento); el lote usa `source + eventId`.',
  })
  @ApiOperation({
    summary: 'Registra eventos de auditoría de otro BFF (M2M, idempotente)',
    description:
      'Formato nuevo `{ source, events: [...] }` (hasta 500, dedupe `source + eventId`): 200 `{ received, inserted, duplicates }`. ' +
      'Formato anterior (un evento con `Idempotency-Key`): 201 `{ id, duplicate: false }` la primera vez; 200 `{ id, duplicate: true }` si ya existía con el mismo cuerpo; 409 si el cuerpo difiere.',
  })
  async receive(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentService() service: ServiceIdentity,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (isBatch(body)) {
      res.status(200);
      return this.ingest.ingestEvents(parseOrBadRequest(auditEventsBatchBody, body), service.id);
    }
    if (!key) throw new BadRequestException('Falta el header Idempotency-Key');
    const parsedKey = parseOrBadRequest(idempotencyKey, key);
    const result = await this.audit.ingest(
      parseOrBadRequest(auditEventBody, body),
      parsedKey,
      service.id,
    );
    res.status(result.duplicate ? 200 : 201);
    return result;
  }
}

const isBatch = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && Array.isArray((body as { events?: unknown }).events);

@ApiTags('internal')
@Controller('internal/data-changes')
@UseGuards(ServiceAuthGuard)
@SkipThrottle()
@ApiSecurity('api-key')
export class InternalDataChangesController {
  constructor(private readonly ingest: AuditIngestService) {}

  @Post()
  @HttpCode(200)
  @ApiHeader({ name: 'X-Api-Key', required: true })
  @ApiOperation({
    summary: 'Registra cambios de datos de un BFF (relay M2M, idempotente por source + seq)',
    description:
      'Cuerpo `{ source, changes: DataChange[] }` (hasta 500). 200 `{ received, inserted, duplicates }`.',
  })
  receive(@Body() body: unknown, @CurrentService() service: ServiceIdentity) {
    return this.ingest.ingestDataChanges(parseOrBadRequest(dataChangesBatchBody, body), service.id);
  }
}
