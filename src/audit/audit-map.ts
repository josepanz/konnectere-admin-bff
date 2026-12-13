import type { AuditEventItem } from './audit.model.js';

/** `user:abc` → `{ id: 'abc', provider: 'user' }`; sin prefijo, el texto completo es el id. */
export function parseActor(actor: string): AuditEventItem['actor'] {
  const index = actor.indexOf(':');
  if (index <= 0) return { id: actor };
  return { id: actor.slice(index + 1), provider: actor.slice(0, index) };
}

const TYPED_RESOURCE = /^([A-Za-z][A-Za-z0-9_-]*):(\S.*)$/;

/** `user:42` → `{ type: 'user', id: '42' }`; `GET /api/x` (con espacios) queda entero como tipo. */
export function parseResource(resource: string | undefined): { type: string; id?: string } {
  if (!resource) return { type: '' };
  const match = TYPED_RESOURCE.exec(resource);
  if (match?.[1] && match[2]) return { type: match[1], id: match[2] };
  return { type: resource };
}

/** Módulo de un servicio: `crm-bff` → `crm`. */
export function moduleOfSource(source: string): string {
  const base = source.replace(/-bff$/, '');
  return base.length > 0 ? base.slice(0, 32) : source.slice(0, 32);
}

const SECRET_COLUMN =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|_hash$|_encrypted$/i;

/**
 * Defensa en profundidad: aunque el origen ya redacta, las columnas con nombre de secreto se quitan del
 * antes/después (quedan en `changedColumns`, así que se informan como `redacted` sin valor).
 */
export function stripSecretColumns(
  data: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!data) return null;
  return Object.fromEntries(Object.entries(data).filter(([key]) => !SECRET_COLUMN.test(key)));
}

/** Enmascara la IP: IPv4 pierde el último octeto (`10.1.2.x`), IPv6 conserva los 3 primeros grupos. */
export function maskIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  const value = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return `${value.split('.').slice(0, 3).join('.')}.x`;
  if (value.includes(':')) return `${value.split(':').slice(0, 3).join(':')}::x`;
  return undefined;
}

const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
  [/curl\//i, 'curl'],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/Windows/, 'Windows'],
  [/Android/, 'Android'],
  [/iPhone|iPad|iOS/, 'iOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Linux/, 'Linux'],
];

/** `Navegador / Sistema` sin versión exacta ni identificadores del dispositivo. */
export function summarizeUserAgent(userAgent: string | undefined): string | undefined {
  if (!userAgent) return undefined;
  const browser = BROWSERS.find(([re]) => re.test(userAgent))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(userAgent))?.[1];
  const summary = [browser, system].filter(Boolean).join(' / ');
  return summary || undefined;
}
