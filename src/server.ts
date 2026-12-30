import { createApp } from "./app.ts";
import { createPrismaClient, disconnectPrismaClient } from "./db.ts";
import { initApiHoneybadger } from "./honeybadger.ts";
import service from "./service.ts";

const { db } = service.load();
const input = service.input();
const collectorSecret = input.collectorSecret.expose();
const honeybadgerApiKey = input.honeybadgerApiKey
  ? input.honeybadgerApiKey.expose()
  : undefined;

if (honeybadgerApiKey) {
  initApiHoneybadger(honeybadgerApiKey);
}

const prisma = createPrismaClient(db.url);
// Pre-warm database connection on startup to avoid cold-start query timeouts
prisma.$connect().catch((err) => {
  console.warn(
    JSON.stringify({
      event: "database_prewarm_failed",
      error: err instanceof Error ? err.message : String(err),
    }),
  );
});

const app = createApp({
  prisma,
  collectorSecret,
  honeybadgerApiKey,
});

Bun.serve({
  port: service.port(),
  hostname: "0.0.0.0",
  idleTimeout: 30,
  async fetch(req) {
    return app.fetch(req);
  },
});

console.log(
  JSON.stringify({
    event: "bjs_gas_api_started",
    port: service.port(),
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void disconnectPrismaClient(prisma).finally(() => process.exit(0));
  });
}
