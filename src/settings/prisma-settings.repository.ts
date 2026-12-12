import { Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import {
  SettingsRepository,
  type SettingHistoryRow,
  type SettingRow,
} from './settings.repository.js';

@Injectable()
export class PrismaSettingsRepository extends SettingsRepository {
  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  all(): Promise<SettingRow[]> {
    return this.prisma.setting.findMany();
  }

  get(key: string): Promise<SettingRow | null> {
    return this.prisma.setting.findUnique({ where: { key } });
  }

  set(key: string, value: unknown, by: string, requestId?: string): Promise<SettingRow> {
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.setting.findUnique({ where: { key } });
      const row = await tx.setting.upsert({
        where: { key },
        create: { key, value: value as Prisma.InputJsonValue, updatedBy: by },
        update: { value: value as Prisma.InputJsonValue, updatedBy: by },
      });
      await tx.settingHistory.create({
        data: {
          key,
          ...(previous ? { oldValue: previous.value as Prisma.InputJsonValue } : {}),
          newValue: value as Prisma.InputJsonValue,
          changedBy: by,
          requestId: requestId ?? null,
        },
      });
      return row;
    });
  }

  reset(key: string, by: string, requestId?: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.setting.findUnique({ where: { key } });
      if (!previous) return false;
      await tx.setting.delete({ where: { key } });
      await tx.settingHistory.create({
        data: {
          key,
          oldValue: previous.value as Prisma.InputJsonValue,
          changedBy: by,
          requestId: requestId ?? null,
        },
      });
      return true;
    });
  }

  history(key: string, limit: number, cursor?: string): Promise<SettingHistoryRow[]> {
    return this.prisma.settingHistory.findMany({
      where: { key, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
    });
  }
}
