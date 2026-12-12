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

const str = (
  key: string,
  group: string,
  description: string,
  def: string,
  max: number,
  extra: Pick<SettingDefinition, 'format'> = {},
  schema: z.ZodType<string> = z.string().max(max),
): SettingDefinition => ({
  key,
  group,
  description,
  type: 'string',
  schema,
  default: def,
  max,
  ...extra,
});

const num = (
  key: string,
  group: string,
  description: string,
  def: number,
  min: number,
  max: number,
): SettingDefinition => ({
  key,
  group,
  description,
  type: 'number',
  schema: z.number().int().min(min).max(max),
  default: def,
  min,
  max,
});

/** Claves válidas de configuración del sistema. Agregar una nueva = agregar una entrada aquí. */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  str(
    'general.appName',
    'general',
    'Nombre visible de la plataforma',
    'Konnectere',
    80,
    {},
    z.string().trim().min(1).max(80),
  ),
  str(
    'general.supportEmail',
    'general',
    'Email de soporte mostrado a los usuarios',
    'soporte@example.test',
    254,
    { format: 'email' },
    z.email().max(254),
  ),
  str('general.maintenanceBanner', 'general', 'Aviso global (vacío = sin aviso)', '', 200, {
    format: 'textarea',
  }),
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
    'security.sessionIdleMinutes',
    'security',
    'Inactividad máxima de sesión (informativo para los BFFs)',
    30,
    5,
    1440,
  ),
  num(
    'security.passwordMinLength',
    'security',
    'Largo mínimo de contraseña recomendado',
    12,
    8,
    64,
  ),
  num('audit.retentionDays', 'audit', 'Días de retención de la auditoría', 365, 30, 3650),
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
