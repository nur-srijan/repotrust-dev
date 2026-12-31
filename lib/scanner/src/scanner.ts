import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile, readdir, stat, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { noopLogger, type ScannerLogger } from "./logger.js";
import {
  evaluateRepoPolicy,
  type AnalysisTier,
  type RepoPolicyConfig,
  type RepoPolicyDecision,
} from "./policy.js";
import { isTrivyDbReady, waitForTrivyReady } from "./trivy-warmer.js";
import { computeGitleaksConfidence } from "./signals/gitleaks-confidence.js";
import type { EnrichedFinding } from "./signals/types.js";
import { computeSemgrepConfidence } from "./signals/semgrep-confidence.js";

export type RepoMeta = {
  fullName: string | null;
  defaultBranch: string;
  primaryLanguage: string | null;
  stars: number;
  forks: number;
  openIssues: number;
  sizeKb: number;
  hasLicense: boolean;
  ownerLogin: string | null;
  repoName: string | null;
  isPrivate: boolean;
  topics: string[];
  archived: boolean;
  isFork: boolean;
};

export type GhSignals = {
  busFactor: number;
  contributorCount: number;
  commitCount: number;
  lastCommitDays: number;
  headCommitSha: string | null;
};

export interface GitHubRateLimitInfo {
  remaining: number | null;
  limit: number | null;
  resetAt: number | null;
}

export interface StageTimings {
  metaMs: number;
  githubSignalsMs: number;
  cloneMs: number;
  gitleaksMs: number;
  semgrepMs: number;
  trivyMs: number;
  scoringMs: number;
  totalMs: number;
}

export type RepoCoords = { owner: string; repo: string };

export function parseRepoUrl(input: string): RepoCoords | null {
  let s = input.trim();
  if (!s) return null;
  // Strip trailing .git
  s = s.replace(/\.git$/i, "");
  // Accept owner/repo shorthand
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) {
    const [owner, repo] = s.split("/");
    return { owner, repo };
  }
  try {
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    const u = new URL(s);
    if (!/github\.com$/i.test(u.hostname)) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return { owner: parts[0], repo: parts[1] };
  } catch {
    return null;
  }
}

export type RunResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  stdoutTruncated: boolean;
};

const DEFAULT_MAX_STDOUT_BYTES = 20 * 1024 * 1024; // 20 MB cap to prevent OOM
const DEFAULT_MAX_STDERR_BYTES = 256 * 1024; // 256 KB cap
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

function killProcessGroup(child: ReturnType<typeof spawn>): void {
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGKILL");
      return;
    }
  } catch {
    /* fallback to direct kill */
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* ignore */
  }
}

export function runBoundedSubprocess(
  cmd: string,
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    signal?: AbortSignal;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) {
      resolve({
        code: -1,
        stdout: "",
        stderr: "Aborted",
        timedOut: false,
        aborted: true,
        stdoutTruncated: false,
      });
      return;
    }

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let stdoutTruncated = false;

    const maxStdout = opts.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
    const maxStderr = opts.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;

    let timer: NodeJS.Timeout | null = null;

    const onAbort = () => {
      if (!settled) {
        aborted = true;
        killProcessGroup(child);
      }
    };
    if (opts.signal) {
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        if (!settled) {
          timedOut = true;
          killProcessGroup(child);
        }
      }, opts.timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }

    child.stdout.on("data", (d: Buffer) => {
      if (stdoutBytes >= maxStdout) {
        stdoutTruncated = true;
        return;
      }
      const remaining = maxStdout - stdoutBytes;
      if (d.length > remaining) {
        stdoutChunks.push(d.subarray(0, remaining));
        stdoutBytes = maxStdout;
        stdoutTruncated = true;
      } else {
        stdoutChunks.push(d);
        stdoutBytes += d.length;
      }
    });

    child.stderr.on("data", (d: Buffer) => {
      if (stderrBytes >= maxStderr) return;
      const remaining = maxStderr - stderrBytes;
      if (d.length > remaining) {
        stderrChunks.push(d.subarray(0, remaining));
        stderrBytes = maxStderr;
      } else {
        stderrChunks.push(d);
        stderrBytes += d.length;
      }
    });

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
    };

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code: -1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8") + String(err),
        timedOut,
        aborted,
        stdoutTruncated,
      });
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted,
        stdoutTruncated,
      });
    });
  });
}

function run(
  cmd: string,
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    signal?: AbortSignal;
  } = {},
): Promise<RunResult> {
  return runBoundedSubprocess(cmd, args, opts);
}

function buildFetchSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

function reportGitHubRateLimit(
  res: Response,
  cb?: (info: GitHubRateLimitInfo) => void,
): void {
  if (!cb) return;
  const remRaw = res.headers.get("x-ratelimit-remaining");
  const limRaw = res.headers.get("x-ratelimit-limit");
  const resetRaw = res.headers.get("x-ratelimit-reset");
  const remaining = remRaw !== null ? Number.parseInt(remRaw, 10) : null;
  const limit = limRaw !== null ? Number.parseInt(limRaw, 10) : null;
  const resetAt = resetRaw !== null ? Number.parseInt(resetRaw, 10) * 1000 : null;
  cb({
    remaining: remaining !== null && Number.isFinite(remaining) ? remaining : null,
    limit: limit !== null && Number.isFinite(limit) ? limit : null,
    resetAt: resetAt !== null && Number.isFinite(resetAt) ? resetAt : null,
  });
}

async function commandExists(cmd: string): Promise<boolean> {
  const r = await run("which", [cmd], { timeoutMs: 3000 });
  return r.code === 0 && r.stdout.trim().length > 0;
}

// Cache resolved tool versions for the lifetime of the process — they don't
// change between scans and shelling out adds latency to every job.
const toolVersionCache = new Map<string, string | null>();

async function getToolVersion(cmd: string): Promise<string | null> {
  if (toolVersionCache.has(cmd)) {
    return toolVersionCache.get(cmd) ?? null;
  }
  let version: string | null = null;
  try {
    const r = await run(cmd, ["--version"], { timeoutMs: 5000 });
    if (r.code === 0) {
      const text = `${r.stdout}\n${r.stderr}`;
      const m = text.match(/\d+\.\d+(?:\.\d+)?/);
      if (m) version = m[0];
    }
  } catch {
    /* ignore */
  }
  toolVersionCache.set(cmd, version);
  return version;
}

function authHeaders(authToken?: string | null): Record<string, string> {
  const h: Record<string, string> = { "User-Agent": "RepoTrust-Scanner" };
  if (authToken) h.Authorization = `Bearer ${authToken}`;
  return h;
}

export async function fetchRepoMeta(
  coords: RepoCoords,
  authToken?: string | null,
  log: ScannerLogger = noopLogger,
  opts?: {
    signal?: AbortSignal;
    onRateLimit?: (info: GitHubRateLimitInfo) => void;
  },
): Promise<RepoMeta | null> {
  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}`,
      {
        headers: authHeaders(authToken),
        signal: buildFetchSignal(opts?.signal),
      },
    );
    reportGitHubRateLimit(r, opts?.onRateLimit);
    if (!r.ok) {
      log.warn(
        { status: r.status, owner: coords.owner, repo: coords.repo },
        "GitHub repo metadata fetch failed",
      );
      return null;
    }
    const data = (await r.json()) as Record<string, unknown>;
    const topics = Array.isArray(data.topics)
      ? data.topics.filter((t): t is string => typeof t === "string")
      : [];
    return {
      fullName: (data.full_name as string) ?? null,
      defaultBranch: (data.default_branch as string) ?? "main",
      primaryLanguage: (data.language as string) ?? null,
      stars: Number(data.stargazers_count ?? 0),
      forks: Number(data.forks_count ?? 0),
      openIssues: Number(data.open_issues_count ?? 0),
      sizeKb: Number(data.size ?? 0),
      hasLicense: data.license != null,
      ownerLogin:
        ((data.owner as Record<string, unknown> | undefined)?.login as
          | string
          | undefined) ?? null,
      repoName: (data.name as string) ?? null,
      isPrivate: Boolean(data.private),
      topics,
      archived: Boolean(data.archived),
      isFork: Boolean(data.fork),
    };
  } catch (err) {
    log.warn({ err }, "fetchRepoMeta failed");
    return null;
  }
}

export async function fetchRepoHeadSha(
  coords: RepoCoords,
  branch: string,
  authToken?: string | null,
  log: ScannerLogger = noopLogger,
  opts?: {
    signal?: AbortSignal;
    onRateLimit?: (info: GitHubRateLimitInfo) => void;
  },
): Promise<string | null> {
  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}/commits/${encodeURIComponent(branch)}`,
      {
        headers: {
          ...authHeaders(authToken),
          Accept: "application/vnd.github.sha",
        },
        signal: buildFetchSignal(opts?.signal),
      },
    );
    reportGitHubRateLimit(r, opts?.onRateLimit);
    if (!r.ok) return null;
    const sha = (await r.text()).trim();
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null;
  } catch (err) {
    log.warn({ err }, "fetchRepoHeadSha failed");
    return null;
  }
}

export async function fetchGitHubSignals(
  coords: RepoCoords,
  authToken?: string | null,
  log: ScannerLogger = noopLogger,
  opts?: {
    signal?: AbortSignal;
    onRateLimit?: (info: GitHubRateLimitInfo) => void;
  },
): Promise<GhSignals> {
  // Recent commits — used for last commit recency, HEAD SHA, and contributor sample.
  let lastCommitDays = 9999;
  let recentCommitCount = 0;
  let headCommitSha: string | null = null;
  const recentAuthors = new Map<string, number>();

  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}/commits?per_page=100`,
      {
        headers: authHeaders(authToken),
        signal: buildFetchSignal(opts?.signal),
      },
    );
    reportGitHubRateLimit(r, opts?.onRateLimit);
    if (r.ok) {
      const arr = (await r.json()) as Array<{
        sha?: string;
        commit?: {
          author?: { date?: string; name?: string };
        };
        author?: { login?: string } | null;
      }>;
      recentCommitCount = arr.length;
      if (arr.length > 0) {
        if (typeof arr[0]?.sha === "string") {
          headCommitSha = arr[0].sha;
        }
        const first = arr[0]?.commit?.author?.date;
        if (first) {
          const ageMs = Date.now() - new Date(first).getTime();
          lastCommitDays = Math.max(0, Math.floor(ageMs / (1000 * 60 * 60 * 24)));
        }
        for (const c of arr) {
          const key =
            c.author?.login ?? c.commit?.author?.name ?? "anonymous";
          recentAuthors.set(key, (recentAuthors.get(key) ?? 0) + 1);
        }
      }
    }
  } catch (err) {
    log.warn({ err }, "GitHub commits fetch failed");
  }

  // Contributors — for total contributor count and a stable bus factor.
  let contributorCount = recentAuthors.size;
  let busFactor = 0;
  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}/contributors?per_page=100&anon=1`,
      {
        headers: authHeaders(authToken),
        signal: buildFetchSignal(opts?.signal),
      },
    );
    reportGitHubRateLimit(r, opts?.onRateLimit);
    if (r.ok) {
      const arr = (await r.json()) as Array<{ contributions?: number }>;
      contributorCount = arr.length;
      const totalContribs = arr.reduce(
        (s, c) => s + (c.contributions ?? 0),
        0,
      );
      // Bus factor: smallest set of contributors covering > 50% of commits
      const sorted = arr
        .map((c) => c.contributions ?? 0)
        .sort((a, b) => b - a);
      let acc = 0;
      let count = 0;
      for (const n of sorted) {
        acc += n;
        count += 1;
        if (totalContribs > 0 && acc / totalContribs > 0.5) break;
      }
      busFactor = count;
    }
  } catch (err) {
    log.warn({ err }, "GitHub contributors fetch failed");
  }

  if (busFactor === 0) {
    // Derive from recent commits if contributors API failed
    const sorted = [...recentAuthors.values()].sort((a, b) => b - a);
    const total = sorted.reduce((s, n) => s + n, 0);
    let acc = 0;
    let count = 0;
    for (const n of sorted) {
      acc += n;
      count += 1;
      if (total > 0 && acc / total > 0.5) break;
    }
    busFactor = count;
  }

  return {
    busFactor,
    contributorCount,
    commitCount: recentCommitCount,
    lastCommitDays,
    headCommitSha,
  };
}

// Remove any credentials that may have leaked into git stderr (e.g. in a URL),
// and clip to a manageable size for log storage.
function sanitizeGitStderr(stderr: string): string {
  const redacted = stderr
    // Redact user:password in URLs
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    // Redact bare user/token-only forms
    .replace(/(https?:\/\/)[A-Za-z0-9._~-]+@/gi, "$1[REDACTED]@");
  return redacted.slice(0, 500);
}

// Write a temp GIT_ASKPASS helper that prints the token. Using GIT_ASKPASS
// means the PAT never appears in process args or the clone URL, so it can't
// leak through `ps`, core dumps, or git's own error messages.
async function createAskpassHelper(token: string): Promise<{ helperPath: string; dir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), "repotrust-auth-"));
  const helperPath = path.join(dir, "askpass.sh");
  await writeFile(helperPath, `#!/bin/sh\nprintf '%s' "$REPOTRUST_GIT_TOKEN"\n`, {
    encoding: "utf8",
    mode: 0o700,
  });
  await chmod(helperPath, 0o700);
  return { helperPath, dir };
}

async function runGitClone(
  args: string[],
  authToken?: string | null,
  signal?: AbortSignal,
): Promise<RunResult> {
  if (!authToken) {
    // Anonymous clone: use the ambient environment. We only set
    // GIT_TERMINAL_PROMPT=0 to ensure git fails fast instead of hanging on
    // credential prompts if a repo requires auth.
    return run("git", args, {
      timeoutMs: 90_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      signal,
    });
  }
  // Authenticated clone: funnel the PAT through GIT_ASKPASS so it never
  // appears in argv, the clone URL, or git's stderr.
  const helper = await createAskpassHelper(authToken);
  try {
    return await run("git", args, {
      timeoutMs: 90_000,
      env: {
        ...process.env,
        GIT_ASKPASS: helper.helperPath,
        GIT_TERMINAL_PROMPT: "0",
        REPOTRUST_GIT_TOKEN: authToken,
      },
      signal,
    });
  } finally {
    await rm(helper.dir, { recursive: true, force: true });
  }
}

async function shallowClone(
  coords: RepoCoords,
  defaultBranch: string,
  authToken?: string | null,
  log: ScannerLogger = noopLogger,
  opts?: { blobLimit?: string | null; signal?: AbortSignal },
): Promise<string | null> {
  const dir = await mkdtemp(path.join(tmpdir(), "repotrust-"));
  // With GIT_ASKPASS, embed only a username (x-access-token) in the URL so git
  // prompts for the password and the helper supplies the PAT. No secrets are
  // passed via argv.
  const userPrefix = authToken ? "x-access-token@" : "";
  const url = `https://${userPrefix}github.com/${coords.owner}/${coords.repo}.git`;
  const filterArgs = opts?.blobLimit
    ? [`--filter=blob:limit=${opts.blobLimit}`]
    : [];

  const r = await runGitClone(
    [
      "clone",
      "--depth",
      "1",
      "--single-branch",
      "--branch",
      defaultBranch,
      ...filterArgs,
      url,
      dir,
    ],
    authToken,
    opts?.signal,
  );
  if (r.code === 0) return dir;
  if (r.aborted) {
    await rm(dir, { recursive: true, force: true });
    return null;
  }
  log.warn(
    { code: r.code, stderr: sanitizeGitStderr(r.stderr), branch: defaultBranch },
    "git clone with explicit branch/filter failed; retrying with repo default",
  );
  await rm(dir, { recursive: true, force: true });
  const dir2 = await mkdtemp(path.join(tmpdir(), "repotrust-"));
  const r2 = await runGitClone(
    ["clone", "--depth", "1", url, dir2],
    authToken,
    opts?.signal,
  );
  if (r2.code !== 0) {
    log.warn(
      { code: r2.code, stderr: sanitizeGitStderr(r2.stderr) },
      "git clone fallback failed",
    );
    await rm(dir2, { recursive: true, force: true });
    return null;
  }
  return dir2;
}

const CI_PATHS = [
  ".github/workflows",
  ".circleci/config.yml",
  ".travis.yml",
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "Jenkinsfile",
  ".drone.yml",
  "bitbucket-pipelines.yml",
];

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function detectCi(repoDir: string): Promise<boolean> {
  for (const p of CI_PATHS) {
    if (await pathExists(path.join(repoDir, p))) {
      // For workflows dir, also check it has at least one file
      if (p === ".github/workflows") {
        try {
          const files = await readdir(path.join(repoDir, p));
          if (files.length > 0) return true;
        } catch {
          continue;
        }
      } else {
        return true;
      }
    }
  }
  return false;
}

async function detectReadme(repoDir: string): Promise<boolean> {
  try {
    const entries = await readdir(repoDir);
    return entries.some((e) => /^readme(\.|$)/i.test(e));
  } catch {
    return false;
  }
}

type GitleaksRunResult = {
  /** Raw Gitleaks finding count — for display only */
  secretsFound: number;
  /**
   * Log-sum aggregated risk from the confidence engine.
   * This drives scoring; raw count does not.
   */
  gitleaksRisk: number;
  available: boolean;
  version: string | null;
  /** Enriched findings (raw secret stripped) — safe to persist */
  enrichedFindings: EnrichedFinding[];
  raw: unknown;
};

async function runGitleaks(
  repoDir: string,
  opts?: { maxTargetMb?: number | null; signal?: AbortSignal },
): Promise<GitleaksRunResult> {
  if (!(await commandExists("gitleaks"))) {
    return {
      secretsFound: 0,
      gitleaksRisk: 0,
      available: false,
      version: null,
      enrichedFindings: [],
      raw: null,
    };
  }
  const version = await getToolVersion("gitleaks");
  // Write report outside repoDir so gitleaks, semgrep, and trivy can run safely in parallel.
  const reportDir = await mkdtemp(path.join(tmpdir(), "repotrust-gl-"));
  const reportPath = path.join(reportDir, "report.json");
  const args = [
    "detect",
    "--no-git",
    "--source",
    repoDir,
    "--report-format",
    "json",
    "--report-path",
    reportPath,
    "--exit-code",
    "0",
  ];
  if (opts?.maxTargetMb && opts.maxTargetMb > 0) {
    args.push("--max-target-megabytes", String(opts.maxTargetMb));
  }
  try {
    await run("gitleaks", args, {
      timeoutMs: 120_000,
      signal: opts?.signal,
    });
    const text = await readFile(reportPath, "utf8");
    const data = JSON.parse(text) as unknown;
    const arr = Array.isArray(data) ? data : [];

    // Build raw findings — keep the raw Secret in-memory for entropy scoring.
    // It is consumed by the confidence engine and then discarded; only the
    // redactedPreview is retained in the returned enrichedFindings.
    const rawForEngine = arr.slice(0, 500).map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      const secret = typeof o.Secret === "string" ? o.Secret : null;
      const redactedPreview = secret
        ? `${secret.slice(0, 4)}${"*".repeat(Math.max(4, Math.min(20, secret.length - 4)))}`
        : null;
      const fileRaw = typeof o.File === "string" ? o.File : "";
      return {
        ruleId: typeof o.RuleID === "string" ? o.RuleID : "unknown",
        description: typeof o.Description === "string" ? o.Description : null,
        file: stripRepoPrefix(fileRaw, repoDir),
        startLine: Number.isFinite(o.StartLine) ? Number(o.StartLine) : 0,
        endLine: Number.isFinite(o.EndLine) ? Number(o.EndLine) : 0,
        secret,          // in-memory only — stripped by confidence engine
        redactedPreview,
      };
    });

    // Run the confidence engine — returns aggregatedRisk and enrichedFindings
    // (with secret field removed from each finding).
    const confidence = computeGitleaksConfidence(rawForEngine);

    return {
      secretsFound: arr.length,
      gitleaksRisk: confidence.aggregatedRisk,
      available: true,
      version,
      enrichedFindings: confidence.enrichedFindings,
      raw: { findings: confidence.enrichedFindings },
    };
  } catch {
    return {
      secretsFound: 0,
      gitleaksRisk: 0,
      available: true,
      version,
      enrichedFindings: [],
      raw: null,
    };
  } finally {
    await rm(reportDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function stripRepoPrefix(filePath: string, repoDir: string): string {
  if (!filePath) return filePath;
  if (filePath.startsWith(repoDir)) {
    return filePath.slice(repoDir.length).replace(/^[/\\]+/, "");
  }
  return filePath;
}

async function runSemgrep(
  repoDir: string,
  repoFullName: string,
  opts?: {
    tier?: AnalysisTier;
    timeoutSec?: number;
    signal?: AbortSignal;
  },
): Promise<{
  staticIssues: number;
  rawCount: number;
  available: boolean;
  version: string | null;
  raw: unknown;
}> {
  if (!(await commandExists("semgrep"))) {
    return { staticIssues: 0, rawCount: 0, available: false, version: null, raw: null };
  }
  const version = await getToolVersion("semgrep");
  const semgrepConfig = process.env.SEMGREP_CONFIG?.trim() || "auto";
  const timeoutSec = opts?.timeoutSec && opts.timeoutSec > 0 ? opts.timeoutSec : 60;
  const maxTargetBytes = opts?.tier === "standard" ? "1000000" : "5000000";
  const args = [
    "scan",
    "--config",
    semgrepConfig,
    "--metrics=off",
    "--json",
    "--quiet",
    "--timeout",
    String(timeoutSec),
    "--max-target-bytes",
    maxTargetBytes,
  ];
  if (opts?.tier === "standard") {
    args.push(
      "--exclude",
      "test",
      "--exclude",
      "tests",
      "--exclude",
      "docs",
      "--exclude",
      "vendor",
      "--exclude",
      "dist",
      "--exclude",
      "node_modules",
    );
  }
  args.push(repoDir);

  const r = await run("semgrep", args, {
    timeoutMs: Math.min(180_000, timeoutSec * 1000 + 60_000),
    signal: opts?.signal,
  });
  try {
    const data = JSON.parse(r.stdout) as { results?: unknown[] };
    const rawFindings = Array.isArray(data.results) ? data.results : [];
    const findings = rawFindings.slice(0, 200).map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      const start = (o.start ?? {}) as Record<string, unknown>;
      const end = (o.end ?? {}) as Record<string, unknown>;
      const extra = (o.extra ?? {}) as Record<string, unknown>;
      const metadata = (extra.metadata ?? {}) as Record<string, unknown>;
      const sevRaw = String(extra.severity ?? "INFO").toUpperCase();
      const severity =
        (sevRaw === "ERROR" ? "error" : sevRaw === "WARNING" ? "warning" : "info") as "error" | "warning" | "info";
      let primaryUrl: string | null = null;
      const src = metadata.source ?? metadata.source_uri ?? metadata.shortlink;
      if (typeof src === "string") primaryUrl = src;

      let cweList: string[] = [];
      if (metadata.cwe) {
        if (Array.isArray(metadata.cwe)) {
          cweList = metadata.cwe.map(String);
        } else if (typeof metadata.cwe === "string") {
          cweList = [metadata.cwe];
        }
      }

      const rawLines = typeof extra.lines === "string" ? extra.lines : "";
      const codeLines =
        rawLines.length > 500 ? `${rawLines.slice(0, 500)}…` : rawLines;

      return {
        checkId: typeof o.check_id === "string" ? o.check_id : "unknown",
        message: typeof extra.message === "string" ? extra.message : "",
        severity,
        file: stripRepoPrefix(typeof o.path === "string" ? o.path : "", repoDir),
        startLine: Number.isFinite(start.line) ? Number(start.line) : 0,
        endLine: Number.isFinite(end.line) ? Number(end.line) : 0,
        primaryUrl,
        codeLines,
        cwe: cweList,
      };
    });

    const semgrepConfidence = computeSemgrepConfidence(findings, repoFullName);

    return {
      staticIssues: semgrepConfidence.calibratedCount,
      rawCount: rawFindings.length,
      available: true,
      version,
      raw: { findings: semgrepConfidence.enrichedFindings },
    };
  } catch {
    return { staticIssues: 0, rawCount: 0, available: true, version, raw: null };
  }
}

type TrivyResult = {
  criticalVulns: number;
  highVulns: number;
  mediumVulns: number;
  lowVulns: number;
  totalDeps: number;
  outdatedDependenciesRatio: number;
  available: boolean;
  version: string | null;
  raw: unknown;
};

async function runTrivy(
  repoDir: string,
  opts?: { signal?: AbortSignal },
): Promise<TrivyResult> {
  if (!(await commandExists("trivy"))) {
    return {
      criticalVulns: 0,
      highVulns: 0,
      mediumVulns: 0,
      lowVulns: 0,
      totalDeps: 0,
      outdatedDependenciesRatio: 0,
      available: false,
      version: null,
      raw: null,
    };
  }
  const version = await getToolVersion("trivy");
  // Avoid Trivy cache lock contention if startup DB warm is still in flight.
  await waitForTrivyReady(15_000);
  const args = [
    "fs",
    "--quiet",
    "--scanners",
    "vuln",
    "--format",
    "json",
    "--timeout",
    "120s",
  ];
  if (isTrivyDbReady()) {
    args.push("--skip-db-update");
  }
  args.push(repoDir);

  const r = await run("trivy", args, {
    timeoutMs: 180_000,
    signal: opts?.signal,
  });
  try {
    const data = JSON.parse(r.stdout) as {
      Results?: Array<{
        Vulnerabilities?: Array<Record<string, unknown>>;
        Packages?: unknown[];
      }>;
    };
    let critical = 0;
    let high = 0;
    let medium = 0;
    let low = 0;
    let totalDeps = 0;
    const outdatedPkgs = new Set<string>();
    const findings: Array<{
      id: string;
      pkgName: string;
      installedVersion: string | null;
      fixedVersion: string | null;
      severity: "critical" | "high" | "medium" | "low" | "unknown";
      title: string | null;
      primaryUrl: string | null;
      references: string[];
    }> = [];
    for (const result of data.Results ?? []) {
      const pkgs = result.Packages ?? [];
      totalDeps += pkgs.length;
      for (const v of result.Vulnerabilities ?? []) {
        const sevUpper = String(v.Severity ?? "").toUpperCase();
        if (sevUpper === "CRITICAL") critical++;
        else if (sevUpper === "HIGH") high++;
        else if (sevUpper === "MEDIUM") medium++;
        else if (sevUpper === "LOW") low++;
        const pkgName = typeof v.PkgName === "string" ? v.PkgName : "";
        if (pkgName) outdatedPkgs.add(pkgName);
        const sev: "critical" | "high" | "medium" | "low" | "unknown" =
          sevUpper === "CRITICAL"
            ? "critical"
            : sevUpper === "HIGH"
              ? "high"
              : sevUpper === "MEDIUM"
                ? "medium"
                : sevUpper === "LOW"
                  ? "low"
                  : "unknown";
        const id = typeof v.VulnerabilityID === "string" ? v.VulnerabilityID : "";
        if (!id) continue;
        const refs = Array.isArray(v.References)
          ? (v.References as unknown[]).filter(
              (x): x is string => typeof x === "string",
            )
          : [];
        const primaryUrl =
          typeof v.PrimaryURL === "string"
            ? v.PrimaryURL
            : refs[0] ?? `https://nvd.nist.gov/vuln/detail/${id}`;
        if (findings.length < 500) {
          findings.push({
            id,
            pkgName,
            installedVersion:
              typeof v.InstalledVersion === "string" ? v.InstalledVersion : null,
            fixedVersion:
              typeof v.FixedVersion === "string" ? v.FixedVersion : null,
            severity: sev,
            title: typeof v.Title === "string" ? v.Title : null,
            primaryUrl,
            references: refs.slice(0, 8),
          });
        }
      }
    }
    const outdatedRatio =
      totalDeps > 0 ? Math.min(1, outdatedPkgs.size / totalDeps) : 0;
    return {
      criticalVulns: critical,
      highVulns: high,
      mediumVulns: medium,
      lowVulns: low,
      totalDeps,
      outdatedDependenciesRatio: outdatedRatio,
      available: true,
      version,
      raw: { critical, high, medium, low, totalDeps, findings },
    };
  } catch {
    return {
      criticalVulns: 0,
      highVulns: 0,
      mediumVulns: 0,
      lowVulns: 0,
      totalDeps: 0,
      outdatedDependenciesRatio: 0,
      available: true,
      version,
      raw: null,
    };
  }
}

// ---------------------------------------------------------------------------
// Heuristic fallbacks — when external scanners are not installed, we can still
// produce useful signals from a clone of the repo. These are intentionally
// conservative — better to under-flag than to lie. Marked with `synthetic`
// in the raw results so the caller knows.
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "aws_access_key", re: /AKIA[0-9A-Z]{16}/g },
  { name: "github_token", re: /ghp_[A-Za-z0-9]{36,}/g },
  {
    name: "github_oauth",
    re: /gho_[A-Za-z0-9]{36,}/g,
  },
  { name: "slack_token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
  { name: "stripe_live", re: /sk_live_[A-Za-z0-9]{16,}/g },
  { name: "google_api", re: /AIza[0-9A-Za-z_-]{35}/g },
  {
    name: "private_key",
    re: /-----BEGIN (?:RSA|OPENSSH|DSA|EC|PGP) PRIVATE KEY-----/g,
  },
  {
    name: "generic_secret",
    re: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*["'][A-Za-z0-9_\-]{24,}["']/gi,
  },
];

const TEXT_EXTS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".php",
  ".cs",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".sh",
  ".bash",
  ".env",
  ".yml",
  ".yaml",
  ".json",
  ".toml",
  ".ini",
  ".cfg",
  ".md",
  ".txt",
  ".html",
  ".vue",
  ".svelte",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  ".next",
  ".nuxt",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
]);

async function* walk(
  dir: string,
  maxFiles: number,
): AsyncGenerator<string> {
  let count = 0;
  const stack: string[] = [dir];
  while (stack.length && count < maxFiles) {
    const cur = stack.pop()!;
    let entries: string[] = [];
    try {
      entries = await readdir(cur);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const full = path.join(cur, name);
      let st;
      try {
        st = await stat(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        stack.push(full);
      } else if (st.isFile() && st.size < 2_000_000) {
        const ext = path.extname(name).toLowerCase();
        if (TEXT_EXTS.has(ext) || name.startsWith(".env")) {
          count += 1;
          yield full;
          if (count >= maxFiles) return;
        }
      }
    }
  }
}

async function heuristicSecretScan(
  repoDir: string,
  log: ScannerLogger = noopLogger,
): Promise<number> {
  let total = 0;
  try {
    for await (const file of walk(repoDir, 4000)) {
      let text = "";
      try {
        text = await readFile(file, "utf8");
      } catch {
        continue;
      }
      for (const p of SECRET_PATTERNS) {
        const m = text.match(p.re);
        if (m) total += m.length;
        if (total > 200) return total;
      }
    }
  } catch (err) {
    log.warn({ err }, "heuristic secret scan failed");
  }
  return total;
}

const RISKY_PATTERNS: RegExp[] = [
  /\beval\s*\(/g,
  /\bexec\s*\(/g,
  /child_process\.exec\b/g,
  /os\.system\b/g,
  /Runtime\.getRuntime\(\)\.exec/g,
  /innerHTML\s*=/g,
  /dangerouslySetInnerHTML/g,
  /pickle\.loads?\b/g,
  /SELECT\s+\*\s+FROM\s+\w+\s+WHERE.*\$\{/gi,
];

async function heuristicStaticScan(
  repoDir: string,
  log: ScannerLogger = noopLogger,
): Promise<number> {
  let total = 0;
  try {
    for await (const file of walk(repoDir, 3000)) {
      const ext = path.extname(file).toLowerCase();
      if (ext === ".md" || ext === ".txt" || ext === ".json") continue;
      let text = "";
      try {
        text = await readFile(file, "utf8");
      } catch {
        continue;
      }
      for (const re of RISKY_PATTERNS) {
        const m = text.match(re);
        if (m) total += m.length;
        if (total > 500) return total;
      }
    }
  } catch (err) {
    log.warn({ err }, "heuristic static scan failed");
  }
  return total;
}

type DepInfo = { totalDeps: number };

async function detectDependencies(repoDir: string): Promise<DepInfo> {
  let totalDeps = 0;
  try {
    const pkg = path.join(repoDir, "package.json");
    if (await pathExists(pkg)) {
      const text = await readFile(pkg, "utf8");
      const data = JSON.parse(text) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      totalDeps += Object.keys(data.dependencies ?? {}).length;
      totalDeps += Object.keys(data.devDependencies ?? {}).length;
    }
  } catch {
    /* ignore */
  }
  try {
    const req = path.join(repoDir, "requirements.txt");
    if (await pathExists(req)) {
      const text = await readFile(req, "utf8");
      const lines = text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
      totalDeps += lines.length;
    }
  } catch {
    /* ignore */
  }
  try {
    const gomod = path.join(repoDir, "go.mod");
    if (await pathExists(gomod)) {
      const text = await readFile(gomod, "utf8");
      const lines = text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^[\w./-]+\s+v\d/.test(l));
      totalDeps += lines.length;
    }
  } catch {
    /* ignore */
  }
  return { totalDeps };
}

export type ScanArtifacts = {
  signals: {
    criticalVulns: number;
    highVulns: number;
    mediumVulns: number;
    lowVulns: number;
    /** Raw Gitleaks finding count — for display in the UI */
    secretsFound: number;
    /**
     * Log-sum aggregated risk from the Gitleaks confidence engine.
     * This is the value used by scoring.ts to determine the penalty.
     * A value of 0 means no real risk; values above GITLEAKS_RISK_SCALE hit max penalty.
     */
    gitleaksRisk: number;
    staticIssues: number;
    outdatedDependenciesRatio: number;
    busFactor: number;
    contributorCount: number;
    commitCount: number;
    lastCommitDays: number;
    ciPresent: boolean;
    hasReadme: boolean;
    hasLicense: boolean;
    primaryLanguage: string | null;
    repoSizeKb: number;
    stars: number;
    forks: number;
    openIssues: number;
  };
  meta: RepoMeta | null;
  raw: Record<string, unknown>;
  headCommitSha: string | null;
  analysisTier: Exclude<AnalysisTier, "deny">;
  skippedScanners: string[];
  stageTimings: StageTimings;
};

export type StageReporter = (
  stage: string,
  progress: number,
) => Promise<void> | void;

export interface PerformScanOptions {
  logger?: ScannerLogger;
  signal?: AbortSignal;
  precomputedMeta?: RepoMeta | null;
  policy?: RepoPolicyDecision;
  policyConfig?: Partial<RepoPolicyConfig>;
  onGitHubRateLimit?: (info: GitHubRateLimitInfo) => void;
}

export async function performScan(
  coords: RepoCoords,
  report: StageReporter,
  authToken?: string | null,
  options?: PerformScanOptions,
): Promise<ScanArtifacts> {
  const totalStart = Date.now();
  const log = options?.logger ?? noopLogger;
  const signal = options?.signal;
  const raw: Record<string, unknown> = {};

  const metaStart = Date.now();
  await report("Fetching repository metadata", 10);
  const meta =
    options?.precomputedMeta !== undefined
      ? options.precomputedMeta
      : await fetchRepoMeta(coords, authToken, log, {
          signal,
          onRateLimit: options?.onGitHubRateLimit,
        });
  const metaMs = Date.now() - metaStart;

  const decision: RepoPolicyDecision =
    options?.policy ??
    (meta
      ? evaluateRepoPolicy(meta, options?.policyConfig)
      : {
          tier: "full",
          denyCode: null,
          reason: "Metadata unavailable; defaulting to full pipeline.",
          cloneBlobLimit: "2m",
          runGitleaks: true,
          runTrivy: true,
          runSemgrep: true,
          semgrepTimeoutSec: 60,
          gitleaksMaxTargetMb: null,
          skippedScanners: [],
          isAwesomeOrCurated: false,
        });

  if (decision.tier === "deny") {
    throw new Error(decision.reason);
  }

  const ghStart = Date.now();
  await report("Analyzing repository activity", 25);
  const gh = await fetchGitHubSignals(coords, authToken, log, {
    signal,
    onRateLimit: options?.onGitHubRateLimit,
  });
  const githubSignalsMs = Date.now() - ghStart;
  raw.github = gh;
  raw.policy = {
    tier: decision.tier,
    reason: decision.reason,
    skippedScanners: decision.skippedScanners,
    isAwesomeOrCurated: decision.isAwesomeOrCurated,
  };

  const cloneStart = Date.now();
  await report("Cloning repository", 40);
  const branch = meta?.defaultBranch ?? "main";
  const repoDir = await shallowClone(coords, branch, authToken, log, {
    blobLimit: decision.cloneBlobLimit,
    signal,
  });
  const cloneMs = Date.now() - cloneStart;
  if (!repoDir) {
    if (signal?.aborted) {
      throw new Error("Scan aborted due to server shutdown.");
    }
    throw new Error(
      meta?.isPrivate
        ? "Failed to clone this private repository. Check that your saved GitHub token has `repo` scope and access to this repo."
        : "Failed to clone repository — verify the URL is a public GitHub repo, or add a GitHub token if it is private.",
    );
  }

  try {
    await report("Detecting CI and project structure", 50);
    const [ciPresent, hasReadme, deps] = await Promise.all([
      detectCi(repoDir),
      detectReadme(repoDir),
      detectDependencies(repoDir),
    ]);
    raw.deps = deps;

    await report(
      decision.runSemgrep
        ? "Running security scanners in parallel"
        : "Running light security scanners (secrets + dependencies)",
      65,
    );

    const gitleaksStart = Date.now();
    const gitleaksPromise = runGitleaks(repoDir, {
      maxTargetMb: decision.gitleaksMaxTargetMb,
      signal,
    }).then((res) => ({ res, ms: Date.now() - gitleaksStart }));

    const semgrepStart = Date.now();
    const semgrepPromise = decision.runSemgrep
      ? runSemgrep(repoDir, `${coords.owner}/${coords.repo}`, {
          tier: decision.tier,
          timeoutSec: decision.semgrepTimeoutSec,
          signal,
        }).then((res) => ({ res, ms: Date.now() - semgrepStart, skipped: false }))
      : Promise.resolve({
          res: {
            staticIssues: 0,
            rawCount: 0,
            available: false,
            version: null,
            raw: null,
          },
          ms: 0,
          skipped: true,
        });

    const trivyStart = Date.now();
    const trivyPromise = runTrivy(repoDir, { signal }).then((res) => ({
      res,
      ms: Date.now() - trivyStart,
    }));

    const [gitleaksOut, semgrepOut, trivyOut] = await Promise.all([
      gitleaksPromise,
      semgrepPromise,
      trivyPromise,
    ]);

    if (signal?.aborted) {
      throw new Error("Scan aborted due to server shutdown.");
    }

    const gitleaks = gitleaksOut.res;
    const semgrep = semgrepOut.res;
    const trivy = trivyOut.res;

    raw.gitleaks = {
      available: gitleaks.available,
      count: gitleaks.secretsFound,
      version: gitleaks.version,
      findings: gitleaks.enrichedFindings,
    };
    const secretsFound = gitleaks.secretsFound;
    let gitleaksRisk = gitleaks.gitleaksRisk;
    if (!gitleaks.available) {
      const heuristic = await heuristicSecretScan(repoDir, log);
      gitleaksRisk = heuristic * Math.log(1 + 0.4);
      raw.secretsHeuristic = { count: heuristic, synthetic: true };
    }

    raw.semgrep = {
      available: semgrep.available,
      skipped: semgrepOut.skipped,
      count: semgrep.rawCount,
      version: semgrep.version,
      findings:
        semgrep.raw && typeof semgrep.raw === "object"
          ? (semgrep.raw as { findings?: unknown[] }).findings ?? []
          : [],
    };
    let staticIssues = semgrep.staticIssues;
    if (!semgrep.available && !semgrepOut.skipped) {
      const heuristic = await heuristicStaticScan(repoDir, log);
      staticIssues = heuristic;
      raw.staticHeuristic = { count: heuristic, synthetic: true };
    }

    raw.trivy = {
      available: trivy.available,
      critical: trivy.criticalVulns,
      high: trivy.highVulns,
      medium: trivy.mediumVulns,
      low: trivy.lowVulns,
      version: trivy.version,
      findings:
        trivy.raw && typeof trivy.raw === "object"
          ? (trivy.raw as { findings?: unknown[] }).findings ?? []
          : [],
    };

    let criticalVulns = trivy.criticalVulns;
    let highVulns = trivy.highVulns;
    let mediumVulns = trivy.mediumVulns;
    let lowVulns = trivy.lowVulns;
    let outdatedRatio = trivy.outdatedDependenciesRatio;

    if (!trivy.available) {
      raw.trivySynthetic = { synthetic: true };
      if (deps.totalDeps > 100 && gh.lastCommitDays > 365) {
        outdatedRatio = 0.6;
      } else if (deps.totalDeps > 50 && gh.lastCommitDays > 180) {
        outdatedRatio = 0.35;
      }
    }

    await report("Computing trust score", 95);

    const signals = {
      criticalVulns,
      highVulns,
      mediumVulns,
      lowVulns,
      secretsFound,
      gitleaksRisk,
      staticIssues,
      outdatedDependenciesRatio: outdatedRatio,
      busFactor: gh.busFactor,
      contributorCount: gh.contributorCount,
      commitCount: gh.commitCount,
      lastCommitDays: gh.lastCommitDays,
      ciPresent,
      hasReadme,
      hasLicense: meta?.hasLicense ?? false,
      primaryLanguage: meta?.primaryLanguage ?? null,
      repoSizeKb: meta?.sizeKb ?? 0,
      stars: meta?.stars ?? 0,
      forks: meta?.forks ?? 0,
      openIssues: meta?.openIssues ?? 0,
    };

    const stageTimings: StageTimings = {
      metaMs,
      githubSignalsMs,
      cloneMs,
      gitleaksMs: gitleaksOut.ms,
      semgrepMs: semgrepOut.ms,
      trivyMs: trivyOut.ms,
      scoringMs: 0,
      totalMs: Date.now() - totalStart,
    };

    return {
      signals,
      meta,
      raw,
      headCommitSha: gh.headCommitSha,
      analysisTier: decision.tier,
      skippedScanners: decision.skippedScanners,
      stageTimings,
    };
  } finally {
    await rm(repoDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
