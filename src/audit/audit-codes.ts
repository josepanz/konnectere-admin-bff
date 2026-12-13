// Catálogo de códigos de auditoría con textos es/en. Los textos los genera el servidor a partir del código y
// del detalle (nunca texto libre). Un código desconocido (de otro servicio o más nuevo) no falla: devuelve el
// propio código como nombre y descripción vacía.

export const AUDIT_LOCALES = ['es', 'en'] as const;
export type AuditLocale = (typeof AUDIT_LOCALES)[number];
export const DEFAULT_AUDIT_LOCALE: AuditLocale = 'es';
export const AUDIT_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

interface CodeSpec {
  name: Record<AuditLocale, string>;
  /** Plantilla con `{{clave}}` del detalle; una clave ausente se rinde vacía. */
  description: Record<AuditLocale, string>;
}

const T = (es: string, en: string, esDesc: string, enDesc: string): CodeSpec => ({
  name: { es, en },
  description: { es: esDesc, en: enDesc },
});

export const AUDIT_CODES: Readonly<Record<string, CodeSpec>> = {
  LOGIN_SUCCEEDED: T(
    'Inicio de sesión',
    'Sign-in',
    'Inicio de sesión correcto.',
    'Successful sign-in.',
  ),
  LOGIN_FAILED: T(
    'Inicio de sesión fallido',
    'Failed sign-in',
    'Credenciales incorrectas o cuenta no disponible ({{reason}}).',
    'Wrong credentials or unavailable account ({{reason}}).',
  ),
  LOGIN_LOCKED: T(
    'Cuenta bloqueada',
    'Account locked',
    'La cuenta se bloqueó por demasiados intentos fallidos.',
    'The account was locked after too many failed attempts.',
  ),
  LOGOUT: T('Cierre de sesión', 'Sign-out', 'La persona cerró su sesión.', 'The user signed out.'),
  SESSION_EXPIRED: T(
    'Sesión expirada',
    'Session expired',
    'La sesión expiró.',
    'The session expired.',
  ),
  SESSION_REVOKED: T(
    'Sesión revocada',
    'Session revoked',
    'La sesión fue revocada.',
    'The session was revoked.',
  ),
  NEW_DEVICE: T(
    'Nuevo dispositivo',
    'New device',
    'Inicio de sesión desde un dispositivo no visto antes.',
    'Sign-in from a previously unseen device.',
  ),
  PASSWORD_RESET_REQUESTED: T(
    'Restablecimiento solicitado',
    'Password reset requested',
    'Se solicitó restablecer la contraseña.',
    'A password reset was requested.',
  ),
  PASSWORD_RESET_COMPLETED: T(
    'Restablecimiento completado',
    'Password reset completed',
    'La contraseña se restableció.',
    'The password was reset.',
  ),
  PASSWORD_CHANGED: T(
    'Contraseña cambiada',
    'Password changed',
    'La persona cambió su contraseña.',
    'The user changed their password.',
  ),
  IDENTITY_LINKED: T(
    'Identidad vinculada',
    'Identity linked',
    'Se vinculó una identidad externa ({{provider}}).',
    'An external identity was linked ({{provider}}).',
  ),
  IDENTITY_UNLINKED: T(
    'Identidad desvinculada',
    'Identity unlinked',
    'Se desvinculó una identidad externa ({{provider}}).',
    'An external identity was unlinked ({{provider}}).',
  ),
  PERMISSION_DENIED: T(
    'Permiso denegado',
    'Permission denied',
    'Acceso denegado a {{resource}}: faltan permisos ({{required}}).',
    'Access to {{resource}} was denied: missing permissions ({{required}}).',
  ),
  ROLE_ASSIGNED: T(
    'Rol asignado',
    'Role assigned',
    'Se asignó el rol {{role}}.',
    'Role {{role}} was assigned.',
  ),
  ROLE_REVOKED: T(
    'Rol revocado',
    'Role revoked',
    'Se revocó el rol {{role}}.',
    'Role {{role}} was revoked.',
  ),
  AUDIT_VERIFIED: T(
    'Integridad verificada',
    'Integrity verified',
    'Se verificó la integridad de la auditoría.',
    'Audit integrity was verified.',
  ),
  AUDIT_EXPORTED: T(
    'Auditoría exportada',
    'Audit exported',
    'Se exportó la auditoría a CSV.',
    'The audit log was exported to CSV.',
  ),
  AUDIT_PURGED: T(
    'Auditoría depurada',
    'Audit purged',
    'Se depuraron registros de auditoría por retención.',
    'Audit records were purged by retention.',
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
};

export function isAuditLocale(value: unknown): value is AuditLocale {
  return typeof value === 'string' && (AUDIT_LOCALES as readonly string[]).includes(value);
}

/** `users.create` → `USERS_CREATE`; `settings.reset` → `SETTINGS_RESET`. Siempre cumple `AUDIT_CODE_PATTERN`. */
export function deriveCode(action: string): string {
  const base = action
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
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
  const spec = Object.hasOwn(AUDIT_CODES, code) ? AUDIT_CODES[code] : undefined;
  if (!spec) return { code, name: fallbackName ?? code, description: '' };
  const description = spec.description[locale].replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    const value = detail?.[key];
    return value === undefined || value === null ? '' : String(value as string | number | boolean);
  });
  return { code, name: spec.name[locale], description };
}
