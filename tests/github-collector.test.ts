import { describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { authorizeScheduledCollection } from "../src/github-collector.js";

const { privateKey, publicKey } = await generateKeyPair("RS256");
const claims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "https://a3i9pecpa5hxogp2hpozah6d.ewr.prisma.build/internal/collect",
  repository_id: "1354692799",
  repository_owner_id: "1811535",
  repository: "andrewtryder/bjs-gas",
  workflow_ref: "andrewtryder/bjs-gas/.github/workflows/collect.yml@refs/heads/main",
  ref: "refs/heads/main",
  event_name: "schedule",
};

async function signed(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ ...claims, iat: now, exp: now + 300, ...overrides })
    .setProtectedHeader({ alg: "RS256" }).sign(privateKey);
  return `Bearer ${token}`;
}

describe("scheduled collector identity", () => {
  it.each(["schedule", "workflow_dispatch"])("allows %s on main", async (event_name) => {
    expect(await authorizeScheduledCollection(await signed({ event_name }), async () => publicKey)).toBe(true);
  });

  it.each([...Object.keys(claims), "exp", "iat"])("requires the expected %s", async (key) => {
    const token = await signed({ [key]: key === "exp" || key === "iat" ? 1 : "other" });
    expect(await authorizeScheduledCollection(token, async () => publicKey)).toBe(false);
  });

  it("rejects a token signed with an untrusted key", async () => {
    const other = await generateKeyPair("RS256");
    expect(await authorizeScheduledCollection(await signed(), async () => other.publicKey)).toBe(false);
  });
});
