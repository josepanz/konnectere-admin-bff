import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  CurrentSession,
  RequirePermissions,
  ServiceAuthGuard,
  type StoredSession,
} from '@konnectere/bff-kit';
import { z } from 'zod';
import { Audit } from '../audit/audit.interceptor.js';
import { parseOrBadRequest } from '../common/zod.js';
import { UserAuth } from '../common/user-auth.js';
import { SettingsService } from './settings.service.js';

const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.uuid().optional(),
});
const putBody = z.object({ value: z.unknown() });

@ApiTags('settings')
@Controller('settings')
@UserAuth()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermissions('admin:settings.read')
  @ApiOperation({ summary: 'Settings del sistema con valor vigente, default y metadatos de tipo' })
  async list() {
    return { items: await this.settings.list() };
  }

  @Get(':key')
  @RequirePermissions('admin:settings.read')
  get(@Param('key') key: string) {
    return this.settings.get(key);
  }

  @Put(':key')
  @RequirePermissions('admin:settings.write')
  @Audit('settings.update', 'setting')
  @ApiOperation({ summary: 'Fija el valor (validado con el esquema tipado de la clave)' })
  put(
    @Param('key') key: string,
    @Body() body: unknown,
    @CurrentSession() session: StoredSession,
    @Headers('x-request-id') requestId?: string,
  ) {
    return this.settings.set(
      key,
      parseOrBadRequest(putBody, body).value,
      session.userId,
      requestId,
    );
  }

  @Delete(':key')
  @HttpCode(200)
  @RequirePermissions('admin:settings.write')
  @Audit('settings.reset', 'setting')
  @ApiOperation({ summary: 'Vuelve al valor por defecto' })
  reset(
    @Param('key') key: string,
    @CurrentSession() session: StoredSession,
    @Headers('x-request-id') requestId?: string,
  ) {
    return this.settings.reset(key, session.userId, requestId);
  }

  @Get(':key/history')
  @RequirePermissions('admin:settings.read')
  history(@Param('key') key: string, @Query() query: unknown) {
    const q = parseOrBadRequest(historyQuery, query);
    return this.settings.history(key, q.limit, q.cursor);
  }
}

/** Valores efectivos para otros servicios (M2M). */
@ApiTags('internal')
@Controller('internal/settings')
@UseGuards(ServiceAuthGuard)
@SkipThrottle()
@ApiSecurity('api-key')
export class InternalSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Mapa clave -> valor efectivo de los settings' })
  async effective() {
    return { settings: await this.settings.effective() };
  }
}
