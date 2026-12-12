import { NotImplementedException } from '@nestjs/common';
import type { FetchLike } from './http-json.js';
import type { RoleRef, UserDetail, UserSummary } from './identity.port.js';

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

export interface KcUser {
  id: string;
  username?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled?: boolean;
  createdTimestamp?: number;
}

export interface KcRole {
  id: string;
  name: string;
  description?: string;
  composite?: boolean;
  clientRole?: boolean;
  containerId?: string;
}

export interface KcEvent {
  time: number;
  type: string;
  clientId?: string;
  ipAddress?: string;
}

export const iso = (ms: number | undefined): string | null =>
  ms === undefined ? null : new Date(ms).toISOString();

export const displayName = (u: KcUser): string | null => {
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return name || null;
};

export const notSupported = (what: string, why: string): NotImplementedException =>
  new NotImplementedException(`${what} no está soportado por el adaptador keycloak: ${why}`);

export function summaryOf(u: KcUser, roles: RoleRef[] = []): UserSummary {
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

export interface KcFederatedIdentity {
  identityProvider: string;
  userId: string;
  userName: string;
}

/** Identidad propia del realm más las federadas (proveedores externos vinculados). */
export function identitiesOf(
  user: KcUser,
  federated: KcFederatedIdentity[],
): UserDetail['identities'] {
  return [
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
  ];
}
