import type { Page } from '../common/pagination.js';
import { HttpJson } from './http-json.js';
import {
  type Capabilities,
  type CreateUserInput,
  IdentityAdminPort,
  type Permission,
  type Role,
  type UpdateUserInput,
  type UserCreated,
  type UserDetail,
  type UserEvent,
  type UserListQuery,
  type UserSummary,
  capabilitiesOf,
} from './identity.port.js';

interface LoginEventRow {
  id: string;
  subject: string;
  type: string;
  provider: string | null;
  method: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

/**
 * Adaptador por defecto: API interna M2M de `konnectere-auth-bff` (`/internal/*`, header `X-Api-Key`).
 * Los DTOs de auth-bff ya coinciden con los del puerto, así que se reenvían tal cual.
 */
export class KonnectereAuthAdapter extends IdentityAdminPort {
  readonly name = 'konnectere-auth';

  constructor(
    private readonly http: HttpJson,
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {
    super();
  }

  capabilities(): Capabilities {
    return capabilitiesOf(this.name);
  }

  private call<T>(
    method: string,
    path: string,
    opts: { body?: unknown; query?: Record<string, string | number | undefined> } = {},
  ): Promise<T> {
    return this.http.request<T>(method, `${this.baseUrl}${path}`, {
      headers: { 'x-api-key': this.apiKey },
      ...opts,
    });
  }

  listUsers(query: UserListQuery): Promise<Page<UserSummary>> {
    return this.call('GET', '/users', {
      query: { q: query.q, status: query.status, limit: query.limit, cursor: query.cursor },
    });
  }
  getUser(id: string): Promise<UserDetail> {
    return this.call('GET', `/users/${id}`);
  }
  createUser(input: CreateUserInput): Promise<UserCreated> {
    return this.call('POST', '/users', { body: input });
  }
  updateUser(id: string, patch: UpdateUserInput): Promise<UserDetail> {
    return this.call('PATCH', `/users/${id}`, { body: patch });
  }
  disableUser(id: string): Promise<{ sessionsRevoked: number | null }> {
    return this.call('POST', `/users/${id}/disable`, { body: {} });
  }
  async enableUser(id: string): Promise<void> {
    await this.call('POST', `/users/${id}/enable`, { body: {} });
  }
  async unlockUser(id: string): Promise<void> {
    await this.call('POST', `/users/${id}/unlock`, { body: {} });
  }
  forceReset(id: string, revokeSessions: boolean) {
    return this.call<{ expiresAt: string | null; sessionsRevoked: number | null }>(
      'POST',
      `/users/${id}/force-reset`,
      { body: { revokeSessions } },
    );
  }
  revokeSessions(id: string): Promise<{ revoked: number | null }> {
    return this.call('POST', `/users/${id}/sessions/revoke`, { body: {} });
  }
  async deleteIdentity(userId: string, identityId: string): Promise<void> {
    await this.call('DELETE', `/users/${userId}/identities/${identityId}`);
  }
  async assignRole(userId: string, roleId: string): Promise<void> {
    await this.call('PUT', `/users/${userId}/roles/${roleId}`, { body: {} });
  }
  async removeRole(userId: string, roleId: string): Promise<void> {
    await this.call('DELETE', `/users/${userId}/roles/${roleId}`);
  }
  async listUserEvents(
    userId: string,
    query: { limit: number; cursor?: string | undefined },
  ): Promise<Page<UserEvent>> {
    const page = await this.call<Page<LoginEventRow>>('GET', '/login-events', {
      query: { subject: userId, limit: query.limit, cursor: query.cursor },
    });
    return {
      items: page.items.map(({ id, type, provider, method, ip, userAgent, createdAt }) => ({
        id,
        type,
        provider,
        method,
        ip,
        userAgent,
        createdAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listRoles(): Promise<Role[]> {
    return (await this.call<{ items: Role[] }>('GET', '/roles')).items;
  }
  getRole(id: string): Promise<Role> {
    return this.call('GET', `/roles/${id}`);
  }
  createRole(input: {
    name: string;
    description?: string | undefined;
    permissionIds: string[];
  }): Promise<Role> {
    return this.call('POST', '/roles', { body: input });
  }
  updateRole(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<Role> {
    return this.call('PATCH', `/roles/${id}`, { body: patch });
  }
  async deleteRole(id: string): Promise<void> {
    await this.call('DELETE', `/roles/${id}`);
  }
  setRolePermissions(id: string, permissionIds: string[]): Promise<Role> {
    return this.call('PUT', `/roles/${id}/permissions`, { body: { permissionIds } });
  }

  async listPermissions(): Promise<Permission[]> {
    return (await this.call<{ items: Permission[] }>('GET', '/permissions')).items;
  }
  createPermission(input: { name: string; description?: string | undefined }): Promise<Permission> {
    return this.call('POST', '/permissions', { body: input });
  }
  updatePermission(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<Permission> {
    return this.call('PATCH', `/permissions/${id}`, { body: patch });
  }
  async deletePermission(id: string): Promise<void> {
    await this.call('DELETE', `/permissions/${id}`);
  }
}
