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
  ProblemDetailsFilter,
  RequestIdMiddleware,
  SessionModule,
  type RedisLike,
} from '@konnectere/bff-kit';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { LoggerModule } from 'nestjs-pino';
import { AuditController, InternalAuditController } from './audit/audit.controller.js';
import { AuditInterceptor } from './audit/audit.interceptor.js';
import { AuditRepository } from './audit/audit.repository.js';
import { AuditService } from './audit/audit.service.js';
import { PrismaAuditRepository } from './audit/prisma-audit.repository.js';
import { APP_CONFIG, type AppConfig, loadConfig } from './config/app-config.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';
import { HealthController } from './health/health.controller.js';
import { HttpJson } from './identity/http-json.js';
import {
  CapabilitiesController,
  PermissionsController,
  RolesController,
  UsersController,
} from './identity/identity.controllers.js';
import { IdentityAdminPort } from './identity/identity.port.js';
import { KeycloakAdapter } from './identity/keycloak.adapter.js';
import { KonnectereAuthAdapter } from './identity/konnectere-auth.adapter.js';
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
const PRISMA_CLIENT = Symbol('PRISMA_CLIENT');
const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions = {}): DynamicModule {
    const config: AppConfig = loadConfig(options.env ?? process.env);
    const session = config.session;
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.logLevel,
            redact: {
              paths: [
                'req.headers.cookie',
                'req.headers.authorization',
                'req.headers["x-api-key"]',
                'req.headers["x-csrf-token"]',
                'res.headers["set-cookie"]',
                '*.password',
                '*.token',
                '*.apiKey',
                '*.clientSecret',
              ],
              censor: '[redacted]',
            },
            genReqId: (req: IncomingMessage) => {
              const incoming = req.headers['x-request-id'];
              const value = Array.isArray(incoming) ? incoming[0] : incoming;
              const id = value && REQUEST_ID.test(value) ? value : randomUUID();
              req.headers['x-request-id'] = id;
              return id;
            },
            customProps: (req: IncomingMessage) => ({ requestId: req.headers['x-request-id'] }),
            serializers: {
              req: (req: { id: string; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: req.url.split('?')[0],
              }),
            },
            ...(config.nodeEnv === 'development'
              ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
              : {}),
          },
        }),
        SessionModule.forRoot(
          session.strategy === 'jwt'
            ? {
                strategy: 'jwt',
                serviceKeys: config.serviceKeys,
                jwt: {
                  keys: session.jwtKeys,
                  ...(session.jwtActiveKid ? { activeKid: session.jwtActiveKid } : {}),
                  ...(session.jwtMaxBytes ? { maxBytes: session.jwtMaxBytes } : {}),
                },
              }
            : {
                strategy: 'redis',
                serviceKeys: config.serviceKeys,
                ...(options.redis
                  ? { redis: options.redis }
                  : { redisUrl: session.redisUrl as string }),
              },
        ),
        ThrottlerModule.forRoot([
          { name: 'default', ttl: config.rateLimit.ttlMs, limit: config.rateLimit.max },
        ]),
        TerminusModule.forRoot({ errorLogStyle: 'json' }),
      ],
      controllers: [
        CapabilitiesController,
        UsersController,
        RolesController,
        PermissionsController,
        AuditController,
        InternalAuditController,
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
        {
          provide: PRISMA_CLIENT,
          useFactory: () => new PrismaService(config.databaseUrl),
        },
        {
          provide: AuditRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaAuditRepository(client),
        },
        {
          provide: SettingsRepository,
          inject: [PRISMA_CLIENT],
          useFactory: (client: PrismaClient) => new PrismaSettingsRepository(client),
        },
        {
          provide: IdentityAdminPort,
          inject: [IDENTITY_FETCH],
          useFactory: (fetchFn: typeof fetch): IdentityAdminPort => {
            const { identity } = config;
            if (identity.adapter === 'keycloak' && identity.keycloak) {
              return new KeycloakAdapter({
                ...identity.keycloak,
                timeoutMs: identity.timeoutMs,
                retries: identity.retries,
                fetch: fetchFn,
              });
            }
            const auth = identity.auth as { baseUrl: string; apiKey: string };
            return new KonnectereAuthAdapter(
              new HttpJson({
                fetch: fetchFn,
                timeoutMs: identity.timeoutMs,
                retries: identity.retries,
                service: 'konnectere-auth-bff',
              }),
              auth.baseUrl,
              auth.apiKey,
            );
          },
        },
        AuditService,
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
