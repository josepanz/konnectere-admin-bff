import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import type { Params } from 'nestjs-pino';
import {
  activeTraceContext,
  traceLogFields,
  type RedisLike,
  type SessionModuleOptions,
} from '@konnectere/bff-kit';
import type { AppConfig } from './config/app-config.js';
import { HttpJson } from './identity/http-json.js';
import type { IdentityAdminPort } from './identity/identity.port.js';
import { KeycloakAdapter } from './identity/keycloak.adapter.js';
import { KonnectereAuthAdapter } from './identity/konnectere-auth.adapter.js';

const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

function requestIdOf(req: IncomingMessage): string {
  const incoming = req.headers['x-request-id'];
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  // Con OpenTelemetry activo el id por defecto es el traceId del span (igual que RequestIdMiddleware).
  const id =
    value && REQUEST_ID.test(value) ? value : (activeTraceContext()?.traceId ?? randomUUID());
  req.headers['x-request-id'] = id;
  return id;
}

/** Opciones de pino: redacta credenciales y propaga `X-Request-Id`. */
export function pinoHttpOptions(config: AppConfig): NonNullable<Params['pinoHttp']> {
  return {
    level: config.logLevel,
    // traceId/spanId en cada línea dentro de un request trazado (OpenTelemetry activo); {} si no.
    mixin: () => traceLogFields(),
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
    genReqId: requestIdOf,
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
  };
}

export function sessionModuleOptions(config: AppConfig, redis?: RedisLike): SessionModuleOptions {
  const session = config.session;
  if (session.strategy === 'jwt') {
    return {
      strategy: 'jwt',
      serviceKeys: config.serviceKeys,
      cookies: config.cookies,
      origins: config.origins,
      jwt: {
        keys: session.jwtKeys,
        ...(session.jwtActiveKid ? { activeKid: session.jwtActiveKid } : {}),
        ...(session.jwtMaxBytes ? { maxBytes: session.jwtMaxBytes } : {}),
      },
    };
  }
  return {
    strategy: 'redis',
    serviceKeys: config.serviceKeys,
    cookies: config.cookies,
    origins: config.origins,
    ...(redis ? { redis } : { redisUrl: session.redisUrl as string }),
  };
}

export function throttlerOptions(config: AppConfig): ThrottlerModuleOptions {
  return [{ name: 'default', ttl: config.rateLimit.ttlMs, limit: config.rateLimit.max }];
}

/** Adaptador de identidad según `IDENTITY_ADMIN_ADAPTER`. */
export function identityAdapterFactory(config: AppConfig) {
  return (fetchFn: typeof fetch): IdentityAdminPort => {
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
  };
}
