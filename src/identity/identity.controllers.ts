import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '@konnectere/bff-kit';
import { Audit } from '../audit/audit.interceptor.js';
import { UserAuth } from '../common/user-auth.js';
import { parseOrBadRequest } from '../common/zod.js';
import {
  createPermissionBody,
  createRoleBody,
  createUserBody,
  eventsQuery,
  forceResetBody,
  idParam,
  setRolePermissionsBody,
  updatePermissionBody,
  updateRoleBody,
  updateUserBody,
  userListQuery,
} from './identity.dto.js';
import { IdentityAdminPort } from './identity.port.js';

const id = (value: string) => parseOrBadRequest(idParam, value);

@ApiTags('identity')
@Controller()
@UserAuth()
export class CapabilitiesController {
  constructor(private readonly port: IdentityAdminPort) {}

  @Get('capabilities')
  @RequirePermissions('admin:users.read', 'admin:roles.read', 'admin:permissions.read')
  @ApiOperation({
    summary: 'Adaptador de identidad activo y operaciones soportadas (las demás dan 501)',
  })
  capabilities() {
    return this.port.capabilities();
  }
}

@ApiTags('users')
@Controller('users')
@UserAuth()
export class UsersController {
  constructor(private readonly port: IdentityAdminPort) {}

  @Get()
  @RequirePermissions('admin:users.read')
  @ApiOperation({ summary: 'Lista usuarios (cursor opaco, búsqueda q)' })
  list(@Query() query: unknown) {
    return this.port.listUsers(parseOrBadRequest(userListQuery, query));
  }

  @Get(':id')
  @RequirePermissions('admin:users.read')
  get(@Param('id') userId: string) {
    return this.port.getUser(id(userId));
  }

  @Get(':id/events')
  @RequirePermissions('admin:users.read')
  @ApiOperation({ summary: 'Eventos de autenticación del usuario' })
  events(@Param('id') userId: string, @Query() query: unknown) {
    return this.port.listUserEvents(id(userId), parseOrBadRequest(eventsQuery, query));
  }

  @Post()
  @RequirePermissions('admin:users.write')
  @Audit('users.create', 'user')
  create(@Body() body: unknown) {
    return this.port.createUser(parseOrBadRequest(createUserBody, body));
  }

  @Patch(':id')
  @RequirePermissions('admin:users.write')
  @Audit('users.update', 'user')
  update(@Param('id') userId: string, @Body() body: unknown) {
    return this.port.updateUser(id(userId), parseOrBadRequest(updateUserBody, body));
  }

  @Post(':id/enable')
  @HttpCode(204)
  @RequirePermissions('admin:users.write')
  @Audit('users.enable', 'user')
  enable(@Param('id') userId: string) {
    return this.port.enableUser(id(userId));
  }

  @Post(':id/disable')
  @HttpCode(200)
  @RequirePermissions('admin:users.write')
  @Audit('users.disable', 'user')
  disable(@Param('id') userId: string) {
    return this.port.disableUser(id(userId));
  }

  @Post(':id/unlock')
  @HttpCode(204)
  @RequirePermissions('admin:users.write')
  @Audit('users.unlock', 'user')
  unlock(@Param('id') userId: string) {
    return this.port.unlockUser(id(userId));
  }

  @Post(':id/force-reset')
  @HttpCode(200)
  @RequirePermissions('admin:users.write')
  @Audit('users.force-reset', 'user')
  forceReset(@Param('id') userId: string, @Body() body: unknown) {
    return this.port.forceReset(
      id(userId),
      parseOrBadRequest(forceResetBody, body ?? {}).revokeSessions,
    );
  }

  @Post(':id/sessions/revoke')
  @HttpCode(200)
  @RequirePermissions('admin:users.write')
  @Audit('users.revoke-sessions', 'user')
  @ApiOperation({ summary: 'Revoca sesiones (409 con SESSION_STRATEGY=jwt en auth-bff)' })
  revokeSessions(@Param('id') userId: string) {
    return this.port.revokeSessions(id(userId));
  }

  @Delete(':id/identities/:identityId')
  @HttpCode(204)
  @RequirePermissions('admin:users.write')
  @Audit('users.identity-unlink', 'user')
  deleteIdentity(@Param('id') userId: string, @Param('identityId') identityId: string) {
    return this.port.deleteIdentity(id(userId), id(identityId));
  }

  @Put(':id/roles/:roleId')
  @HttpCode(204)
  @RequirePermissions('admin:users.write')
  @Audit('users.role-assign', 'user')
  assignRole(@Param('id') userId: string, @Param('roleId') roleId: string) {
    return this.port.assignRole(id(userId), id(roleId));
  }

  @Delete(':id/roles/:roleId')
  @HttpCode(204)
  @RequirePermissions('admin:users.write')
  @Audit('users.role-remove', 'user')
  removeRole(@Param('id') userId: string, @Param('roleId') roleId: string) {
    return this.port.removeRole(id(userId), id(roleId));
  }
}

@ApiTags('roles')
@Controller('roles')
@UserAuth()
export class RolesController {
  constructor(private readonly port: IdentityAdminPort) {}

  @Get()
  @RequirePermissions('admin:roles.read')
  async list() {
    return { items: await this.port.listRoles() };
  }

  @Get(':id')
  @RequirePermissions('admin:roles.read')
  get(@Param('id') roleId: string) {
    return this.port.getRole(id(roleId));
  }

  @Post()
  @RequirePermissions('admin:roles.write')
  @Audit('roles.create', 'role')
  create(@Body() body: unknown) {
    return this.port.createRole(parseOrBadRequest(createRoleBody, body));
  }

  @Patch(':id')
  @RequirePermissions('admin:roles.write')
  @Audit('roles.update', 'role')
  update(@Param('id') roleId: string, @Body() body: unknown) {
    return this.port.updateRole(id(roleId), parseOrBadRequest(updateRoleBody, body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('admin:roles.write')
  @Audit('roles.delete', 'role')
  remove(@Param('id') roleId: string) {
    return this.port.deleteRole(id(roleId));
  }

  @Put(':id/permissions')
  @RequirePermissions('admin:roles.write')
  @Audit('roles.permissions-set', 'role')
  @ApiOperation({ summary: 'Reemplaza el conjunto de permisos del rol' })
  setPermissions(@Param('id') roleId: string, @Body() body: unknown) {
    return this.port.setRolePermissions(
      id(roleId),
      parseOrBadRequest(setRolePermissionsBody, body).permissionIds,
    );
  }
}

@ApiTags('permissions')
@Controller('permissions')
@UserAuth()
export class PermissionsController {
  constructor(private readonly port: IdentityAdminPort) {}

  @Get()
  @RequirePermissions('admin:permissions.read')
  async list() {
    return { items: await this.port.listPermissions() };
  }

  @Post()
  @RequirePermissions('admin:permissions.write')
  @Audit('permissions.create', 'permission')
  create(@Body() body: unknown) {
    return this.port.createPermission(parseOrBadRequest(createPermissionBody, body));
  }

  @Patch(':id')
  @RequirePermissions('admin:permissions.write')
  @Audit('permissions.update', 'permission')
  update(@Param('id') permissionId: string, @Body() body: unknown) {
    return this.port.updatePermission(
      id(permissionId),
      parseOrBadRequest(updatePermissionBody, body),
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('admin:permissions.write')
  @Audit('permissions.delete', 'permission')
  remove(@Param('id') permissionId: string) {
    return this.port.deletePermission(id(permissionId));
  }
}
