import { logger } from "./logger";

export interface ValidateGithubTokenOptions {
  missingScopeMessage?: string;
}

export type ValidateGithubTokenResult =
  | { ok: true; login: string }
  | { ok: false; error: string };

const DEFAULT_MISSING_SCOPE_MSG =
  "This token is missing the `repo` scope. Create a new one and include `repo` so private repos can be cloned.";

export async function validateGithubToken(
  token: string,
  options?: ValidateGithubTokenOptions,
): Promise<ValidateGithubTokenResult> {
  try {
    const r = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "RepoTrust-Scanner",
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 401) {
      return {
        ok: false,
        error: "GitHub rejected this token. Double-check that it is valid.",
      };
    }
    if (!r.ok) {
      return {
        ok: false,
        error: `GitHub returned an unexpected status (${r.status}).`,
      };
    }
    const data = (await r.json()) as { login?: string };
    if (!data.login) {
      return { ok: false, error: "GitHub did not return a user login." };
    }
    // Check scopes — repo scope needed for cloning private repos
    const scopes = (r.headers.get("x-oauth-scopes") || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    // Fine-grained tokens don't report x-oauth-scopes; we accept them silently.
    if (
      scopes.length > 0 &&
      !scopes.some((s) => s === "repo" || s.startsWith("repo:"))
    ) {
      return {
        ok: false,
        error: options?.missingScopeMessage ?? DEFAULT_MISSING_SCOPE_MSG,
      };
    }
    return { ok: true, login: data.login };
  } catch (err) {
    logger.warn({ err }, "github token validation failed");
    return {
      ok: false,
      error: "Could not reach GitHub to verify the token. Try again shortly.",
    };
  }
}
