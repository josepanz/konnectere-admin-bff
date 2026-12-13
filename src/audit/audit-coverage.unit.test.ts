import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AuditController, InternalAuditController } from './audit.controller.js';
import { AUDIT_META } from './audit.interceptor.js';
import {
  PermissionsController,
  RolesController,
  UsersController,
} from '../identity/identity.controllers.js';
import { SettingsController } from '../settings/settings.controller.js';

const MUTATING = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

/**
 * Toda mutación de admin-bff (incluidas las que reenvían a la API interna de auth) debe quedar en la auditoría
 * central: si alguien agrega un endpoint de escritura sin `@Audit`, este test falla.
 */
describe('cobertura de auditoría de mutaciones', () => {
  const controllers = [
    UsersController,
    RolesController,
    PermissionsController,
    SettingsController,
    AuditController,
  ];
  it('toda ruta POST/PUT/PATCH/DELETE tiene @Audit', () => {
    const missing: string[] = [];
    let mutations = 0;
    for (const controller of controllers) {
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = controller.prototype[name as keyof typeof controller.prototype] as unknown;
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const method = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
        if (method === undefined || !MUTATING.has(method)) continue;
        mutations += 1;
        if (!Reflect.getMetadata(AUDIT_META, handler)) missing.push(`${controller.name}.${name}`);
      }
    }
    expect(mutations).toBeGreaterThan(15);
    expect(missing).toEqual([]);
  });
  it('el ingest M2M es el propio registro de auditoría (exento)', () => {
    expect(InternalAuditController.name).toBe('InternalAuditController');
  });
});
