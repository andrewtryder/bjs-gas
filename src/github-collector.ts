import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const issuer = "https://token.actions.githubusercontent.com";
const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks`));
const repository = "andrewtryder/bjs-gas";
const ref = "refs/heads/main";

// Only grant permission to trigger a fleet run. The probe and deployment
// smoke tests use the existing secret, which never leaves their environment.
export async function authorizeScheduledCollection(
  header: string | undefined,
  getKey: JWTVerifyGetKey = keys,
): Promise<boolean> {
  const token = /^Bearer (eyJ[\w-]+\.[\w-]+\.[\w-]+)$/i.exec(header ?? "")?.[1];
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, getKey, {
      issuer,
      audience: "https://a3i9pecpa5hxogp2hpozah6d.ewr.prisma.build/internal/collect",
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat"],
      maxTokenAge: "5 min",
    });
    return payload.repository_id === "1354692799"
      && payload.repository_owner_id === "1811535"
      && payload.repository === repository
      && payload.ref === ref
      && payload.workflow_ref === `${repository}/.github/workflows/collect.yml@${ref}`
      && (payload.event_name === "schedule" || payload.event_name === "workflow_dispatch");
  } catch {
    return false;
  }
}
