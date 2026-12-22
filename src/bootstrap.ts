import type { INestApplication, LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { cookieNames, serviceVersionMiddleware } from '@konnectere/bff-kit';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { SESSION_SECURITY_SCHEME } from './common/user-auth.js';
import { APP_CONFIG, type AppConfig } from './config/app-config.js';

export const GLOBAL_PREFIX = 'api/admin/v1';

/** Configuración común a `main.ts` y a los tests e2e. */
export interface ConfigureAppOptions {
  /** Prefijo global; por defecto `GLOBAL_PREFIX`. Lo cambia el host que monta varios BFF en un proceso. */
  prefix?: string;
  /** Logger alternativo; por defecto el logger pino de la app. */
  logger?: LoggerService;
}

export function configureApp(
  app: NestExpressApplication,
  version: string,
  options: ConfigureAppOptions = {},
): void {
  const prefix = options.prefix ?? GLOBAL_PREFIX;
  const config = app.get<AppConfig>(APP_CONFIG);
  app.useLogger(options.logger ?? app.get(Logger));
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  // El relay de cambios de datos envía lotes que superan el límite por defecto (100 KB).
  app.useBodyParser('json', { limit: `${config.ingestMaxBodyKb}kb` });
  app.use(helmet());
  app.use(serviceVersionMiddleware(version));
  app.setGlobalPrefix(prefix);
  // CORS cerrado a propósito: el shell se sirve del mismo origen vía ingress (en dev, proxy de Vite).
  app.enableShutdownHooks();
  if (config.swaggerEnabled)
    setupSwagger(app, version, prefix, cookieNames(config.cookies).session);
}

function setupSwagger(
  app: INestApplication,
  version: string,
  prefix: string,
  sessionCookie: string,
): void {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('konnectere-admin-bff')
      .setDescription(
        'BFF de administración: usuarios, roles, permisos, auditoría central y configuración',
      )
      .setVersion(version)
      .addCookieAuth(sessionCookie, { type: 'apiKey' }, SESSION_SECURITY_SCHEME)
      .addApiKey({ type: 'apiKey', name: 'X-Api-Key', in: 'header' }, 'api-key')
      .build(),
  );
  SwaggerModule.setup(`${prefix}/docs`, app, document);
}
