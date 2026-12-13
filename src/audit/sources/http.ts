export type FetchFn = typeof fetch;
export const AUDIT_FETCH = Symbol('AUDIT_FETCH');

export class UpstreamError extends Error {
  constructor(
    message: string,
    /** `0` = red/timeout. */
    readonly status: number,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
  /** Errores de infraestructura (red, timeout, 5xx, 429): cuentan para el circuito. */
  get transient(): boolean {
    return this.status === 0 || this.status >= 500 || this.status === 429;
  }
}

export async function requestJson<T>(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new UpstreamError(error instanceof Error ? error.message : 'sin respuesta', 0);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpstreamError(`respuesta ${response.status}`, response.status);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new UpstreamError('respuesta no es JSON', 502);
  }
}

/** Interruptor simple: tras `threshold` fallos seguidos rechaza sin llamar durante `cooldownMs`. */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;

  constructor(
    private readonly threshold: number,
    private readonly cooldownMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get isOpen(): boolean {
    return this.failures >= this.threshold && this.now() - this.openedAt < this.cooldownMs;
  }

  success(): void {
    this.failures = 0;
  }

  failure(): void {
    this.failures += 1;
    if (this.failures >= this.threshold) this.openedAt = this.now();
  }
}

/** Resultado cacheado por `ttlMs` (evita sondear la fuente en cada request del listado de fuentes). */
export class TtlValue<T> {
  private value?: { at: number; data: T };

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async get(load: () => Promise<T>): Promise<T> {
    if (this.value && this.now() - this.value.at < this.ttlMs) return this.value.data;
    const data = await load();
    this.value = { at: this.now(), data };
    return data;
  }
}
