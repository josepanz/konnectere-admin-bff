import { z } from 'zod';

export type SettingType = 'string' | 'number' | 'boolean' | 'enum';

export interface SettingDefinition {
  key: string;
  group: string;
  description: string;
  type: SettingType;
  schema: z.ZodType<string | number | boolean>;
  default: string | number | boolean;
  /** Pista para el formulario: `email`, `url`, `textarea`. */
  format?: 'email' | 'url' | 'textarea';
  options?: readonly string[];
  min?: number;
  max?: number;
}

interface SettingHead {
  key: string;
  group: string;
  description: string;
}

const str = (
  head: SettingHead,
  spec: {
    def: string;
    max: number;
    format?: SettingDefinition['format'];
    schema?: z.ZodType<string>;
  },
): SettingDefinition => ({
  ...head,
  type: 'string',
  schema: spec.schema ?? z.string().max(spec.max),
  default: spec.def,
  max: spec.max,
  ...(spec.format ? { format: spec.format } : {}),
});

const num = (
  head: SettingHead,
  spec: { def: number; min: number; max: number },
): SettingDefinition => ({
  ...head,
  type: 'number',
  schema: z.number().int().min(spec.min).max(spec.max),
  default: spec.def,
  min: spec.min,
  max: spec.max,
});

/** Claves válidas de configuración del sistema. Agregar una nueva = agregar una entrada aquí. */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  str(
    { key: 'general.appName', group: 'general', description: 'Nombre visible de la plataforma' },
    { def: 'Konnectere', max: 80, schema: z.string().trim().min(1).max(80) },
  ),
  str(
    {
      key: 'general.supportEmail',
      group: 'general',
      description: 'Email de soporte mostrado a los usuarios',
    },
    { def: 'soporte@example.test', max: 254, format: 'email', schema: z.email().max(254) },
  ),
  str(
    {
      key: 'general.maintenanceBanner',
      group: 'general',
      description: 'Aviso global (vacío = sin aviso)',
    },
    { def: '', max: 200, format: 'textarea' },
  ),
  {
    key: 'general.defaultLocale',
    group: 'general',
    description: 'Idioma por defecto de la interfaz',
    type: 'enum',
    schema: z.enum(['es', 'en']),
    default: 'es',
    options: ['es', 'en'],
  },
  num(
    {
      key: 'security.sessionIdleMinutes',
      group: 'security',
      description: 'Inactividad máxima de sesión (la aplica auth-bff vía /internal/settings)',
    },
    { def: 30, min: 5, max: 1440 },
  ),
  num(
    {
      key: 'security.passwordMinLength',
      group: 'security',
      description: 'Largo mínimo de contraseña (lo aplica auth-bff vía /internal/settings)',
    },
    { def: 12, min: 8, max: 64 },
  ),
  num(
    {
      key: 'audit.retentionDays',
      group: 'audit',
      description: 'Días de retención de la auditoría (purga programada en admin-bff)',
    },
    { def: 365, min: 30, max: 3650 },
  ),
  {
    key: 'features.betaModules',
    group: 'features',
    description: 'Habilita módulos en beta',
    type: 'boolean',
    schema: z.boolean(),
    default: false,
  },
];

export const definitionOf = (key: string): SettingDefinition | undefined =>
  SETTING_DEFINITIONS.find((d) => d.key === key);
