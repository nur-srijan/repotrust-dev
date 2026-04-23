import { Router, type IRouter, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, userTokensTable } from "@workspace/db";
import { SetMyGithubTokenBody } from "@workspace/api-zod";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";
import { logger } from "../lib/logger";

const router: IRouter = Router();

function redacted(row: typeof userTokensTable.$inferSelect | null) {
  if (!row) return { connected: false, githubLogin: null, updatedAt: null };
  return {
    connected: true,
    githubLogin: row.githubLogin,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function validateGithubToken(
  token: string,
): Promise<{ ok: true; login: string } | { ok: false; error: string }> {
  try {
    const r = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "RepoTrust-Scanner",
        Accept: "application/vnd.github+json",
      },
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
    if (scopes.length > 0 && !scopes.some((s) => s === "repo" || s.startsWith("repo:"))) {
      return {
        ok: false,
        error:
          "This token is missing the `repo` scope. Create a new one and include `repo` so private repos can be cloned.",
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

router.get("/me/github-token", requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await db
    .select()
    .from(userTokensTable)
    .where(eq(userTokensTable.userId, req.userId!))
    .limit(1);
  res.json(redacted(rows[0] ?? null));
});

router.put("/me/github-token", requireAuth, async (req: AuthedRequest, res: Response) => {
  const parsed = SetMyGithubTokenBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const token = parsed.data.token.trim();
  const check = await validateGithubToken(token);
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }
  const now = new Date();
  await db
    .insert(userTokensTable)
    .values({
      userId: req.userId!,
      githubToken: token,
      githubLogin: check.login,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: userTokensTable.userId,
      set: {
        githubToken: token,
        githubLogin: check.login,
        updatedAt: now,
      },
    });
  const rows = await db
    .select()
    .from(userTokensTable)
    .where(eq(userTokensTable.userId, req.userId!))
    .limit(1);
  res.json(redacted(rows[0] ?? null));
});

router.delete("/me/github-token", requireAuth, async (req: AuthedRequest, res: Response) => {
  await db
    .delete(userTokensTable)
    .where(eq(userTokensTable.userId, req.userId!));
  res.status(204).end();
});

export default router;
