import { isPermission } from '@konnectere/contracts';
import { z } from 'zod';

export const permissionName = z
  .string()
  .max(128)
  .refine(isPermission, 'formato inválido: debe ser modulo:recurso.accion o platform:admin');

const text = (max: number) => z.string().trim().min(1).max(max);
const username = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/, 'sólo letras, dígitos, punto, guion y guion bajo');

export const idParam = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const userListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(128).optional(),
});

export const createUserBody = z
  .object({
    email: z.email().max(254).optional(),
    username: username.optional(),
    displayName: text(128).optional(),
    password: z.string().min(1).max(256).optional(),
    invite: z.boolean().default(false),
    roleIds: z.array(idParam).max(50).default([]),
  })
  .refine((v) => v.email || v.username, 'se requiere email o username')
  .refine(
    (v) => (v.password ? !v.invite : v.invite),
    'indicar `password` o `invite: true`, no ambos',
  )
  .refine((v) => !v.invite || v.email, 'la invitación requiere email');

export const updateUserBody = z
  .object({
    email: z.email().max(254).nullable().optional(),
    username: username.nullable().optional(),
    displayName: text(128).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'sin cambios');

export const forceResetBody = z.object({ revokeSessions: z.boolean().default(true) });

export const eventsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(128).optional(),
});

export const createRoleBody = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'sólo letras, dígitos, punto, guion y guion bajo'),
  description: text(256).optional(),
  permissionIds: z.array(idParam).max(500).default([]),
});

export const updateRoleBody = z
  .object({
    name: createRoleBody.shape.name.optional(),
    description: text(256).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'sin cambios');

export const setRolePermissionsBody = z.object({ permissionIds: z.array(idParam).max(500) });

export const createPermissionBody = z.object({
  name: permissionName,
  description: text(256).optional(),
});

export const updatePermissionBody = z
  .object({ name: permissionName.optional(), description: text(256).nullable().optional() })
  .refine((v) => Object.keys(v).length > 0, 'sin cambios');
