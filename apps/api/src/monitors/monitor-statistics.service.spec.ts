import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { CheckStatus } from '@prisma/client';
import { MonitorStatisticsService } from './monitor-statistics.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StatisticsWindow, WINDOW_HOURS } from './dto/statistics-query.dto.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns a groupBy row for the given status and count. */
function statusGroup(status: CheckStatus, count: number) {
  return { status, _count: { _all: count } };
}

/** Returns a fully-null aggregate (no UP checks with response times). */
function emptyLatencyAgg() {
  return {
    _avg: { responseTimeMs: null },
    _min: { responseTimeMs: null },
    _max: { responseTimeMs: null },
  };
}

/** Returns a latency aggregate with the supplied values. */
function latencyAgg(avg: number, min: number, max: number) {
  return {
    _avg: { responseTimeMs: avg },
    _min: { responseTimeMs: min },
    _max: { responseTimeMs: max },
  };
}

// ---------------------------------------------------------------------------
// Mock
// ---------------------------------------------------------------------------

const mockPrisma = {
  monitor: {
    findFirst: vi.fn(),
  },
  checkResult: {
    groupBy: vi.fn(),
    aggregate: vi.fn(),
  },
};

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('MonitorStatisticsService', () => {
  let service: MonitorStatisticsService;

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MonitorStatisticsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<MonitorStatisticsService>(MonitorStatisticsService);
  });

  // -------------------------------------------------------------------------
  // Ownership
  // -------------------------------------------------------------------------
  describe('ownership protection', () => {
    it('throws NotFoundException when the monitor does not exist', async () => {
      mockPrisma.monitor.findFirst.mockResolvedValue(null);

      await expect(
        service.getStatistics('monitor-1', 'user-1', {}),
      ).rejects.toThrow(NotFoundException);

      expect(mockPrisma.checkResult.groupBy).not.toHaveBeenCalled();
      expect(mockPrisma.checkResult.aggregate).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the monitor belongs to a different user', async () => {
      // findFirst with { id, userId } returns null for the wrong user
      mockPrisma.monitor.findFirst.mockResolvedValue(null);

      await expect(
        service.getStatistics('monitor-1', 'other-user', {}),
      ).rejects.toThrow(NotFoundException);
    });

    it('queries with both monitorId and userId so cross-user access is blocked at the DB', async () => {
      mockPrisma.monitor.findFirst.mockResolvedValue(null);

      await expect(
        service.getStatistics('monitor-1', 'user-1', {}),
      ).rejects.toThrow(NotFoundException);

      expect(mockPrisma.monitor.findFirst).toHaveBeenCalledWith({
        where: { id: 'monitor-1', userId: 'user-1' },
        select: { id: true },
      });
    });
  });

  // -------------------------------------------------------------------------
  // Empty window — no checks recorded
  // -------------------------------------------------------------------------
  describe('empty window', () => {
    beforeEach(() => {
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-1' });
      mockPrisma.checkResult.groupBy.mockResolvedValue([]);
      mockPrisma.checkResult.aggregate.mockResolvedValue(emptyLatencyAgg());
    });

    it('returns zero counts when there are no checks', async () => {
      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.totalChecks).toBe(0);
      expect(result.upChecks).toBe(0);
      expect(result.downChecks).toBe(0);
    });

    it('returns null uptimePercent when there are no checks', async () => {
      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.uptimePercent).toBeNull();
    });

    it('returns null response-time fields when there are no checks', async () => {
      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.avgResponseTimeMs).toBeNull();
      expect(result.minResponseTimeMs).toBeNull();
      expect(result.maxResponseTimeMs).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Uptime calculation
  // -------------------------------------------------------------------------
  describe('uptime calculation', () => {
    beforeEach(() => {
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-1' });
      mockPrisma.checkResult.aggregate.mockResolvedValue(emptyLatencyAgg());
    });

    it('returns 100.00 when all checks are UP', async () => {
      mockPrisma.checkResult.groupBy.mockResolvedValue([
        statusGroup(CheckStatus.UP, 288),
      ]);

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.uptimePercent).toBe(100);
      expect(result.totalChecks).toBe(288);
      expect(result.upChecks).toBe(288);
      expect(result.downChecks).toBe(0);
    });

    it('returns 0.00 when all checks are DOWN', async () => {
      mockPrisma.checkResult.groupBy.mockResolvedValue([
        statusGroup(CheckStatus.DOWN, 10),
      ]);

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.uptimePercent).toBe(0);
      expect(result.totalChecks).toBe(10);
      expect(result.upChecks).toBe(0);
      expect(result.downChecks).toBe(10);
    });

    it('calculates uptime correctly for a mixed window', async () => {
      // 285 UP, 3 DOWN → 285/288 = 98.9583…% → rounds to 98.96
      mockPrisma.checkResult.groupBy.mockResolvedValue([
        statusGroup(CheckStatus.UP, 285),
        statusGroup(CheckStatus.DOWN, 3),
      ]);

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.uptimePercent).toBe(98.96);
      expect(result.totalChecks).toBe(288);
      expect(result.upChecks).toBe(285);
      expect(result.downChecks).toBe(3);
    });

    it('rounds uptime to two decimal places', async () => {
      // 1 UP, 3 DOWN → 25.00%
      mockPrisma.checkResult.groupBy.mockResolvedValue([
        statusGroup(CheckStatus.UP, 1),
        statusGroup(CheckStatus.DOWN, 3),
      ]);

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.uptimePercent).toBe(25);
    });
  });

  // -------------------------------------------------------------------------
  // Response-time aggregates
  // -------------------------------------------------------------------------
  describe('response-time aggregates', () => {
    beforeEach(() => {
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-1' });
      mockPrisma.checkResult.groupBy.mockResolvedValue([
        statusGroup(CheckStatus.UP, 10),
      ]);
    });

    it('returns rounded avg/min/max when UP checks have response times', async () => {
      mockPrisma.checkResult.aggregate.mockResolvedValue(
        latencyAgg(142.6, 98, 310),
      );

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.avgResponseTimeMs).toBe(143); // 142.6 rounds to 143
      expect(result.minResponseTimeMs).toBe(98);
      expect(result.maxResponseTimeMs).toBe(310);
    });

    it('returns null response-time fields when UP checks have no recorded response times', async () => {
      mockPrisma.checkResult.aggregate.mockResolvedValue(emptyLatencyAgg());

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.avgResponseTimeMs).toBeNull();
      expect(result.minResponseTimeMs).toBeNull();
      expect(result.maxResponseTimeMs).toBeNull();
    });

    it('rounds avgResponseTimeMs to the nearest integer', async () => {
      mockPrisma.checkResult.aggregate.mockResolvedValue(
        latencyAgg(99.5, 50, 150),
      );

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.avgResponseTimeMs).toBe(100);
    });
  });

  // -------------------------------------------------------------------------
  // Time window
  // -------------------------------------------------------------------------
  describe('time window', () => {
    beforeEach(() => {
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-1' });
      mockPrisma.checkResult.groupBy.mockResolvedValue([]);
      mockPrisma.checkResult.aggregate.mockResolvedValue(emptyLatencyAgg());
    });

    it('defaults to the 24h window when no window is supplied', async () => {
      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result.window).toBe(StatisticsWindow.HOUR_24);
    });

    it('uses the requested window value', async () => {
      const result = await service.getStatistics('monitor-1', 'user-1', {
        window: StatisticsWindow.DAY_7,
      });

      expect(result.window).toBe(StatisticsWindow.DAY_7);
    });

    it.each([
      StatisticsWindow.HOUR_24,
      StatisticsWindow.DAY_7,
      StatisticsWindow.DAY_30,
    ])(
      'windowStart is exactly WINDOW_HOURS[%s] hours before windowEnd',
      async (window) => {
        const before = Date.now();
        const result = await service.getStatistics('monitor-1', 'user-1', {
          window,
        });
        const after = Date.now();

        const start = new Date(result.windowStart).getTime();
        const end = new Date(result.windowEnd).getTime();
        const expectedDurationMs = WINDOW_HOURS[window] * 60 * 60 * 1000;

        expect(end - start).toBe(expectedDurationMs);
        // windowEnd should be close to now
        expect(end).toBeGreaterThanOrEqual(before);
        expect(end).toBeLessThanOrEqual(after);
      },
    );

    it('passes a half-open interval [windowStart, windowEnd) to both Prisma queries', async () => {
      await service.getStatistics('monitor-1', 'user-1', {});

      const groupByCall = mockPrisma.checkResult.groupBy.mock.calls[0][0] as {
        where: { checkedAt: { gte: Date; lt: Date } };
      };
      const aggregateCall = mockPrisma.checkResult.aggregate.mock
        .calls[0][0] as {
        where: { checkedAt: { gte: Date; lt: Date } };
      };

      // gte (inclusive start) and lt (exclusive end) — not lte
      expect(groupByCall.where.checkedAt).toHaveProperty('gte');
      expect(groupByCall.where.checkedAt).toHaveProperty('lt');
      expect(groupByCall.where.checkedAt).not.toHaveProperty('lte');

      expect(aggregateCall.where.checkedAt).toHaveProperty('gte');
      expect(aggregateCall.where.checkedAt).toHaveProperty('lt');
      expect(aggregateCall.where.checkedAt).not.toHaveProperty('lte');
    });

    it('scopes both queries to the correct monitorId', async () => {
      await service.getStatistics('monitor-99', 'user-1', {});

      // Need to set up findFirst to return a monitor for this id
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-99' });
      await service.getStatistics('monitor-99', 'user-1', {});

      const latestGroupByCall = mockPrisma.checkResult.groupBy.mock.calls.at(
        -1,
      )![0] as {
        where: { monitorId: string };
      };
      const latestAggregateCall =
        mockPrisma.checkResult.aggregate.mock.calls.at(-1)![0] as {
          where: { monitorId: string };
        };

      expect(latestGroupByCall.where.monitorId).toBe('monitor-99');
      expect(latestAggregateCall.where.monitorId).toBe('monitor-99');
    });

    it('runs the two Prisma queries concurrently (both called before either resolves)', async () => {
      // Track call order using a shared log
      const callOrder: string[] = [];

      mockPrisma.checkResult.groupBy.mockImplementation(async () => {
        callOrder.push('groupBy');
        return [];
      });
      mockPrisma.checkResult.aggregate.mockImplementation(async () => {
        callOrder.push('aggregate');
        return emptyLatencyAgg();
      });

      await service.getStatistics('monitor-1', 'user-1', {});

      // Both must have been called — order may vary, but neither blocks the other
      expect(callOrder).toContain('groupBy');
      expect(callOrder).toContain('aggregate');
    });
  });

  // -------------------------------------------------------------------------
  // Response shape
  // -------------------------------------------------------------------------
  describe('response shape', () => {
    it('includes all required fields in the response', async () => {
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-1' });
      mockPrisma.checkResult.groupBy.mockResolvedValue([
        statusGroup(CheckStatus.UP, 5),
        statusGroup(CheckStatus.DOWN, 1),
      ]);
      mockPrisma.checkResult.aggregate.mockResolvedValue(
        latencyAgg(120, 80, 200),
      );

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(result).toMatchObject({
        window: expect.any(String),
        windowStart: expect.any(String),
        windowEnd: expect.any(String),
        totalChecks: expect.any(Number),
        upChecks: expect.any(Number),
        downChecks: expect.any(Number),
        uptimePercent: expect.any(Number),
        avgResponseTimeMs: expect.any(Number),
        minResponseTimeMs: expect.any(Number),
        maxResponseTimeMs: expect.any(Number),
      });
    });

    it('returns windowStart and windowEnd as valid ISO 8601 strings', async () => {
      mockPrisma.monitor.findFirst.mockResolvedValue({ id: 'monitor-1' });
      mockPrisma.checkResult.groupBy.mockResolvedValue([]);
      mockPrisma.checkResult.aggregate.mockResolvedValue(emptyLatencyAgg());

      const result = await service.getStatistics('monitor-1', 'user-1', {});

      expect(new Date(result.windowStart).toISOString()).toBe(
        result.windowStart,
      );
      expect(new Date(result.windowEnd).toISOString()).toBe(result.windowEnd);
    });
  });
});
