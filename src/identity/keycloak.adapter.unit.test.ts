import { describe, expect, it } from 'vitest';
import { KeycloakAdapter } from './keycloak.adapter.js';

interface Call {
  method: string;
  path: string;
  body?: unknown;
  auth?: string | undefined;
}

type Handler = (call: Call) => Response | undefined;

function setup(handler: Handler, now = { t: 1_000_000 }) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const headers = init?.headers as Record<string, string>;
    const call: Call = {
      method: init?.method ?? 'GET',
      path: u.pathname.replace('/admin/realms/r1', '') + u.search,
      auth: headers.authorization,
      ...(typeof init?.body === 'string'
        ? {
            body:
              init.body.startsWith('{') || init.body.startsWith('[')
                ? JSON.parse(init.body)
                : init.body,
          }
        : {}),
    };
    if (u.pathname.endsWith('/protocol/openid-connect/token')) {
      calls.push(call);
      return Response.json({ access_token: 'tok', expires_in: 60 });
    }
    calls.push(call);
    return handler(call) ?? new Response(null, { status: 204 });
  };
  const adapter = new KeycloakAdapter({
    baseUrl: 'http://kc.test',
    realm: 'r1',
    clientId: 'admin-cli',
    clientSecret: 'shh',
    permissionClients: ['crm', 'ausente'],
    timeoutMs: 500,
    retries: 0,
    fetch,
    now: () => now.t,
  });
  return { adapter, calls, now };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

describe('KeycloakAdapter', () => {
  it('pide token con client_credentials, lo cachea y lo renueva al vencer', async () => {
    const { adapter, calls, now } = setup(() => json([]));
    await adapter.listUsers({ limit: 5 });
    await adapter.listUsers({ limit: 5 });
    expect(calls.filter((c) => c.path.includes('openid-connect'))).toHaveLength(1);
    expect(calls[0]?.body).toContain('grant_type=client_credentials');
    expect(calls[1]?.auth).toBe('Bearer tok');
    now.t += 120_000;
    await adapter.listUsers({ limit: 5 });
    expect(calls.filter((c) => c.path.includes('openid-connect'))).toHaveLength(2);
  });

  it('lista usuarios con cursor por offset y filtros', async () => {
    const rows = [1, 2, 3].map((n) => ({
      id: `u${n}`,
      username: `n${n}`,
      firstName: 'Ana',
      lastName: 'M',
      enabled: n !== 2,
      createdTimestamp: 0,
    }));
    const { adapter, calls } = setup(() => json(rows));
    const page = await adapter.listUsers({ q: 'an', status: 'ACTIVE', limit: 2, cursor: '4' });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      displayName: 'Ana M',
      status: 'ACTIVE',
      providers: ['keycloak'],
    });
    expect(page.items[1]?.status).toBe('DISABLED');
    expect(page.nextCursor).toBe('6');
    expect(calls[1]?.path).toContain('search=an&enabled=true&first=4&max=3');
    await expect(adapter.listUsers({ limit: 2, cursor: 'x' })).rejects.toMatchObject({
      status: 422,
    });
  });

  it('detalle: roles, permisos por composites, identidades y credenciales', async () => {
    const { adapter } = setup((c) => {
      if (c.path === '/users/u1')
        return json({ id: 'u1', username: 'ana', email: 'a@example.test', enabled: true });
      if (c.path === '/users/u1/role-mappings/realm')
        return json([{ id: 'r-1', name: 'crm-viewer', composite: true }]);
      if (c.path === '/users/u1/federated-identity')
        return json([{ identityProvider: 'google', userId: 'g-1', userName: 'x' }]);
      if (c.path === '/users/u1/credentials') return json([{ type: 'password' }]);
      if (c.path === '/roles-by-id/r-1/composites')
        return json([
          { id: 'p-1', name: 'crm:contacts.read' },
          { id: 'x', name: 'no-permiso' },
        ]);
      return undefined;
    });
    const user = await adapter.getUser('u1');
    expect(user.permissions).toEqual(['crm:contacts.read']);
    expect(user.roles).toEqual([{ id: 'r-1', name: 'crm-viewer' }]);
    expect(user.hasPassword).toBe(true);
    expect(user.identities.map((i) => i.id)).toEqual(['keycloak', 'google']);
    await expect(adapter.deleteIdentity('u1', 'keycloak')).rejects.toMatchObject({ status: 501 });
  });

  it('alta con password temporal, roles e invitación', async () => {
    const { adapter, calls } = setup((c) => {
      if (c.method === 'POST' && c.path === '/users')
        return new Response(null, {
          status: 201,
          headers: { location: 'http://kc.test/admin/realms/r1/users/new-1' },
        });
      if (c.path === '/roles-by-id/r-1') return json({ id: 'r-1', name: 'crm-viewer' });
      if (c.path === '/users/new-1')
        return json({ id: 'new-1', username: 'n@example.test', email: 'n@example.test' });
      if (c.path.endsWith('role-mappings/realm') && c.method === 'GET') return json([]);
      if (c.path.endsWith('federated-identity') || c.path.endsWith('credentials')) return json([]);
      return undefined;
    });
    const created = await adapter.createUser({
      email: 'n@example.test',
      displayName: 'Nuevo Usuario',
      password: 'Temp-1234567!',
      invite: false,
      roleIds: ['r-1'],
    });
    expect(created.invitation).toBeNull();
    const post = calls.find((c) => c.method === 'POST' && c.path === '/users');
    expect(post?.body).toMatchObject({
      username: 'n@example.test',
      firstName: 'Nuevo',
      lastName: 'Usuario',
      credentials: [{ type: 'password', temporary: true }],
    });
    expect(
      calls.some((c) => c.path === '/users/new-1/role-mappings/realm' && c.method === 'POST'),
    ).toBe(true);
    const invited = await adapter.createUser({
      email: 'n@example.test',
      invite: true,
      roleIds: [],
    });
    expect(invited.invitation?.sent).toBe(true);
    expect(calls.some((c) => c.path === '/users/new-1/execute-actions-email')).toBe(true);
    await expect(adapter.createUser({ invite: false, roleIds: [] })).rejects.toMatchObject({
      status: 422,
    });
  });

  it('estado, desbloqueo, reset y sesiones', async () => {
    const { adapter, calls } = setup((c) => {
      if (/(role-mappings\/realm|federated-identity|credentials)$/.test(c.path)) return json([]);
      if (c.path === '/users/u1' && c.method === 'GET') {
        return json({ id: 'u1', username: 'a', email: 'a@example.test' });
      }
      if (c.path === '/users/nomail') return json({ id: 'nomail', username: 'b' });
      return undefined;
    });
    await adapter.disableUser('u1');
    expect(calls.find((c) => c.method === 'PUT' && c.path === '/users/u1')?.body).toMatchObject({
      enabled: false,
    });
    await adapter.enableUser('u1');
    await adapter.unlockUser('u1');
    expect(
      calls.some(
        (c) => c.path === '/attack-detection/brute-force/users/u1' && c.method === 'DELETE',
      ),
    ).toBe(true);
    expect(await adapter.forceReset('u1', true)).toEqual({
      expiresAt: null,
      sessionsRevoked: null,
    });
    await expect(adapter.forceReset('nomail', false)).rejects.toMatchObject({ status: 422 });
    expect(await adapter.revokeSessions('u1')).toEqual({ revoked: null });
    await adapter.updateUser('u1', { displayName: 'Z Y', email: null });
  });

  it('roles: listado sin roles por defecto, composites y alta con permisos', async () => {
    const { adapter, calls } = setup((c) => {
      if (c.path.startsWith('/roles?'))
        return json([
          { id: 'r-1', name: 'crm-viewer', composite: true },
          { id: 'd', name: 'default-roles-r1' },
          { id: 'o', name: 'offline_access' },
        ]);
      if (c.path === '/roles-by-id/r-1/composites' && c.method === 'GET')
        return json([{ id: 'p-old', name: 'crm:deals.read' }]);
      if (c.path === '/roles-by-id/r-1')
        return json({ id: 'r-1', name: 'crm-viewer', composite: true });
      if (c.path === '/roles-by-id/p-new')
        return json({ id: 'p-new', name: 'crm:contacts.read', clientRole: true });
      if (c.path === '/roles/nuevo') return json({ id: 'r-1', name: 'nuevo', composite: true });
      return undefined;
    });
    const roles = await adapter.listRoles();
    expect(roles.map((r) => r.name)).toEqual(['crm-viewer']);
    expect(roles[0]?.permissions.map((p) => p.name)).toEqual(['crm:deals.read']);
    const role = await adapter.setRolePermissions('r-1', ['p-new']);
    expect(role.id).toBe('r-1');
    expect(
      calls.find((c) => c.method === 'POST' && c.path === '/roles-by-id/r-1/composites')?.body,
    ).toHaveLength(1);
    expect(
      calls.find((c) => c.method === 'DELETE' && c.path === '/roles-by-id/r-1/composites')?.body,
    ).toMatchObject([{ id: 'p-old' }]);
    await adapter.createRole({ name: 'nuevo', permissionIds: ['p-new'] });
    await adapter.updateRole('r-1', { description: 'd' });
    await adapter.deleteRole('r-1');
    await expect(adapter.assignRole('u1', 'p-new')).rejects.toMatchObject({ status: 422 });
    await expect(adapter.getRole('p-new')).rejects.toMatchObject({ status: 422 });
  });

  it('permisos: client roles de los clientes configurados; alta resuelve el cliente por módulo', async () => {
    const { adapter, calls } = setup((c) => {
      if (c.path.startsWith('/clients?clientId=crm'))
        return json([{ id: 'uuid-crm', clientId: 'crm' }]);
      if (c.path.startsWith('/clients?')) return json([]);
      if (c.path === '/clients/uuid-crm/roles')
        return json([
          { id: 'p-1', name: 'crm:contacts.read' },
          { id: 'p-2', name: 'otro' },
        ]);
      if (c.path === '/clients/uuid-crm/roles/crm%3Acontacts.write')
        return json({ id: 'p-3', name: 'crm:contacts.write' });
      if (c.path === '/roles-by-id/p-3') return json({ id: 'p-3', name: 'crm:contacts.write' });
      return undefined;
    });
    expect((await adapter.listPermissions()).map((p) => p.name)).toEqual(['crm:contacts.read']);
    expect(
      (await adapter.createPermission({ name: 'crm:contacts.write', description: 'x' })).id,
    ).toBe('p-3');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/clients/uuid-crm/roles')).toBe(
      true,
    );
    await expect(adapter.createPermission({ name: 'otro:cosa.read' })).rejects.toMatchObject({
      status: 422,
    });
    await adapter.updatePermission('p-3', { name: 'crm:contacts.edit' });
    await adapter.deletePermission('p-3');
  });

  it('eventos de usuario paginados por offset', async () => {
    const { adapter } = setup(() =>
      json([
        { time: 1, type: 'LOGIN', ipAddress: '1.1.1.1' },
        { time: 2, type: 'LOGOUT' },
      ]),
    );
    const page = await adapter.listUserEvents('u1', { limit: 1 });
    expect(page.items[0]).toMatchObject({ type: 'LOGIN', ip: '1.1.1.1' });
    expect(page.nextCursor).toBe('1');
    await expect(adapter.listUserEvents('u1', { limit: 1, cursor: '-3' })).rejects.toMatchObject({
      status: 422,
    });
  });

  it('capabilities es veraz: desvincular la identidad nativa no está soportado (501)', async () => {
    const { adapter } = setup(() => undefined);
    const caps = adapter.capabilities();
    expect(caps.adapter).toBe('keycloak');
    expect(caps.operations['users.identities.unlink-native']).toBe(false);
    expect(caps.operations['users.identities']).toBe(true);
    await expect(adapter.deleteIdentity('u1', 'keycloak')).rejects.toMatchObject({ status: 501 });
  });
});

describe('KeycloakAdapter: una sola base URL', () => {
  it('el token y la Admin API se piden al mismo origen (el issuer del token depende del host)', async () => {
    const origins: string[] = [];
    const fetch = async (url: string) => {
      const u = new URL(url);
      origins.push(u.origin);
      if (u.pathname.endsWith('/protocol/openid-connect/token')) {
        return Response.json({ access_token: 'tok', expires_in: 60 });
      }
      return Response.json([]);
    };
    const adapter = new KeycloakAdapter({
      baseUrl: 'http://localhost:8081',
      realm: 'r1',
      clientId: 'c',
      clientSecret: 's',
      permissionClients: [],
      timeoutMs: 500,
      retries: 0,
      fetch,
    });
    await adapter.listUsers({ limit: 5 });
    expect(origins.length).toBeGreaterThanOrEqual(2);
    expect(new Set(origins)).toEqual(new Set(['http://localhost:8081']));
  });
});
