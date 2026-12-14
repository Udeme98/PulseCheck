import { Injectable, NotFoundException } from '@nestjs/common';
import { CheckStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  StatisticsQueryDto,
  StatisticsWindow,
  WINDOW_HOURS,
} from './dto/statistics-query.dto.js';

export interface MonitorStatistics {
  window: StatisticsWindow;
  windowStart: string;
  windowEnd: string;
  totalChecks: number;
  upChecks: number;
  downChecks: number;
  /** Uptime percentage rounded to two decimal places, or null when there are no checks. */
  uptimePercent: number | null;
  /** Mean response time across UP checks only, or null when there are no UP checks. */
  avgResponseTimeMs: number | null;
  minResponseTimeMs: number | null;
  maxResponseTimeMs: number | null;
}

@Injectable()
export class MonitorStatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getStatistics(
    monitorId: string,
    userId: string,
    query: StatisticsQueryDto,
  ): Promise<MonitorStatistics> {
    const monitor = await this.prisma.monitor.findFirst({
      where: { id: monitorId, userId },
      select: { id: true },
    });

    if (!monitor) {
      throw new NotFoundException('Monitor not found');
    }

    const resolvedWindow = query.window ?? StatisticsWindow.HOUR_24;

    const windowEnd = new Date();
    const windowStart = new Date(
      windowEnd.getTime() - WINDOW_HOURS[resolvedWindow] * 60 * 60 * 1000,
    );

    const [statusGroups, latencyAgg] = await Promise.all([
      this.prisma.checkResult.groupBy({
        by: ['status'],
        where: {
          monitorId,
          checkedAt: { gte: windowStart, lt: windowEnd },
        },
        _count: { _all: true },
      }),
      this.prisma.checkResult.aggregate({
        where: {
          monitorId,
          status: CheckStatus.UP,
          checkedAt: { gte: windowStart, lt: windowEnd },
          responseTimeMs: { not: null },
        },
        _avg: { responseTimeMs: true },
        _min: { responseTimeMs: true },
        _max: { responseTimeMs: true },
      }),
    ]);

    const totalChecks = statusGroups.reduce((n, r) => n + r._count._all, 0);
    const upChecks =
      statusGroups.find((r) => r.status === CheckStatus.UP)?._count._all ?? 0;
    const downChecks =
      statusGroups.find((r) => r.status === CheckStatus.DOWN)?._count._all ?? 0;

    return {
      window: resolvedWindow,
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      totalChecks,
      upChecks,
      downChecks,
      uptimePercent:
        totalChecks > 0
          ? Math.round((upChecks / totalChecks) * 10000) / 100
          : null,
      avgResponseTimeMs:
        latencyAgg._avg.responseTimeMs != null
          ? Math.round(latencyAgg._avg.responseTimeMs)
          : null,
      minResponseTimeMs: latencyAgg._min.responseTimeMs ?? null,
      maxResponseTimeMs: latencyAgg._max.responseTimeMs ?? null,
    };
  }
}
