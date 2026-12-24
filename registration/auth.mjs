import { createRemoteJWKSet, jwtVerify } from "jose";
const issuer = "https://token.actions.githubusercontent.com";
const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"));
const repo = "shunsuke83/lunch-radar";
const main = "refs/heads/main";
const owner = "191452684";
export const audience = "https://lunch-radar.pages.dev/api/submissions";

export function trustedRun(p, pairing, discovery = false) {
  if (p.repository !== repo || p.repository_id !== "1447705583" || p.repository_owner_id !== owner ||
      p.ref !== main || p.runner_environment !== "github-hosted") return false;
  if (discovery) {
    return !pairing && p.workflow_ref === repo + "/.github/workflows/discover-restaurants.yml@" + main &&
      (p.event_name === "schedule" || p.event_name === "workflow_run" ||
        (p.event_name === "workflow_dispatch" && p.actor_id === owner));
  }
  if (p.workflow_ref !== repo + "/.github/workflows/manage-submissions.yml@" + main) return false;
  if (p.event_name === "workflow_dispatch") return p.actor_id === owner;
  return !pairing && p.event_name === "workflow_run";
}

export async function authorizeRunner(token, pairing, discovery = false) {
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "iat", "sub"], maxTokenAge: "5m",
    });
    return trustedRun(payload, pairing, discovery);
  } catch { return false; }
}

export async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}
