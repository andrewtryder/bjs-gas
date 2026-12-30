import { streamCollection } from "./api/collection-stream.js";
import { Hono } from "hono";
import type { PrismaClient } from "./generated/prisma/client.js";
import { authorizeScheduledCollection } from "./github-collector.js";
import { authorizeCollector } from "./auth.js";
import {
  getCollectionLockState,
  isCollectionInProgress,
  loadGasClubs,
  runCollection,
} from "./collector.js";
import { getNearbyStations, getStationHistory, getStationWithPrices, listStationsWithPrices } from "./api/stations.js";
import { getCollectionStatus, type StatusPayload } from "./api/status.js";
import { createAnalyticsRouter } from "./api/analytics.js";
import {
  type ConcurrencyLimiter,
  LimiterOverloadError,
  analyticsLimiter,
  publicDbLimiter,
} from "./api/limiter.js";
import { isPrismaPoolTimeout, prismaPoolTimeoutBody } from "./api/errors.js";
import { isClosedConnectionError } from "./persistence/transaction-policy.js";
import { fetchClubFuel } from "./fuel/client.js";
import { reportApiError } from "./honeybadger.js";

export const SERVICE_NAME = "bjs-gas-api";
export const SERVICE_VERSION = "0.1.0";
/** Injected at `bun build` via --define; falls back for local/dev. */
export const BUILD_REVISION =
  typeof process !== "undefined" && process.env.BUILD_REVISION
    ? process.env.BUILD_REVISION
    : "dev";
/** Injected at build time; true when worktree differed from HEAD at build. */
export const BUILD_DIRTY =
  typeof process !== "undefined" && process.env.BUILD_DIRTY === "true";

export type AppEnv = {
  prisma: PrismaClient;
  collectorSecret: string;
  honeybadgerApiKey?: string | undefined;
  dbLimiter?: ConcurrencyLimiter | undefined;
  analyticsLimiter?: ConcurrencyLimiter | undefined;
};

export function createApp(env: AppEnv): Hono {
  const app = new Hono();
  const dbLimiter = env.dbLimiter ?? publicDbLimiter;
  const analyticsLimiterInstance = env.analyticsLimiter ?? analyticsLimiter;

  app.onError((err, c) => {
    if (err instanceof LimiterOverloadError) {
      console.warn(
        JSON.stringify({
          event: "database_overloaded",
          route: c.req.path,
          method: c.req.method,
          reason: err.code,
          message: err.message,
          poolPressure: {
            activeDb: dbLimiter.activeCount,
            waitingDb: dbLimiter.waitingCount,
            activeAnalytics: analyticsLimiterInstance.activeCount,
            waitingAnalytics: analyticsLimiterInstance.waitingCount,
          },
        }),
      );
      const message =
        err.code === "EXECUTION_TIMEOUT"
          ? "Database query execution timed out. Please retry."
          : "Database admission queue full or timed out. Please retry.";
      return c.json(
        {
          error: "database_overloaded",
          code: "503",
          reason: err.code,
          message,
        },
        503,
      );
    }

    if (isPrismaPoolTimeout(err)) {
      console.error(
        JSON.stringify({
          event: "prisma_pool_timeout_p2024",
          route: c.req.path,
          method: c.req.method,
          queryCategory: "operational",
          code: "P2024",
          message: err instanceof Error ? err.message : String(err),
          poolPressure: {
            activeDb: dbLimiter.activeCount,
            waitingDb: dbLimiter.waitingCount,
            activeAnalytics: analyticsLimiterInstance.activeCount,
            waitingAnalytics: analyticsLimiterInstance.waitingCount,
          },
        }),
      );
      reportApiError(err, {
        route: c.req.path,
        method: c.req.method,
        statusCode: 503,
      });
      return c.json(prismaPoolTimeoutBody, 503);
    }

    const status =
      "status" in err && typeof err.status === "number" ? err.status : 500;
    if (status >= 500) {
      reportApiError(err, {
        route: c.req.path,
        method: c.req.method,
        statusCode: status,
      });
    }
    console.error("API error caught:", err);
    return c.json({ error: "internal_server_error" }, 500);
  });

  app.get("/health", (c) => {
    const gasClubs = loadGasClubs();
    const lock = getCollectionLockState();
    c.header("Cache-Control", "no-store");
    return c.json({
      ok: true,
      service: SERVICE_NAME,
      collectionScheduler: "github-actions",
      configuredGasClubs: gasClubs.length,
      time: new Date().toISOString(),
      version: SERVICE_VERSION,
      revision: BUILD_REVISION,
      dirty: BUILD_DIRTY || BUILD_REVISION.endsWith("-dirty"),
      collectionInProgress: lock.inProgress,
      collectionLock: {
        inProgress: lock.inProgress,
        startedAt: lock.startedAt,
        ageSeconds: lock.ageSeconds,
        overExpectedDuration: lock.overExpectedDuration,
        stale: lock.stale,
      },
    });
  });

  /**
   * Phase-1 / ops probe: prove Prisma Compute egress to eisapi without collecting.
   * Auth required. Does not touch Postgres.
   */
  app.get("/internal/probe/fuel/:clubNumber", async (c) => {
    if (!authorizeCollector(c.req.header("authorization"), env.collectorSecret)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const clubNumber = Number.parseInt(c.req.param("clubNumber"), 10);
    if (!Number.isFinite(clubNumber)) {
      return c.json({ error: "invalid_club_number" }, 400);
    }
    const observedAt = new Date().toISOString();
    const started = Date.now();
    const result = await fetchClubFuel(clubNumber, observedAt);
    return c.json({
      clubNumber,
      durationMs: Date.now() - started,
      observedAt,
      result,
    });
  });

  app.post("/internal/collect", async (c) => {
    const auth = c.req.header("authorization");
    if (!authorizeCollector(auth, env.collectorSecret) && !(await authorizeScheduledCollection(auth))) {
      return c.json({ error: "unauthorized" }, 401);
    }
    if (isCollectionInProgress()) {
      return c.json({ error: "collection_in_progress" }, 409);
    }
    const collect = async () => {
      try {
        const result = await runCollection({ prisma: env.prisma });
        return c.json(result);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "COLLECTION_IN_PROGRESS") {
          return c.json({ error: "collection_in_progress" }, 409);
        }
        reportApiError(error, {
          route: "/internal/collect",
          method: "POST",
          statusCode: 500,
        });
        console.error(
          JSON.stringify({
            event: "gas_collection_error",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return c.json({ error: "collection_failed" }, 500);
      }
    };
    return c.req.header("x-collection-stream") === "1"
      ? streamCollection(collect())
      : collect();
  });

  async function runReadWithClosedConnectionRetry<T>(
    event: string,
    route: string,
    method: string,
    query: () => Promise<T>,
  ): Promise<T> {
    try {
      return await dbLimiter.run(query);
    } catch (error) {
      // Read-only GETs: retry once if an idle pooled socket was closed (P1017).
      // Do not retry unrelated Prisma errors (including P2024 pool timeouts).
      if (!isClosedConnectionError(error)) throw error;
      console.warn(
        JSON.stringify({
          event,
          route,
          method,
          code: "P1017",
        }),
      );
      // Do not call $disconnect() on the shared PrismaClient during concurrent
      // requests; pg.Pool discards the broken socket and acquires a fresh one.
      return await dbLimiter.run(query);
    }
  }

  app.get("/api/v1/status", async (c) => {
    const payload: StatusPayload = await runReadWithClosedConnectionRetry(
      "status_read_connection_retry",
      c.req.path,
      c.req.method,
      () => getCollectionStatus(env.prisma),
    );
    // Status must stay highly fresh while diagnosing collector/scheduler health.
    c.header("Cache-Control", "public, max-age=15, s-maxage=15, stale-while-revalidate=30");
    return c.json(payload);
  });

  app.get("/api/v1/stations", async (c) => {
    const payload = await runReadWithClosedConnectionRetry(
      "stations_read_connection_retry",
      c.req.path,
      c.req.method,
      () => listStationsWithPrices(env.prisma),
    );
    // Two-hour collector → ~5 minute CDN cache is safe; avoid longer stale windows.
    c.header("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=60");
    return c.json(payload);
  });

  app.get("/api/v1/stations/:clubNumber", async (c) => {
    const clubNumber = Number.parseInt(c.req.param("clubNumber"), 10);
    if (!Number.isFinite(clubNumber)) {
      return c.json({ error: "invalid_club_number" }, 400);
    }
    const station = await dbLimiter.run(() => getStationWithPrices(env.prisma, clubNumber));
    if (!station) return c.json({ error: "not_found" }, 404);
    c.header("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=60");
    return c.json({ generatedAt: new Date().toISOString(), station });
  });

  app.get("/api/v1/stations/:clubNumber/history", async (c) => {
    const clubNumber = Number.parseInt(c.req.param("clubNumber"), 10);
    if (!Number.isFinite(clubNumber)) {
      return c.json({ error: "invalid_club_number" }, 400);
    }
    const limitRaw = c.req.query("limit");
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 500;
    const historyData = await dbLimiter.run(async () => {
      const club = await env.prisma.club.findUnique({ where: { clubNumber } });
      if (!club) return null;
      const history = await getStationHistory(env.prisma, clubNumber, {
        limit: Number.isFinite(limit) ? limit : 500,
      });
      return { clubNumber, history };
    });
    if (!historyData) return c.json({ error: "not_found" }, 404);
    c.header("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=120");
    return c.json(historyData);
  });

  app.get("/api/v1/stations/:clubNumber/nearby", async (c) => {
    const clubNumber = Number.parseInt(c.req.param("clubNumber"), 10);
    if (!Number.isFinite(clubNumber)) {
      return c.json({ error: "invalid_club_number" }, 400);
    }
    const limitRaw = c.req.query("limit");
    const milesRaw = c.req.query("miles");
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 5;
    const maxMiles = milesRaw ? Number.parseFloat(milesRaw) : undefined;

    const result = await dbLimiter.run(() =>
      getNearbyStations(env.prisma, clubNumber, {
        limit: Number.isFinite(limit) ? limit : 5,
        maxMiles: maxMiles != null && Number.isFinite(maxMiles) ? maxMiles : undefined,
      }),
    );

    if (!result) return c.json({ error: "not_found" }, 404);

    c.header("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=60");
    return c.json({
      generatedAt: new Date().toISOString(),
      clubNumber,
      station: result.targetStation,
      nearby: result.nearby,
    });
  });

  app.route(
    "/api/v1/analytics",
    createAnalyticsRouter(env.prisma, analyticsLimiterInstance, dbLimiter),
  );

  return app;
}
