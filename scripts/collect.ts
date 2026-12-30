// Run with Node 26 directly. Only the collection POST receives the short-lived identity token.
const API = "https://a3i9pecpa5hxogp2hpozah6d.ewr.prisma.build";
const WEB = "https://ejiib93jmwi0jbi4ui8598xn.ewr.prisma.build";

export async function collectPrices(token: string | undefined, request = fetch) {
  if (!token) throw new Error("Missing GitHub Actions identity token");

  // Never run alongside the previous deployment's built-in scheduler.
  const health = await request(`${API}/health`, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!health.ok) throw new Error(`API health returned HTTP ${health.status}`);
  const info = await health.json() as { service: string; collectionScheduler?: string; collectionInProgress: boolean };
  if (info.service !== "bjs-gas-api" || info.collectionScheduler !== "github-actions") {
    throw new Error("Deploy the GitHub Actions collector API before enabling collection");
  }
  if (info.collectionInProgress) throw new Error("Collection already running");

  // No automatic POST retries. A lost response may still have committed data.
  const response = await request(`${API}/internal/collect`, {
    method: "POST",
    redirect: "error",
    headers: { authorization: `Bearer ${token}`, "x-collection-stream": "1" },
    signal: AbortSignal.timeout(13 * 60_000),
  });
  if (!response.ok) throw new Error(`Collection returned HTTP ${response.status}`);
  const result = await response.json() as { error?: string; startedAt: string; fuelObservations: number };
  if (result.error || !result.startedAt || !(result.fuelObservations > 0)) {
    throw new Error("Collection failed or returned no observations");
  }

  const status = await request(`${API}/api/v1/status?_cb=${Date.now()}`, {
    redirect: "error",
    headers: { "cache-control": "no-cache" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!status.ok) throw new Error(`Status returned HTTP ${status.status}`);
  const report = await status.json() as { healthy: boolean; lastSuccessfulCollection?: { startedAt: string } };
  if (report.healthy !== true || report.lastSuccessfulCollection?.startedAt !== result.startedAt) {
    throw new Error("Could not verify a healthy, persisted fleet run. Check /api/v1/status");
  }
  console.log("Verified fleet collection", result.fuelObservations, "observations");

  // Prime the web cache once per successful run. Never repeat a collection
  // just because the website is slow or unavailable.
  try {
    const page = await request(WEB + "/", { redirect: "error", signal: AbortSignal.timeout(45_000) });
    if (!page.ok) throw new Error("Homepage unavailable");
    await page.text();
  } catch {
    console.warn("::warning::Prices saved, but homepage warm-up failed");
  }
}

if (import.meta.main) {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: credential } = process.env;
  if (!url || !credential) throw new Error("GitHub Actions requires id-token: write");
  const endpoint = new URL(url);
  endpoint.searchParams.set("audience", API + "/internal/collect");
  const response = await fetch(endpoint, {
    headers: { authorization: `Bearer ${credential}` },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Identity request returned HTTP ${response.status}`);
  const { value } = await response.json() as { value?: string };
  await collectPrices(value);
}
