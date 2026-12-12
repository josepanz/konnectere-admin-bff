import { applyDecorators, UseGuards } from '@nestjs/common';
import { ApiCookieAuth } from '@nestjs/swagger';
import { CsrfGuard, PermissionsGuard, SessionGuard } from '@konnectere/bff-kit';

/** Sesión (cookie `knx_sid`) + CSRF en métodos no seguros + `@RequirePermissions` del handler. */
export const UserAuth = (): ClassDecorator & MethodDecorator =>
  applyDecorators(UseGuards(SessionGuard, CsrfGuard, PermissionsGuard), ApiCookieAuth('knx_sid'));
