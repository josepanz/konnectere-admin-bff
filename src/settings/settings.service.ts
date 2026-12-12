import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Page } from '../common/pagination.js';
import {
  SETTING_DEFINITIONS,
  type SettingDefinition,
  definitionOf,
} from './settings.definitions.js';
import { SettingsRepository, type SettingRow } from './settings.repository.js';

export interface SettingView {
  key: string;
  group: string;
  description: string;
  type: SettingDefinition['type'];
  format?: SettingDefinition['format'];
  options?: readonly string[];
  min?: number;
  max?: number;
  default: string | number | boolean;
  value: string | number | boolean;
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface SettingHistoryView {
  id: string;
  key: string;
  oldValue: unknown;
  newValue: unknown;
  changedBy: string;
  changedAt: string;
  requestId: string | null;
}

function view(def: SettingDefinition, row: SettingRow | null | undefined): SettingView {
  return {
    key: def.key,
    group: def.group,
    description: def.description,
    type: def.type,
    ...(def.format ? { format: def.format } : {}),
    ...(def.options ? { options: def.options } : {}),
    ...(def.min !== undefined ? { min: def.min } : {}),
    ...(def.max !== undefined ? { max: def.max } : {}),
    default: def.default,
    value: (row ? row.value : def.default) as string | number | boolean,
    isDefault: !row,
    updatedAt: row ? row.updatedAt.toISOString() : null,
    updatedBy: row ? row.updatedBy : null,
  };
}

@Injectable()
export class SettingsService {
  constructor(private readonly repo: SettingsRepository) {}

  private definition(key: string): SettingDefinition {
    const def = definitionOf(key);
    if (!def) throw new NotFoundException(`Setting desconocido: ${key}`);
    return def;
  }

  async list(): Promise<SettingView[]> {
    const rows = new Map((await this.repo.all()).map((r) => [r.key, r]));
    return SETTING_DEFINITIONS.map((def) => view(def, rows.get(def.key)));
  }

  /** Mapa clave -> valor efectivo (para otros servicios). */
  async effective(): Promise<Record<string, string | number | boolean>> {
    return Object.fromEntries((await this.list()).map((s) => [s.key, s.value]));
  }

  async get(key: string): Promise<SettingView> {
    return view(this.definition(key), await this.repo.get(key));
  }

  async set(key: string, value: unknown, by: string, requestId?: string): Promise<SettingView> {
    const def = this.definition(key);
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((issue) => `value: ${issue.message}`));
    }
    return view(def, await this.repo.set(key, parsed.data, by, requestId));
  }

  async reset(key: string, by: string, requestId?: string): Promise<SettingView> {
    const def = this.definition(key);
    await this.repo.reset(key, by, requestId);
    return view(def, null);
  }

  async history(key: string, limit: number, cursor?: string): Promise<Page<SettingHistoryView>> {
    this.definition(key);
    const rows = await this.repo.history(key, limit + 1, cursor);
    const items = rows.slice(0, limit);
    return {
      items: items.map((r) => ({ ...r, changedAt: r.changedAt.toISOString() })),
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    };
  }
}
