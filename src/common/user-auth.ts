import { applyDecorators, UseGuards } from '@nestjs/common';
import { ApiCookieAuth } from '@nestjs/swagger';
import { CsrfGuard, PermissionsGuard, SessionGuard } from '@konnectere/bff-kit';

/** Esquema de seguridad de Swagger de la cookie de sesión (su `name` es el nombre real, según `COOKIE_PREFIX`). */
export const SESSION_SECURITY_SCHEME = 'session';

/**
 * Sesión (cookie `<COOKIE_PREFIX>_sid`) + CSRF (origen + double-submit) en métodos no seguros + `@RequirePermissions`
 * del handler.
 */
export const UserAuth = (): ClassDecorator & MethodDecorator =>
  applyDecorators(
    UseGuards(SessionGuard, CsrfGuard, PermissionsGuard),
    ApiCookieAuth(SESSION_SECURITY_SCHEME),
  );
