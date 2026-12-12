import { describe, expect, it, vi } from 'vitest';
import { HttpJson } from './http-json.js';

const res = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const client = (fetch: (u: string, i?: RequestInit) => Promise<Response>, retries = 1) =>
  new HttpJson({ fetch, timeoutMs: 100, retries, service: 'svc', retryDelayMs: 1 });

describe('HttpJson', () => {
  it('arma query, serializa JSON y parsea la respuesta', async () => {
    const fetch = vi.fn(async () => res(200, { ok: true }));
    const out = await client(fetch).request('POST', 'http://x.test/a', {
      query: { q: 'hola', n: 2, skip: undefined },
      body: { a: 1 },
    });
    expect(out).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://x.test/a?q=hola&n=2');
    expect(init.body).toBe('{"a":1}');
  });

  it('204 y cuerpo vacío devuelven undefined; raw devuelve Response', async () => {
    expect(await client(async () => res(204)).request('DELETE', 'http://x.test')).toBeUndefined();
    expect(await client(async () => res(200)).request('GET', 'http://x.test')).toBeUndefined();
    const raw = await client(async () => res(201)).request<Response>('POST', 'http://x.test', {
      raw: true,
    });
    expect(raw.status).toBe(201);
  });

  it('reintenta GET ante 503 y error de red, pero no POST', async () => {
    const flaky = vi
      .fn()
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(200, { n: 1 }));
    expect(await client(flaky).request('GET', 'http://x.test')).toEqual({ n: 1 });
    expect(flaky).toHaveBeenCalledTimes(2);
    const net = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(res(200, {}));
    await client(net).request('GET', 'http://x.test');
    expect(net).toHaveBeenCalledTimes(2);
    const post = vi.fn(async () => res(503));
    await expect(client(post).request('POST', 'http://x.test')).rejects.toMatchObject({
      status: 502,
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 400],
    [404, 404],
    [409, 409],
    [422, 422],
    [401, 502],
    [403, 502],
    [500, 502],
    [504, 504],
  ])('traduce %i del upstream a %i', async (upstream, expected) => {
    await expect(
      client(async () => res(upstream, { detail: 'motivo' }), 0).request('GET', 'http://x.test'),
    ).rejects.toMatchObject({ status: expected });
  });

  it('distingue credenciales rechazadas (401) de permisos insuficientes (403)', async () => {
    await expect(
      client(async () => res(401, {}), 0).request('GET', 'http://x.test'),
    ).rejects.toThrow('credenciales de servicio (401)');
    await expect(
      client(async () => res(403, {}), 0).request('GET', 'http://x.test'),
    ).rejects.toThrow('no tiene los permisos necesarios');
  });

  it('propaga el detail del upstream y soporta cuerpos no JSON', async () => {
    await expect(
      client(async () => res(409, { detail: 'duplicado' }), 0).request('GET', 'http://x.test'),
    ).rejects.toThrow('duplicado');
    await expect(
      client(async () => new Response('<html>', { status: 500 }), 0).request(
        'GET',
        'http://x.test',
      ),
    ).rejects.toThrow('svc respondió 500');
  });

  it('timeout => 504; red caída => 502', async () => {
    const slow = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      );
    await expect(client(slow, 0).request('GET', 'http://x.test')).rejects.toMatchObject({
      status: 504,
    });
    await expect(
      client(async () => Promise.reject(new Error('x')), 0).request('GET', 'http://x.test'),
    ).rejects.toMatchObject({ status: 502 });
  });
});
