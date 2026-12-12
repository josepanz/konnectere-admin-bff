import { NotImplementedException, UnprocessableEntityException } from '@nestjs/common';
import { isPermission } from '@konnectere/contracts';
import type { Page } from '../common/pagination.js';
import { HttpJson, type FetchLike } from './http-json.js';
import {
  type Capabilities,
  type CreateUserInput,
  IdentityAdminPort,
  type Permission,
  type Role,
  type RoleRef,
  type UpdateUserInput,
  type UserCreated,
  type UserDetail,
  type UserEvent,
  type UserListQuery,
  type UserSummary,
  capabilitiesOf,
} from './identity.port.js';

export interface KeycloakAdapterOptions {
  baseUrl: string;
  realm: string;
  clientId: string;
  clientSecret: string;
  /** Clientes cuyos client roles son los permisos `modulo:recurso.accion`. */
  permissionClients: string[];
  timeoutMs: number;
  retries: number;
  fetch: FetchLike;
  now?: () => number;
}

interface KcUser {
  id: string;
  username?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled?: boolean;
  createdTimestamp?: number;
}

interface KcRole {
  id: string;
  name: string;
  description?: string;
  composite?: boolean;
  clientRole?: boolean;
  containerId?: string;
}

interface KcEvent {
  time: number;
  type: string;
  clientId?: string;
  ipAddress?: string;
}

const iso = (ms: number | undefined): string | null =>
  ms === undefined ? null : new Date(ms).toISOString();

const displayName = (u: KcUser): string | null => {
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return name || null;
};

const notSupported = (what: string, why: string): NotImplementedException =>
  new NotImplementedException(`${what} no está soportado por el adaptador keycloak: ${why}`);

/**
 * Adaptador contra Keycloak Admin REST (client_credentials). Mapeo:
 * - usuario = usuario del realm; rol = rol de realm; permiso = client role `modulo:recurso.accion` de los clientes
 *   configurados; rol -> permisos = roles compuestos; usuario -> roles = role mappings de realm.
 * - No soportado (501): bloqueo por intentos fuera de brute-force, revocar sesiones sin contar, métricas de usuarios por rol.
 */
export class KeycloakAdapter extends IdentityAdminPort {
  readonly name = 'keycloak';
  private readonly http: HttpJson;
  private readonly admin: string;
  private token?: { value: string; expiresAt: number };
  private clientIds?: Map<string, string>;

  constructor(private readonly options: KeycloakAdapterOptions) {
    super();
    this.http = new HttpJson({
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
      service: 'Keycloak',
    });
    this.admin = `${options.baseUrl}/admin/realms/${encodeURIComponent(options.realm)}`;
  }

  capabilities(): Capabilities {
    return capabilitiesOf(this.name);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 10_000 > this.now()) return this.token.value;
    const response = await this.http.request<{ access_token: string; expires_in: number }>(
      'POST',
      `${this.options.baseUrl}/realms/${encodeURIComponent(this.options.realm)}/protocol/openid-connect/token`,
      {
        rawBody: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.options.clientId,
          client_secret: this.options.clientSecret,
        }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      },
    );
    this.token = {
      value: response.access_token,
      expiresAt: this.now() + response.expires_in * 1000,
    };
    return this.token.value;
  }

  private async call<T>(
    method: string,
    path: string,
    opts: {
      body?: unknown;
      query?: Record<string, string | number | boolean | undefined>;
      raw?: boolean;
    } = {},
  ): Promise<T> {
    const token = await this.accessToken();
    return this.http.request<T>(method, `${this.admin}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      ...opts,
    });
  }

  // ------------------------------------------------------------------ usuarios

  private summary(u: KcUser, roles: RoleRef[] = []): UserSummary {
    return {
      id: u.id,
      email: u.email ?? null,
      username: u.username ?? null,
      displayName: displayName(u),
      status: u.enabled === false ? 'DISABLED' : 'ACTIVE',
      lockedUntil: null,
      createdAt: iso(u.createdTimestamp),
      providers: ['keycloak'],
      roles,
    };
  }

  async listUsers(query: UserListQuery): Promise<Page<UserSummary>> {
    const offset = query.cursor ? Number.parseInt(query.cursor, 10) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new UnprocessableEntityException('cursor inválido');
    }
    const rows = await this.call<KcUser[]>('GET', '/users', {
      query: {
        ...(query.q ? { search: query.q } : {}),
        ...(query.status ? { enabled: query.status === 'ACTIVE' } : {}),
        first: offset,
        max: query.limit + 1,
        briefRepresentation: true,
      },
    });
    const items = rows.slice(0, query.limit).map((u) => this.summary(u));
    return {
      items,
      nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
    };
  }

  private async realmRoles(userId: string): Promise<KcRole[]> {
    return this.call<KcRole[]>('GET', `/users/${userId}/role-mappings/realm`);
  }

  async getUser(id: string): Promise<UserDetail> {
    const [user, roles, federated, credentials] = await Promise.all([
      this.call<KcUser>('GET', `/users/${id}`),
      this.realmRoles(id),
      this.call<{ identityProvider: string; userId: string; userName: string }[]>(
        'GET',
        `/users/${id}/federated-identity`,
      ),
      this.call<unknown[]>('GET', `/users/${id}/credentials`),
    ]);
    const permissions = new Set<string>();
    for (const role of roles) {
      for (const child of await this.composites(role.id)) {
        if (isPermission(child.name)) permissions.add(child.name);
      }
    }
    return {
      ...this.summary(
        user,
        roles.map((r) => ({ id: r.id, name: r.name })),
      ),
      avatarUrl: null,
      failedAttempts: null,
      hasPassword: credentials.length > 0,
      identities: [
        {
          id: 'keycloak',
          provider: 'keycloak',
          subject: user.id,
          email: user.email ?? null,
          createdAt: iso(user.createdTimestamp),
        },
        ...federated.map((f) => ({
          id: f.identityProvider,
          provider: f.identityProvider,
          subject: f.userId,
          email: null,
          createdAt: null,
        })),
      ],
      permissions: [...permissions].sort(),
    };
  }

  async createUser(input: CreateUserInput): Promise<UserCreated> {
    const username = input.username ?? input.email;
    if (!username) throw new UnprocessableEntityException('se requiere username o email');
    const [firstName, ...rest] = (input.displayName ?? '').split(' ');
    const response = await this.call<Response>('POST', '/users', {
      raw: true,
      body: {
        username,
        enabled: true,
        ...(input.email ? { email: input.email } : {}),
        ...(firstName ? { firstName } : {}),
        ...(rest.length > 0 ? { lastName: rest.join(' ') } : {}),
        ...(input.password
          ? { credentials: [{ type: 'password', value: input.password, temporary: true }] }
          : {}),
      },
    });
    const id = response.headers.get('location')?.split('/').pop();
    if (!id) throw new UnprocessableEntityException('Keycloak no devolvió el id del usuario');
    for (const roleId of input.roleIds) await this.assignRole(id, roleId);
    let invitation: UserCreated['invitation'] = null;
    if (input.invite) {
      await this.call('PUT', `/users/${id}/execute-actions-email`, { body: ['UPDATE_PASSWORD'] });
      invitation = { sent: true, expiresAt: null };
    }
    return { user: await this.getUser(id), invitation };
  }

  async updateUser(id: string, patch: UpdateUserInput): Promise<UserDetail> {
    const current = await this.call<KcUser>('GET', `/users/${id}`);
    const [firstName, ...rest] = (patch.displayName ?? '').split(' ');
    await this.call('PUT', `/users/${id}`, {
      body: {
        ...current,
        ...(patch.email !== undefined ? { email: patch.email ?? '' } : {}),
        ...(patch.username ? { username: patch.username } : {}),
        ...(patch.displayName !== undefined
          ? { firstName: firstName ?? '', lastName: rest.join(' ') }
          : {}),
      },
    });
    return this.getUser(id);
  }

  private async setEnabled(id: string, enabled: boolean): Promise<void> {
    const current = await this.call<KcUser>('GET', `/users/${id}`);
    await this.call('PUT', `/users/${id}`, { body: { ...current, enabled } });
  }

  async disableUser(id: string): Promise<{ sessionsRevoked: number | null }> {
    await this.setEnabled(id, false);
    await this.call('POST', `/users/${id}/logout`, { body: {} });
    return { sessionsRevoked: null };
  }

  enableUser(id: string): Promise<void> {
    return this.setEnabled(id, true);
  }

  async unlockUser(id: string): Promise<void> {
    await this.call('GET', `/users/${id}`);
    await this.call('DELETE', `/attack-detection/brute-force/users/${id}`);
  }

  async forceReset(
    id: string,
    revokeSessions: boolean,
  ): Promise<{ expiresAt: string | null; sessionsRevoked: number | null }> {
    const user = await this.call<KcUser>('GET', `/users/${id}`);
    if (!user.email) throw new UnprocessableEntityException('El usuario no tiene email');
    await this.call('PUT', `/users/${id}/execute-actions-email`, { body: ['UPDATE_PASSWORD'] });
    if (revokeSessions) await this.call('POST', `/users/${id}/logout`, { body: {} });
    return { expiresAt: null, sessionsRevoked: null };
  }

  async revokeSessions(id: string): Promise<{ revoked: number | null }> {
    await this.call('POST', `/users/${id}/logout`, { body: {} });
    return { revoked: null };
  }

  async deleteIdentity(userId: string, identityId: string): Promise<void> {
    if (identityId === 'keycloak') {
      throw notSupported(
        'Desvincular la identidad nativa',
        'es la cuenta del propio usuario en el realm',
      );
    }
    await this.call(
      'DELETE',
      `/users/${userId}/federated-identity/${encodeURIComponent(identityId)}`,
    );
  }

  private async roleRep(id: string): Promise<KcRole> {
    return this.call<KcRole>('GET', `/roles-by-id/${id}`);
  }

  async assignRole(userId: string, roleId: string): Promise<void> {
    const role = await this.roleRep(roleId);
    if (role.clientRole) throw new UnprocessableEntityException('Sólo se asignan roles de realm');
    await this.call('POST', `/users/${userId}/role-mappings/realm`, { body: [role] });
  }

  async removeRole(userId: string, roleId: string): Promise<void> {
    const role = await this.roleRep(roleId);
    await this.call('DELETE', `/users/${userId}/role-mappings/realm`, { body: [role] });
  }

  async listUserEvents(
    userId: string,
    query: { limit: number; cursor?: string | undefined },
  ): Promise<Page<UserEvent>> {
    const offset = query.cursor ? Number.parseInt(query.cursor, 10) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new UnprocessableEntityException('cursor inválido');
    }
    const rows = await this.call<KcEvent[]>('GET', '/events', {
      query: { user: userId, first: offset, max: query.limit + 1 },
    });
    return {
      items: rows.slice(0, query.limit).map((e, index) => ({
        id: `${userId}:${offset + index}`,
        type: e.type,
        provider: 'keycloak',
        method: 'oidc',
        ip: e.ipAddress ?? null,
        userAgent: null,
        createdAt: new Date(e.time).toISOString(),
      })),
      nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
    };
  }

  // --------------------------------------------------------------------- roles

  private async composites(roleId: string): Promise<KcRole[]> {
    return this.call<KcRole[]>('GET', `/roles-by-id/${roleId}/composites`);
  }

  private permission(role: KcRole): Permission {
    return { id: role.id, name: role.name, description: role.description ?? null, createdAt: null };
  }

  private async toRole(role: KcRole): Promise<Role> {
    const children = role.composite ? await this.composites(role.id) : [];
    return {
      id: role.id,
      name: role.name,
      description: role.description ?? null,
      createdAt: null,
      userCount: null,
      permissions: children.filter((c) => isPermission(c.name)).map((c) => this.permission(c)),
    };
  }

  async listRoles(): Promise<Role[]> {
    const roles = await this.call<KcRole[]>('GET', '/roles', {
      query: { briefRepresentation: false },
    });
    const visible = roles.filter(
      (r) =>
        !r.name.startsWith('default-roles-') &&
        !['offline_access', 'uma_authorization'].includes(r.name),
    );
    return Promise.all(visible.map((r) => this.toRole(r)));
  }

  async getRole(id: string): Promise<Role> {
    const role = await this.roleRep(id);
    if (role.clientRole) throw new UnprocessableEntityException('No es un rol de realm');
    return this.toRole(role);
  }

  async createRole(input: {
    name: string;
    description?: string | undefined;
    permissionIds: string[];
  }): Promise<Role> {
    await this.call('POST', '/roles', {
      body: { name: input.name, ...(input.description ? { description: input.description } : {}) },
    });
    const created = await this.call<KcRole>('GET', `/roles/${encodeURIComponent(input.name)}`);
    if (input.permissionIds.length > 0)
      return this.setRolePermissions(created.id, input.permissionIds);
    return this.toRole(created);
  }

  async updateRole(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<Role> {
    const current = await this.roleRep(id);
    await this.call('PUT', `/roles-by-id/${id}`, {
      body: {
        ...current,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description ?? '' } : {}),
      },
    });
    return this.toRole(await this.roleRep(id));
  }

  async deleteRole(id: string): Promise<void> {
    await this.call('DELETE', `/roles-by-id/${id}`);
  }

  async setRolePermissions(id: string, permissionIds: string[]): Promise<Role> {
    const role = await this.roleRep(id);
    const current = (await this.composites(id)).filter((c) => isPermission(c.name));
    const wanted = new Set(permissionIds);
    const toRemove = current.filter((c) => !wanted.has(c.id));
    const have = new Set(current.map((c) => c.id));
    const toAdd = await Promise.all(
      permissionIds.filter((p) => !have.has(p)).map((p) => this.roleRep(p)),
    );
    if (toAdd.length > 0) await this.call('POST', `/roles-by-id/${id}/composites`, { body: toAdd });
    if (toRemove.length > 0) {
      await this.call('DELETE', `/roles-by-id/${id}/composites`, { body: toRemove });
    }
    return this.toRole({ ...role, composite: true });
  }

  // ------------------------------------------------------------------ permisos

  private async clientUuid(clientId: string): Promise<string> {
    if (!this.clientIds) {
      this.clientIds = new Map();
      for (const name of this.options.permissionClients) {
        const found = await this.call<{ id: string; clientId: string }[]>('GET', '/clients', {
          query: { clientId: name },
        });
        const match = found.find((c) => c.clientId === name);
        if (match) this.clientIds.set(name, match.id);
      }
    }
    const uuid = this.clientIds.get(clientId);
    if (!uuid) {
      throw new UnprocessableEntityException(
        `El cliente "${clientId}" no está en KEYCLOAK_PERMISSION_CLIENTS o no existe en el realm`,
      );
    }
    return uuid;
  }

  async listPermissions(): Promise<Permission[]> {
    const all: Permission[] = [];
    for (const client of this.options.permissionClients) {
      const uuid = await this.clientUuid(client).catch(() => undefined);
      if (!uuid) continue;
      const roles = await this.call<KcRole[]>('GET', `/clients/${uuid}/roles`);
      all.push(...roles.filter((r) => isPermission(r.name)).map((r) => this.permission(r)));
    }
    return all.sort((a, b) => a.name.localeCompare(b.name));
  }

  async createPermission(input: {
    name: string;
    description?: string | undefined;
  }): Promise<Permission> {
    // El módulo del permiso (`crm:...`) es el clientId que lo contiene.
    const uuid = await this.clientUuid(input.name.split(':')[0] as string);
    await this.call('POST', `/clients/${uuid}/roles`, {
      body: { name: input.name, ...(input.description ? { description: input.description } : {}) },
    });
    return this.permission(
      await this.call<KcRole>('GET', `/clients/${uuid}/roles/${encodeURIComponent(input.name)}`),
    );
  }

  async updatePermission(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<Permission> {
    const current = await this.roleRep(id);
    await this.call('PUT', `/roles-by-id/${id}`, {
      body: {
        ...current,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description ?? '' } : {}),
      },
    });
    return this.permission(await this.roleRep(id));
  }

  async deletePermission(id: string): Promise<void> {
    await this.call('DELETE', `/roles-by-id/${id}`);
  }
}
