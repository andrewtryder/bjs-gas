import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { collectPrices } from "../scripts/collect.js";
import { streamCollection } from "../src/api/collection-stream.js";

const health = { service: "bjs-gas-api", collectionScheduler: "github-actions" };
const startedAt = "2026-12-01T14:17:01.000Z";
const summary = { startedAt, fuelObservations: 511 };
const status = { healthy: true, lastSuccessfulCollection: { startedAt } };
const json = (value: unknown) => new Response(JSON.stringify(value));

describe("production collection", () => {
  it("schedules one production workflow every two hours without staging", () => {
    const yaml = readFileSync(".github/workflows/collect.yml", "utf8");
    expect(yaml).toContain('cron: "17 */2 * * *"');
    expect(yaml).toContain("github.ref == 'refs/heads/main'");
    expect(yaml).toContain("id-token: write");
    expect(yaml).not.toContain("secrets.");
    expect(existsSync(".github/workflows/deploy-staging.yml")).toBe(false);
  });

  it("authenticates only the POST, checks the saved run, then warms the site once", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(health))
      .mockResolvedValueOnce(streamCollection(Promise.resolve(json(summary))))
      .mockResolvedValueOnce(json(status))
      .mockResolvedValueOnce(new Response("homepage"));
    await collectPrices("test", request);
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/health", "/internal/collect", "/api/v1/status", "/",
    ]);
    expect(request.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization")))
      .toEqual([null, "Bearer test", null, null]);
    expect(request.mock.calls[1]?.[1]).toMatchObject({ method: "POST", redirect: "error" });
  });

  it("fails closed without credentials or on a deployment with a built-in scheduler", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ service: health.service }));
    await expect(collectPrices("", request)).rejects.toThrow("identity token");
    await expect(collectPrices("test", request)).rejects.toThrow("Deploy");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([new Response(null, { status: 409 }), json({ error: "collection_failed" }),
    json({ ...summary, fuelObservations: 0 })])("never retries a failed collection", async (response) => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json(health)).mockResolvedValueOnce(response);
    await expect(collectPrices("test", request)).rejects.toThrow("Collection");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects an older healthy run", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json(health))
      .mockResolvedValueOnce(json(summary))
      .mockResolvedValueOnce(json({ healthy: true, lastSuccessfulCollection: { startedAt: "older" } }));
    await expect(collectPrices("test", request)).rejects.toThrow("verify");
  });

  it("sends whitespace during long runs and clears the heartbeat on completion", async () => {
    vi.useFakeTimers();
    try {
      let finish!: (res: Response) => void;
      const pending = new Promise<Response>((resolve) => { finish = resolve; });
      const reader = streamCollection(pending).body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toBe("\n");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(decoder.decode((await reader.read()).value)).toBe("\n");
      finish(json(summary));
      expect(JSON.parse(decoder.decode((await reader.read()).value))).toEqual(summary);
      expect((await reader.read()).done).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
