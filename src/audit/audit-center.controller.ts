import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { hasPermission } from '@konnectere/contracts';
import { RequirePermissions, type RequestLike } from '@konnectere/bff-kit';
import type { Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { UserAuth } from '../common/user-auth.js';
import { parseOrBadRequest } from '../common/zod.js';
import { type AuditLocale, DEFAULT_AUDIT_LOCALE, isAuditLocale } from './audit-codes.js';
import { AuditCenterService } from './audit-center.service.js';
import { AuditProblemFilter } from './audit-problem.filter.js';
import { Audit } from './audit.interceptor.js';
import {
  compareQuery,
  dataChangesQuery,
  eventsQuery,
  historyQuery,
  langQuery,
  verifyBody,
} from './audit.dto.js';
import { AuditService } from './audit.service.js';
import { csvRow } from './csv.js';

const CSV_HEADER = [
  'at',
  'source',
  'code',
  'name',
  'outcome',
  'actor',
  'module',
  'resourceType',
  'resourceId',
  'traceId',
  'ip',
];
const DATA_PERMISSION = 'admin:data-audit.read';

/** `?lang` → `Accept-Language` → `es` (§9.1.1). */
export function resolveLang(
  queryLang: AuditLocale | undefined,
  acceptLanguage: string | undefined,
): AuditLocale {
  if (queryLang) return queryLang;
  for (const part of (acceptLanguage ?? '').split(',')) {
    const tag = part.split(';')[0]?.trim().toLowerCase().split('-')[0];
    if (isAuditLocale(tag)) return tag;
  }
  return DEFAULT_AUDIT_LOCALE;
}

const canSeeData = (req: RequestLike) =>
  hasPermission(req.session?.permissions ?? [], DATA_PERMISSION);

@ApiTags('audit')
@Controller('audit')
@UserAuth()
@UseFilters(AuditProblemFilter)
export class AuditCenterController {
  constructor(
    private readonly center: AuditCenterService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('sources')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({ summary: 'Fuentes de auditoría con su estado (up|down|disabled) y capacidades' })
  sources() {
    return this.center.sources();
  }

  @Get('config')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({ summary: 'Configuración visible para la UI (enlace a logs, guardian activo)' })
  configView() {
    return this.center.configView();
  }

  @Get('events')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({ summary: 'Eventos de auditoría (cursor, filtros, idioma)' })
  events(
    @Query() query: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: RequestLike,
  ) {
    const q = parseOrBadRequest(eventsQuery, query);
    return this.center.listEvents(q, resolveLang(q.lang, acceptLanguage), canSeeData(req));
  }

  @Get('events/export')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({
    summary: 'CSV de eventos (UTF-8 con BOM; tope AUDIT_CSV_MAX_ROWS, X-Truncated si corta)',
  })
  async exportCsv(
    @Query() query: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: RequestLike,
    @Res() res: Response,
  ): Promise<void> {
    const { limit: _limit, cursor: _cursor, ...filter } = parseOrBadRequest(eventsQuery, query);
    const lang = resolveLang(filter.lang, acceptLanguage);
    const max = this.config.auditCsvMaxRows;
    const { items, truncated } = await this.center.collectEvents(filter, lang, max);
    res.status(200);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader(
      'content-disposition',
      `attachment; filename="audit-events-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.setHeader('cache-control', 'no-store');
    if (truncated) res.setHeader('x-truncated', 'true');
    const rows = items.map((e) =>
      csvRow([
        e.at,
        e.source,
        e.code,
        e.name,
        e.outcome,
        e.actor.provider ? `${e.actor.provider}:${e.actor.id}` : e.actor.id,
        e.module,
        e.resource.type,
        e.resource.id,
        e.traceId,
        e.ip,
      ]),
    );
    res.send('﻿' + csvRow(CSV_HEADER) + rows.join(''));
    const session = req.session;
    if (session) {
      await this.audit.recordOwn({
        actor: { userId: session.userId, provider: session.provider },
        action: 'audit.export',
        code: 'AUDIT_EXPORTED',
        resource: { type: 'audit-events' },
        outcome: 'success',
        metadata: {
          rows: items.length,
          truncated,
          filter: JSON.parse(JSON.stringify(filter)) as Record<string, unknown>,
        },
        occurredAt: new Date(),
      });
    }
  }

  @Get('events/:source/:id')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({ summary: 'Detalle de un evento con los cambios de datos de su traza' })
  event(
    @Param() params: { source: string; id: string },
    @Query() query: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: RequestLike,
  ) {
    const { lang } = parseOrBadRequest(langQuery, query);
    return this.center.getEvent(
      params.source,
      params.id,
      resolveLang(lang, acceptLanguage),
      canSeeData(req),
    );
  }

  @Get('data-changes')
  @RequirePermissions(DATA_PERMISSION)
  @ApiOperation({ summary: 'Cambios de datos (antes/después) con filtros y cursor' })
  dataChanges(@Query() query: unknown) {
    return this.center.listDataChanges(parseOrBadRequest(dataChangesQuery, query));
  }

  @Get('records/:source/:table/:recordId/history')
  @RequirePermissions(DATA_PERMISSION)
  @ApiOperation({ summary: 'Historial de un registro con resumen y colaboradores' })
  history(
    @Param('source') source: string,
    @Param('table') table: string,
    @Param('recordId') recordId: string,
    @Query() query: unknown,
  ) {
    return this.center.history({ source, table, recordId }, parseOrBadRequest(historyQuery, query));
  }

  @Get('records/:source/:table/:recordId/compare')
  @RequirePermissions(DATA_PERMISSION)
  @ApiOperation({ summary: 'Compara dos versiones de un registro (estado reconstruido)' })
  compare(
    @Param('source') source: string,
    @Param('table') table: string,
    @Param('recordId') recordId: string,
    @Query() query: unknown,
  ) {
    const { from, to } = parseOrBadRequest(compareQuery, query);
    return this.center.compare({ source, table, recordId }, { from, to });
  }

  @Get('traces/:traceId')
  @RequirePermissions('admin:audit.read')
  @ApiOperation({
    summary: 'Línea de tiempo de una traza: eventos, cambios de datos y enlace a logs',
  })
  trace(
    @Param('traceId') traceId: string,
    @Query() query: unknown,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: RequestLike,
  ) {
    const { lang } = parseOrBadRequest(langQuery, query);
    return this.center.trace(traceId, resolveLang(lang, acceptLanguage), canSeeData(req));
  }

  @Post('verify')
  @RequirePermissions('admin:audit.verify')
  @Audit('audit.verify', 'audit', 'AUDIT_VERIFIED')
  @ApiOperation({
    summary: 'Verifica la integridad de las fuentes (cadena hash) y delega en cada una',
  })
  verify(@Body() body: unknown) {
    return this.center.verify(parseOrBadRequest(verifyBody, body));
  }
}
