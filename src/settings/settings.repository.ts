export interface SettingRow {
  key: string;
  value: unknown;
  updatedAt: Date;
  updatedBy: string;
}

export interface SettingHistoryRow {
  id: string;
  key: string;
  oldValue: unknown;
  newValue: unknown;
  changedBy: string;
  changedAt: Date;
  requestId: string | null;
}

export abstract class SettingsRepository {
  abstract all(): Promise<SettingRow[]>;
  abstract get(key: string): Promise<SettingRow | null>;
  /** Upsert y entrada de historial en una transacción. */
  abstract set(key: string, value: unknown, by: string, requestId?: string): Promise<SettingRow>;
  /** Borra el valor (vuelve al default) y registra el historial. `false` si no existía. */
  abstract reset(key: string, by: string, requestId?: string): Promise<boolean>;
  abstract history(key: string, limit: number, cursor?: string): Promise<SettingHistoryRow[]>;
}
