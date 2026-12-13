/* eslint-disable complexity, sonarjs/cognitive-complexity -- servidor HTTP fake: un único manejador con las rutas de guardian */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeGuardian {
  url: string;
  calls: { method: string; path: string; auth: string | undefined }[];
  /** `true`: todo responde 500. */
  down: boolean;
  tokenRequests: number;
  close(): Promise<void>;
}

const EVENT = (seq: number, traceId: string | null = null) => ({
  seq,
  at: `2026-12-13T09:0${seq}:00.000Z`,
  actor: `user:u${seq}`,
  action: 'admin.access',
  resource: 'GET /v1/admin/tenants/:tenantId/users',
  outcome: seq % 2 === 0 ? 'denied' : 'success',
  reason: seq % 2 === 0 ? 'PERMISSION_DENIED' : '',
  traceId,
  hash: `h${seq}`,
  code: seq % 2 === 0 ? 'ADMIN_ACCESS_DENIED' : 'LOGIN_SUCCEEDED',
  canonVersion: 2,
  name: `Evento ${seq}`,
  description: `Descripción ${seq}`,
  detail: null,
});

const DATA = (seq: number, version: number, op: 'insert' | 'update' | 'delete', extra = {}) => ({
  seq,
  at: `2026-12-13T09:0${seq}:00.000Z`,
  table: 'role',
  recordId: 'rec-1',
  recordPublicId: 'Rl3n',
  operation: op,
  version,
  changedColumns: ['description'],
  oldData: op === 'insert' ? null : { description: `v${version - 1}` },
  newData: op === 'delete' ? null : { description: `v${version}` },
  actor: 'user:u1',
  reason: null,
  traceId: null,
  ...extra,
});

/** Servidor HTTP que imita la API de auditoría de guardian (`04b-api-administracion.md` §13). */
export async function startFakeGuardian(): Promise<FakeGuardian> {
  const state = { down: false, tokenRequests: 0 };
  const calls: FakeGuardian['calls'] = [];
  const read = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => resolve(body));
    });
  const server: Server = createServer((req, res) => {
    void (async () => {
      await read(req);
      const url = new URL(req.url ?? '/', 'http://x');
      calls.push({ method: req.method ?? '', path: url.pathname, auth: req.headers.authorization });
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (state.down) return send(500, { error: 'down' });
      if (url.pathname === '/oauth2/token') {
        state.tokenRequests += 1;
        const basic = Buffer.from(String(req.headers.authorization).slice(6), 'base64').toString();
        return basic === 'cid:csecret'
          ? send(200, { access_token: 'tok', expires_in: 300 })
          : send(401, { error: 'invalid_client' });
      }
      if (req.headers.authorization !== 'Bearer tok') return send(401, { error: 'unauthorized' });
      const p = url.pathname;
      const q = url.searchParams;
      if (p === '/v1/admin/tenants/t1/audit' && req.method === 'GET') {
        const before = q.get('before') ? Number(q.get('before')) : 99;
        const limit = Number(q.get('limit') ?? 50);
        let items = [EVENT(3, 'trace-aaaa1111'), EVENT(2), EVENT(1)].filter((e) => e.seq < before);
        if (q.get('traceId')) items = items.filter((e) => e.traceId === q.get('traceId'));
        if (q.get('outcome')) items = items.filter((e) => e.outcome === q.get('outcome'));
        const page = items.slice(0, limit);
        const withData =
          q.get('includeData') === 'true'
            ? page.map((e) => ({
                ...e,
                dataChanges: e.traceId
                  ? [
                      {
                        seq: 11,
                        table: 'role',
                        recordId: 'Rl3n',
                        operation: 'update',
                        version: 2,
                        changedColumns: ['description'],
                        actor: 'user:u1',
                      },
                    ]
                  : [],
              }))
            : page;
        return send(200, {
          items: withData,
          nextBefore: items.length > limit ? (page.at(-1)?.seq ?? null) : null,
        });
      }
      if (p === '/v1/admin/tenants/t1/audit/verify')
        return send(200, { ok: true, length: 3, head: 'x' });
      if (p === '/v1/admin/tenants/t1/data-audit') {
        const before = q.get('before') ? Number(q.get('before')) : 99;
        const all = [DATA(3, 3, 'update'), DATA(2, 2, 'update'), DATA(1, 1, 'insert')].filter(
          (d) => d.seq < before,
        );
        const limit = Number(q.get('limit') ?? 50);
        const page = all.slice(0, limit);
        return send(200, {
          items: page,
          nextBefore: all.length > limit ? (page.at(-1)?.seq ?? null) : null,
        });
      }
      if (p === '/v1/admin/platform/data-audit/verify') {
        return send(200, { ok: false, code: 'DATA_CHAIN_BROKEN', seq: 7 });
      }
      return send(404, { error: 'not found' });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    get down() {
      return state.down;
    },
    set down(v: boolean) {
      state.down = v;
    },
    get tokenRequests() {
      return state.tokenRequests;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
