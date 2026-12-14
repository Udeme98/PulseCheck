import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import { PrismaClient, CheckStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';

// ---------------------------------------------------------------------------
// Guard: both DATABASE_URL (used by the NestJS app) and TEST_DATABASE_URL
// (used by the direct Prisma client for setup/teardown) must exist and must
// both point at pulsecheck_test. If they differ, the app could query the
// development database while this file seeds the test database.
// ---------------------------------------------------------------------------

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const APP_DATABASE_URL = process.env.DATABASE_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set to run E2E tests.');
}

if (!APP_DATABASE_URL) {
  throw new Error('DATABASE_URL must be set to run E2E tests.');
}

function requireTestDb(url: string, varName: string): void {
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (dbName !== 'pulsecheck_test') {
    throw new Error(
      `${varName} must point at pulsecheck_test, not "${dbName}". ` +
        'E2E tests must never run against the development database.',
    );
  }
}

requireTestDb(TEST_DATABASE_URL, 'TEST_DATABASE_URL');
requireTestDb(APP_DATABASE_URL, 'DATABASE_URL');

// ---------------------------------------------------------------------------
// Direct Prisma client targeting the test database.
// Used only for setup/teardown — the NestJS app uses its own PrismaService
// which picks up DATABASE_URL from the environment via ConfigModule.
// ---------------------------------------------------------------------------

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns a Date that is `offsetHours` hours before now. */
function hoursAgo(offsetHours: number): Date {
  return new Date(Date.now() - offsetHours * 60 * 60 * 1000);
}

/** Generates a unique email to avoid collisions across test runs. */
function uniqueEmail(label: string): string {
  return `stats-e2e-${label}-${randomUUID()}@example.com`;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('GET /monitors/:id/statistics (e2e)', () => {
  let app: INestApplication<App>;
  let jwtService: JwtService;

  // IDs and emails created during beforeAll — used in tests and cleaned up in afterAll.
  let userAId: string;
  let userAEmail: string;
  let userBId: string;
  let userBEmail: string;
  let monitorId: string;

  // ---------------------------------------------------------------------------
  // Bootstrap — real NestJS app, real JWT guard, real Prisma service.
  //
  // The app reads DATABASE_URL from the environment. E2E tests must therefore
  // be invoked with DATABASE_URL pointing at pulsecheck_test (same value as
  // TEST_DATABASE_URL). The two guards at the top of this file enforce this.
  // ---------------------------------------------------------------------------

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    const reflector = app.get(Reflector);
    app.useGlobalGuards(new JwtAuthGuard(reflector));

    jwtService = app.get(JwtService);

    await app.init();

    // ── Seed test data ──────────────────────────────────────────────────────
    //
    // Two users are created with unique emails so parallel runs do not clash.
    // User A owns the monitor; User B does not.
    //
    // All check results use timestamps well inside the 24h window (2 h ago)
    // so the tests are robust against minor clock drift and do not make
    // fragile boundary assumptions.

    const [userA, userB] = await Promise.all([
      prisma.user.create({
        data: {
          email: uniqueEmail('user-a'),
          passwordHash: 'e2e-test-hash-not-used-for-auth',
        },
      }),
      prisma.user.create({
        data: {
          email: uniqueEmail('user-b'),
          passwordHash: 'e2e-test-hash-not-used-for-auth',
        },
      }),
    ]);

    userAId = userA.id;
    userAEmail = userA.email;
    userBId = userB.id;
    userBEmail = userB.email;

    const monitor = await prisma.monitor.create({
      data: {
        name: 'E2E Statistics Monitor',
        url: 'https://stats-e2e-test.example.com',
        intervalSeconds: 300,
        status: 'PAUSED',
        nextCheckAt: new Date(),
        userId: userAId,
      },
    });

    monitorId = monitor.id;

    // Insert 5 known check results:
    //   • 4 UP  — with response times 100, 200, 300, 400 ms
    //   • 1 DOWN — no response time
    // All 5 fall ~2 h ago, well inside the 24h / 7d / 30d windows.
    const checkedAt = hoursAgo(2);

    await prisma.checkResult.createMany({
      data: [
        {
          monitorId,
          status: CheckStatus.UP,
          statusCode: 200,
          responseTimeMs: 100,
          checkedAt,
        },
        {
          monitorId,
          status: CheckStatus.UP,
          statusCode: 200,
          responseTimeMs: 200,
          checkedAt,
        },
        {
          monitorId,
          status: CheckStatus.UP,
          statusCode: 200,
          responseTimeMs: 300,
          checkedAt,
        },
        {
          monitorId,
          status: CheckStatus.UP,
          statusCode: 200,
          responseTimeMs: 400,
          checkedAt,
        },
        {
          monitorId,
          status: CheckStatus.DOWN,
          statusCode: 503,
          responseTimeMs: null,
          checkedAt,
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      // Stop the NestJS app first so the scheduler is shut down before we
      // remove the records it might otherwise try to process.
      await app?.close();

      // Delete in FK-safe order: CheckResult → Monitor → User.
      // Each delete is guarded so a partial beforeAll failure (before the ID
      // was assigned) cannot produce an undefined filter and accidentally
      // delete unrelated records.
      if (monitorId) {
        await prisma.checkResult.deleteMany({ where: { monitorId } });
        await prisma.monitor.deleteMany({ where: { id: monitorId } });
      }

      const userIds = [userAId, userBId].filter((id): id is string =>
        Boolean(id),
      );
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  // ── Token factory ──────────────────────────────────────────────────────────
  // Uses the actual email stored against each user so the token represents
  // the real user record, not an arbitrary email.

  function tokenFor(userId: string, email: string): Promise<string> {
    return jwtService.signAsync({ sub: userId, email });
  }

  // =========================================================================
  // Authentication
  // =========================================================================

  describe('authentication', () => {
    it('returns 401 when no bearer token is provided', async () => {
      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .expect(401);
    });

    it('returns 401 for a malformed / invalid token', async () => {
      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', 'Bearer this-is-not-a-valid-jwt')
        .expect(401);
    });

    it('returns 200 for a valid token belonging to the monitor owner', async () => {
      const token = await tokenFor(userAId, userAEmail);

      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });
  });

  // =========================================================================
  // Ownership
  // =========================================================================

  describe('ownership', () => {
    it("returns 404 when User B requests User A's monitor", async () => {
      const token = await tokenFor(userBId, userBEmail);

      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('returns 404 for a non-existent monitor ID', async () => {
      const token = await tokenFor(userAId, userAEmail);

      await request(app.getHttpServer())
        .get('/monitors/nonexistent-monitor-id/statistics')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });
  });

  // =========================================================================
  // Query parameter validation
  // =========================================================================

  describe('query validation', () => {
    it('returns 400 for an unrecognised window value', async () => {
      const token = await tokenFor(userAId, userAEmail);

      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics?window=5m`)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    });

    it('accepts window=24h', async () => {
      const token = await tokenFor(userAId, userAEmail);

      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics?window=24h`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });

    it('accepts window=7d', async () => {
      const token = await tokenFor(userAId, userAEmail);

      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics?window=7d`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });

    it('accepts window=30d', async () => {
      const token = await tokenFor(userAId, userAEmail);

      await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics?window=30d`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });
  });

  // =========================================================================
  // Statistics correctness
  // =========================================================================

  describe('statistics', () => {
    // Shared token for the owner — reused across the correctness tests.
    let ownerToken: string;

    beforeAll(async () => {
      ownerToken = await tokenFor(userAId, userAEmail);
    });

    it('defaults to the 24h window when no window param is supplied', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(body.window).toBe('24h');
    });

    it('echoes back the requested window', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics?window=7d`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(body.window).toBe('7d');
    });

    it('returns correct check counts matching the seeded records', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(body.totalChecks).toBe(5);
      expect(body.upChecks).toBe(4);
      expect(body.downChecks).toBe(1);
    });

    it('calculates uptime percentage correctly (4/5 = 80.00%)', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(body.uptimePercent).toBe(80);
    });

    it('calculates avg response time from UP checks only (avg of 100,200,300,400 = 250)', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(body.avgResponseTimeMs).toBe(250);
    });

    it('returns correct min and max response times from UP checks only', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(body.minResponseTimeMs).toBe(100);
      expect(body.maxResponseTimeMs).toBe(400);
    });

    it('returns valid ISO 8601 windowStart and windowEnd', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(new Date(body.windowStart).toISOString()).toBe(body.windowStart);
      expect(new Date(body.windowEnd).toISOString()).toBe(body.windowEnd);
    });

    it('windowEnd minus windowStart equals exactly 24 hours for the 24h window', async () => {
      const { body } = await request(app.getHttpServer())
        .get(`/monitors/${monitorId}/statistics?window=24h`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      const durationMs =
        new Date(body.windowEnd).getTime() -
        new Date(body.windowStart).getTime();

      expect(durationMs).toBe(24 * 60 * 60 * 1000);
    });

    it('returns null uptime and response-time metrics for a monitor with no checks in window', async () => {
      // Create a fresh monitor with no check results.
      const emptyMonitor = await prisma.monitor.create({
        data: {
          name: 'Empty statistics monitor',
          url: 'https://empty-stats-e2e-test.example.com',
          intervalSeconds: 300,
          status: 'PAUSED',
          nextCheckAt: new Date(),
          userId: userAId,
        },
      });

      try {
        const { body } = await request(app.getHttpServer())
          .get(`/monitors/${emptyMonitor.id}/statistics`)
          .set('Authorization', `Bearer ${ownerToken}`)
          .expect(200);

        expect(body.totalChecks).toBe(0);
        expect(body.upChecks).toBe(0);
        expect(body.downChecks).toBe(0);
        expect(body.uptimePercent).toBeNull();
        expect(body.avgResponseTimeMs).toBeNull();
        expect(body.minResponseTimeMs).toBeNull();
        expect(body.maxResponseTimeMs).toBeNull();
      } finally {
        await prisma.monitor.delete({ where: { id: emptyMonitor.id } });
      }
    });
  });
});
