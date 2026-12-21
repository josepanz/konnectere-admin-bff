import {
  type DynamicModule,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  AUDIT_EVENT_SINK,
  DataAuditModule,
  ProblemDetailsFilter,
  RequestIdMiddleware,
  SessionModule,
  auditPrisma,
  TelemetryModule,
  type RedisLike,
} from '@konnectere/bff-kit';
import { LoggerModule } from 'nestjs-pino';
import {
  identityAdapterFactory,
  pinoHttpOptions,
  sessionModuleOptions,
  throttlerOptions,
} from './app.module-options.js';
import { AuditCenterController } from './audit/audit-center.controller.js';
import { AuditCenterService } from './audit/audit-center.service.js';
import { AuditIngestService } from './audit/audit-ingest.service.js';
import {
  AuditController,
  InternalAuditController,
  InternalDataChangesController,
} from './audit/audit.controller.js';
import { DataChangeRepository } from './audit/data-change.repository.js';
import { PrismaDataChangeRepository } from './audit/prisma-data-change.repository.js';
import { AuditSourceRegistry } from './audit/sources/audit-source.registry.js';
import { AUDIT_FETCH } from './audit/sources/http.js';
import { AuditRetentionService } from './audit/audit-retention.service.js';
import { AuditInterceptor } from './audit/audit.interceptor.js';
import { AuditRepository } from './audit/audit.repository.js';
import { AuditService } from './audit/audit.service.js';
import { PrismaAuditRepository } from './audit/prisma-audit.repository.js';
import { APP_CONFIG, type AppConfig, loadConfig } from './config/app-config.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { PRISMA_CLIENT, PRISMA_RAW } from './prisma.tokens.js';
import { DataAuditAnchorJob } from './audit/data-audit/anchor.service.js';
import { SelfDataRelay } from './audit/data-audit/self-relay.service.js';
import { SelfAuditEventSink } from './audit/data-audit/self-event-sink.js';
import { PrismaService } from './prisma.service.js';
import { HealthController } from './health/health.controller.js';
import {
  CapabilitiesController,
  PermissionsController,
  RolesController,
  UsersController,
} from './identity/identity.controllers.js';
import { IdentityAdminPort } from './identity/identity.port.js';
import { PrismaSettingsRepository } from './settings/prisma-settings.repository.js';
import { InternalSettingsController, SettingsController } from './settings/settings.controller.js';
import { SettingsRepository } from './settings/settings.repository.js';
import { SettingsService } from './settings/settings.service.js';
import { SystemController } from './system/system.controller.js';
import { SYSTEM_FETCH, SystemService } from './system/system.service.js';

export interface AppModuleOptions {
  env?: Record<string, string | undefined>;
  /** Cliente Redis ya creado (tests); si falta se crea desde `REDIS_URL`. */
  redis?: RedisLike;
}

export const IDENTITY_FETCH = Symbol('IDENTITY_FETCH');

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions = {}): DynamicModule {
    const config: AppConfig = loadConfig(options.env ?? process.env);
    const prisma = new PrismaService(config.databaseUrl);
    return {
      module: AppModule,
      imports: [
        // OpenTelemetry opcional (OTEL_ENABLED): lee el env de la app, no process.env (modo allinone).
        TelemetryModule.forRoot({ env: options.env ?? process.env, serviceName: 'admin-bff' }),
        LoggerModule.forRoot({ pinoHttp: pinoHttpOptions(config) }),
        SessionModule.forRoot(sessionModuleOptions(config, options.redis)),
        ThrottlerModule.forRoot(throttlerOptions(config)),
        TerminusModule.forRoot({ errorLogStyle: 'json' }),
        // Auditoría de datos de las tablas propias: contexto por request, `/internal/data-audit/*` y verify.
        // El relay y el destino de eventos son propios (misma base): ver SelfDataRelay y SelfAuditEventSink.
        DataAuditModule.forRoot({ config: config.dataAudit, client: prisma }),
      ],
      controllers: [
        CapabilitiesController,
        UsersController,
        RolesController,
        PermissionsController,
        AuditController,
        AuditCenterController,
        InternalAuditController,
        InternalDataChangesController,
        SettingsController,
        InternalSettingsController,
        SystemController,
        HealthController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
        { provide: IDENTITY_FETCH, useValue: globalThis.fetch.bind(globalThis) },
        { provide: SYSTEM_FETCH, useValue: globalThis.fetch.bind(globalThis) },
        { provide: AUDIT_FETCH, useValue: globalThis.fetch.bind(globalThis) },
        { provide: PRISMA_RAW, useValue: prisma },
        {
          provide: PRISMA_CLIENT,
          inject: [PRISMA_RAW],
          useFactory: (raw: PrismaService) => auditPrisma(raw),
        },
        // Sustituye al destino por defecto del módulo (no-op): los eventos de bff-kit van directo a la cadena central.
        { provide: AUDIT_EVENT_SINK, useClass: SelfAuditEventSink },
        {
          provide: AuditRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaAuditRepository(client),
        },
        {
          provide: DataChangeRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaDataChangeRepository(client),
        },
        {
          provide: SettingsRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaSettingsRepository(client),
        },
        {
          provide: IdentityAdminPort,
          inject: [IDENTITY_FETCH],
          useFactory: identityAdapterFactory(config),
        },
        AuditService,
        AuditSourceRegistry,
        AuditCenterService,
        AuditIngestService,
        ...(config.dataAudit.enabled ? [SelfDataRelay] : []),
        DataAuditAnchorJob,
        AuditRetentionService,
        SettingsService,
        SystemService,
      ],
      exports: [],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
