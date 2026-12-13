import type { Page } from '../common/pagination.js';

export type UserStatus = 'ACTIVE' | 'DISABLED';

export interface RoleRef {
  id: string;
  name: string;
}

export interface UserSummary {
  id: string;
  email: string | null;
  username: string | null;
  displayName: string | null;
  status: UserStatus;
  lockedUntil: string | null;
  createdAt: string | null;
  providers: string[];
  roles: RoleRef[];
}

export interface UserIdentity {
  id: string;
  provider: string;
  subject: string;
  email: string | null;
  createdAt: string | null;
}

export interface UserDetail extends UserSummary {
  avatarUrl: string | null;
  failedAttempts: number | null;
  hasPassword: boolean | null;
  identities: UserIdentity[];
  /** Permisos efectivos según el origen administrado (roles asignados). */
  permissions: string[];
}

export interface Permission {
  id: string;
  name: string;
  description: string | null;
  createdAt: string | null;
}

export interface Role {
  id: string;
  name: string;
  description: string | null;
  createdAt: string | null;
  /** `null` si el origen no lo informa. */
  userCount: number | null;
  permissions: Permission[];
}

export interface UserEvent {
  id: string;
  type: string;
  provider: string | null;
  method: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface UserListQuery {
  q?: string | undefined;
  status?: UserStatus | undefined;
  limit: number;
  cursor?: string | undefined;
}

export interface CreateUserInput {
  email?: string | undefined;
  username?: string | undefined;
  displayName?: string | undefined;
  password?: string | undefined;
  invite: boolean;
  roleIds: string[];
}

export interface UserCreated {
  user: UserDetail;
  invitation: { sent: boolean; expiresAt: string | null } | null;
}

export interface UpdateUserInput {
  email?: string | null | undefined;
  username?: string | null | undefined;
  displayName?: string | null | undefined;
}

export type Operation =
  | 'users.list'
  | 'users.create'
  | 'users.update'
  | 'users.status'
  | 'users.unlock'
  | 'users.force-reset'
  | 'users.revoke-sessions'
  | 'users.identities'
  | 'users.identities.unlink-native'
  | 'users.roles'
  | 'users.events'
  | 'roles.crud'
  | 'roles.permissions'
  | 'permissions.crud';

export interface Capabilities {
  adapter: string;
  operations: Record<Operation, boolean>;
}

/**
 * Puerto de administración de identidad. Cada adaptador implementa lo que su origen soporta; lo demás debe lanzar
 * `NotImplementedException` (501 problem+json) con un `detail` que explique por qué.
 */
export abstract class IdentityAdminPort {
  abstract readonly name: string;
  abstract capabilities(): Capabilities;

  abstract listUsers(query: UserListQuery): Promise<Page<UserSummary>>;
  abstract getUser(id: string): Promise<UserDetail>;
  abstract createUser(input: CreateUserInput): Promise<UserCreated>;
  abstract updateUser(id: string, patch: UpdateUserInput): Promise<UserDetail>;
  abstract disableUser(id: string): Promise<{ sessionsRevoked: number | null }>;
  abstract enableUser(id: string): Promise<void>;
  abstract unlockUser(id: string): Promise<void>;
  abstract forceReset(
    id: string,
    revokeSessions: boolean,
  ): Promise<{ expiresAt: string | null; sessionsRevoked: number | null }>;
  abstract revokeSessions(id: string): Promise<{ revoked: number | null }>;
  abstract deleteIdentity(userId: string, identityId: string): Promise<void>;
  abstract assignRole(userId: string, roleId: string): Promise<void>;
  abstract removeRole(userId: string, roleId: string): Promise<void>;
  abstract listUserEvents(
    userId: string,
    query: { limit: number; cursor?: string | undefined },
  ): Promise<Page<UserEvent>>;

  abstract listRoles(): Promise<Role[]>;
  abstract getRole(id: string): Promise<Role>;
  abstract createRole(input: {
    name: string;
    description?: string | undefined;
    permissionIds: string[];
  }): Promise<Role>;
  abstract updateRole(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<Role>;
  abstract deleteRole(id: string): Promise<void>;
  abstract setRolePermissions(id: string, permissionIds: string[]): Promise<Role>;

  abstract listPermissions(): Promise<Permission[]>;
  abstract createPermission(input: {
    name: string;
    description?: string | undefined;
  }): Promise<Permission>;
  abstract updatePermission(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<Permission>;
  abstract deletePermission(id: string): Promise<void>;
}

export const ALL_OPERATIONS: readonly Operation[] = [
  'users.list',
  'users.create',
  'users.update',
  'users.status',
  'users.unlock',
  'users.force-reset',
  'users.revoke-sessions',
  'users.identities',
  'users.identities.unlink-native',
  'users.roles',
  'users.events',
  'roles.crud',
  'roles.permissions',
  'permissions.crud',
];

export function capabilitiesOf(
  adapter: string,
  unsupported: readonly Operation[] = [],
): Capabilities {
  return {
    adapter,
    operations: Object.fromEntries(
      ALL_OPERATIONS.map((op) => [op, !unsupported.includes(op)]),
    ) as Record<Operation, boolean>,
  };
}
