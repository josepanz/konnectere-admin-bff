import {
  BadGatewayException,
  ConflictException,
  GatewayTimeoutException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
  BadRequestException,
} from '@nestjs/common';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpJsonOptions {
  fetch: FetchLike;
  timeoutMs: number;
  /** Reintentos ante error de red o 502/503/504 (sólo métodos idempotentes). */
  retries: number;
  /** Etiqueta del servicio en los mensajes de error. */
  service: string;
  retryDelayMs?: number;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Cuerpo ya serializado (ej. formularios). */
  rawBody?: string;
  /** Devolver el `Response` completo (ej. para leer `Location`). */
  raw?: boolean;
}

const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function detailOf(body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null) {
    const record = body as Record<string, unknown>;
    for (const key of ['detail', 'errorMessage', 'error_description', 'message', 'error']) {
      const value = record[key];
      if (typeof value === 'string' && value) return value;
      if (Array.isArray(value) && value.length > 0) return value.map(String).join('; ');
    }
  }
  return fallback;
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function buildRequest(
  url: string,
  opts: RequestOptions,
): { target: string; headers: Record<string, string>; body: string | undefined } {
  const target = new URL(url);
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value !== undefined) target.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers };
  if (opts.body === undefined) return { target: target.toString(), headers, body: opts.rawBody };
  headers['content-type'] = 'application/json';
  return { target: target.toString(), headers, body: JSON.stringify(opts.body) };
}

/** Cliente JSON con timeout, reintento corto y traducción de errores del upstream a problem+json. */
export class HttpJson {
  constructor(private readonly options: HttpJsonOptions) {}

  async request<T = unknown>(method: string, url: string, opts: RequestOptions = {}): Promise<T> {
    const { target, headers, body } = buildRequest(url, opts);
    const attempts = (IDEMPOTENT.has(method) ? this.options.retries : 0) + 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await this.options.fetch(target, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(this.options.timeoutMs),
        });
        if (isRetryableStatus(response.status) && attempt < attempts) {
          await sleep(this.options.retryDelayMs ?? 150);
          continue;
        }
        return (await this.handle<T>(response, opts.raw === true)) as T;
      } catch (error) {
        if (error instanceof HttpException) throw error;
        lastError = error;
        if (attempt < attempts) await sleep(this.options.retryDelayMs ?? 150);
      }
    }
    throw this.transportFailure(lastError);
  }

  /** Error de transporte tras agotar los intentos: timeout => 504, cualquier otro => 502. */
  private transportFailure(lastError: unknown): HttpException {
    const timeout =
      lastError instanceof Error &&
      (lastError.name === 'TimeoutError' || lastError.name === 'AbortError');
    return timeout
      ? new GatewayTimeoutException(`${this.options.service} no respondió a tiempo`)
      : new BadGatewayException(`${this.options.service} no disponible`);
  }

  private async handle<T>(response: Response, raw: boolean): Promise<T | Response | undefined> {
    if (response.ok) {
      if (raw) return response;
      if (response.status === 204) return undefined;
      const text = await response.text();
      return text ? (JSON.parse(text) as T) : undefined;
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = undefined;
    }
    const detail = detailOf(parsed, `${this.options.service} respondió ${response.status}`);
    switch (response.status) {
      case 400:
        throw new BadRequestException(detail);
      case 404:
        throw new NotFoundException(detail);
      case 409:
        throw new ConflictException(detail);
      case 422:
        throw new UnprocessableEntityException(detail);
      case 401:
        // Credenciales de servicio rechazadas: es un problema de configuración, no del usuario final.
        throw new BadGatewayException(
          `${this.options.service} rechazó las credenciales de servicio (401)`,
        );
      case 403:
        // Credenciales válidas pero sin permiso para la operación (p. ej. falta un rol de realm-management).
        throw new BadGatewayException(
          `${this.options.service} rechazó la operación (403): la cuenta de servicio no tiene los permisos necesarios`,
        );
      case 504:
        throw new GatewayTimeoutException(detail);
      default:
        throw new BadGatewayException(detail);
    }
  }
}
