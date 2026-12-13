// Catálogo de códigos de auditoría con textos es/en. Parte del catálogo base de `@konnectere/contracts` y suma los
// códigos propios de admin-bff. Los textos los genera el servidor desde el código y el detalle (nunca texto libre).
import {
  AUDIT_CODES as BASE_CODES,
  AUDIT_CODE_PATTERN,
  AUDIT_LOCALES,
  DEFAULT_AUDIT_LOCALE,
  defineAuditCodes,
  resolveAuditCode,
  type AuditLocale,
} from '@konnectere/contracts';

export { AUDIT_CODE_PATTERN, DEFAULT_AUDIT_LOCALE, type AuditLocale };

const T = (es: string, en: string, esDesc: string, enDesc: string) => ({
  name: { es, en },
  description: { es: esDesc, en: enDesc },
});

const OWN_CODES = defineAuditCodes({
  AUDIT_EXPORTED: T(
    'Auditoría exportada',
    'Audit exported',
    'Se exportó la auditoría a CSV.',
    'The audit log was exported to CSV.',
  ),
  USERS_CREATE: T('Usuario creado', 'User created', 'Se creó un usuario.', 'A user was created.'),
  USERS_UPDATE: T(
    'Usuario modificado',
    'User updated',
    'Se modificó un usuario.',
    'A user was updated.',
  ),
  USERS_ENABLE: T(
    'Usuario habilitado',
    'User enabled',
    'Se habilitó un usuario.',
    'A user was enabled.',
  ),
  USERS_DISABLE: T(
    'Usuario deshabilitado',
    'User disabled',
    'Se deshabilitó un usuario.',
    'A user was disabled.',
  ),
  USERS_UNLOCK: T(
    'Usuario desbloqueado',
    'User unlocked',
    'Se desbloqueó un usuario.',
    'A user was unlocked.',
  ),
  USERS_FORCE_RESET: T(
    'Restablecimiento forzado',
    'Forced password reset',
    'Se forzó el restablecimiento de contraseña de un usuario.',
    'A password reset was forced for a user.',
  ),
  USERS_REVOKE_SESSIONS: T(
    'Sesiones revocadas',
    'Sessions revoked',
    'Se revocaron las sesiones de un usuario.',
    'A user’s sessions were revoked.',
  ),
  USERS_IDENTITY_UNLINK: T(
    'Identidad desvinculada',
    'Identity unlinked',
    'Un administrador desvinculó una identidad externa.',
    'An administrator unlinked an external identity.',
  ),
  USERS_ROLE_ASSIGN: T(
    'Rol asignado',
    'Role assigned',
    'Se asignó un rol a un usuario.',
    'A role was assigned to a user.',
  ),
  USERS_ROLE_REMOVE: T(
    'Rol quitado',
    'Role removed',
    'Se quitó un rol a un usuario.',
    'A role was removed from a user.',
  ),
  ROLES_CREATE: T('Rol creado', 'Role created', 'Se creó un rol.', 'A role was created.'),
  ROLES_UPDATE: T('Rol modificado', 'Role updated', 'Se modificó un rol.', 'A role was updated.'),
  ROLES_DELETE: T('Rol eliminado', 'Role deleted', 'Se eliminó un rol.', 'A role was deleted.'),
  ROLES_PERMISSIONS_SET: T(
    'Permisos del rol reemplazados',
    'Role permissions replaced',
    'Se reemplazaron los permisos de un rol.',
    'The permissions of a role were replaced.',
  ),
  PERMISSIONS_CREATE: T(
    'Permiso creado',
    'Permission created',
    'Se creó un permiso.',
    'A permission was created.',
  ),
  PERMISSIONS_UPDATE: T(
    'Permiso modificado',
    'Permission updated',
    'Se modificó un permiso.',
    'A permission was updated.',
  ),
  PERMISSIONS_DELETE: T(
    'Permiso eliminado',
    'Permission deleted',
    'Se eliminó un permiso.',
    'A permission was deleted.',
  ),
  SETTINGS_UPDATE: T(
    'Configuración modificada',
    'Setting updated',
    'Se modificó un ajuste del sistema.',
    'A system setting was updated.',
  ),
  SETTINGS_RESET: T(
    'Configuración restablecida',
    'Setting reset',
    'Se restableció un ajuste del sistema a su valor por defecto.',
    'A system setting was reset to its default.',
  ),
});

export const AUDIT_CODES = { ...BASE_CODES, ...OWN_CODES };

export function isAuditLocale(value: unknown): value is AuditLocale {
  return typeof value === 'string' && (AUDIT_LOCALES as readonly string[]).includes(value);
}

/** `users.create` → `USERS_CREATE`; `settings.reset` → `SETTINGS_RESET`. Siempre cumple `AUDIT_CODE_PATTERN`. */
export function deriveCode(action: string): string {
  const words = action
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const base = words.join('_').slice(0, 64);
  return /^[A-Z]/.test(base) ? base : `X_${base}`.slice(0, 64);
}

export interface ResolvedCode {
  code: string;
  name: string;
  description: string;
}

/** Nombre y descripción localizados; un código ajeno al catálogo devuelve el código (o `fallbackName`). */
export function resolveCode(
  code: string,
  locale: AuditLocale = DEFAULT_AUDIT_LOCALE,
  detail: Record<string, unknown> | null = null,
  fallbackName?: string,
): ResolvedCode {
  const safe = Object.fromEntries(
    Object.entries(detail ?? {}).filter(
      ([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v),
    ),
  ) as Record<string, string | number | boolean | null>;
  const resolved = resolveAuditCode(code, locale, safe, AUDIT_CODES);
  return fallbackName !== undefined && !Object.hasOwn(AUDIT_CODES, code)
    ? { ...resolved, name: fallbackName }
    : resolved;
}
