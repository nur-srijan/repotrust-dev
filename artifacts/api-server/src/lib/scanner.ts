import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile, readdir, stat, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { logger } from "./logger";
import { computeGitleaksConfidence } from "./signals/gitleaks-confidence.js";
import type { EnrichedFinding } from "./signals/types.js";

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
};

export type GhSignals = {
  busFactor: number;
  contributorCount: number;
  commitCount: number;
  lastCommitDays: number;
};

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

type RunResult = { code: number; stdout: string; stderr: string };

function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timer: NodeJS.Timeout | null = null;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        if (!settled) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }, opts.timeoutMs);
    }
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err) });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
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
): Promise<RepoMeta | null> {
  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}`,
      {
        headers: authHeaders(authToken),
      },
    );
    if (!r.ok) {
      logger.warn(
        { status: r.status, owner: coords.owner, repo: coords.repo },
        "GitHub repo metadata fetch failed",
      );
      return null;
    }
    const data = (await r.json()) as Record<string, unknown>;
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
    };
  } catch (err) {
    logger.warn({ err }, "fetchRepoMeta failed");
    return null;
  }
}

export async function fetchGitHubSignals(
  coords: RepoCoords,
  authToken?: string | null,
): Promise<GhSignals> {
  // Recent commits — used for last commit recency and a contributor sample.
  let lastCommitDays = 9999;
  let recentCommitCount = 0;
  const recentAuthors = new Map<string, number>();

  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}/commits?per_page=100`,
      { headers: authHeaders(authToken) },
    );
    if (r.ok) {
      const arr = (await r.json()) as Array<{
        commit?: {
          author?: { date?: string; name?: string };
        };
        author?: { login?: string } | null;
      }>;
      recentCommitCount = arr.length;
      if (arr.length > 0) {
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
    logger.warn({ err }, "GitHub commits fetch failed");
  }

  // Contributors — for total contributor count and a stable bus factor.
  let contributorCount = recentAuthors.size;
  let busFactor = 0;
  try {
    const r = await fetch(
      `https://api.github.com/repos/${coords.owner}/${coords.repo}/contributors?per_page=100&anon=1`,
      { headers: authHeaders(authToken) },
    );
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
    logger.warn({ err }, "GitHub contributors fetch failed");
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
): Promise<RunResult> {
  if (!authToken) {
    // Anonymous clone: use the ambient environment. We only set
    // GIT_TERMINAL_PROMPT=0 to ensure git fails fast instead of hanging on
    // credential prompts if a repo requires auth.
    return run("git", args, {
      timeoutMs: 90_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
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
    });
  } finally {
    await rm(helper.dir, { recursive: true, force: true });
  }
}

async function shallowClone(
  coords: RepoCoords,
  defaultBranch: string,
  authToken?: string | null,
): Promise<string | null> {
  const dir = await mkdtemp(path.join(tmpdir(), "repotrust-"));
  // With GIT_ASKPASS, embed only a username (x-access-token) in the URL so git
  // prompts for the password and the helper supplies the PAT. No secrets are
  // passed via argv.
  const userPrefix = authToken ? "x-access-token@" : "";
  const url = `https://${userPrefix}github.com/${coords.owner}/${coords.repo}.git`;
  const r = await runGitClone(
    [
      "clone",
      "--depth",
      "1",
      "--single-branch",
      "--branch",
      defaultBranch,
      url,
      dir,
    ],
    authToken,
  );
  if (r.code === 0) return dir;
  logger.warn(
    { code: r.code, stderr: sanitizeGitStderr(r.stderr), branch: defaultBranch },
    "git clone with explicit branch failed; retrying with repo default",
  );
  await rm(dir, { recursive: true, force: true });
  const dir2 = await mkdtemp(path.join(tmpdir(), "repotrust-"));
  const r2 = await runGitClone(["clone", "--depth", "1", url, dir2], authToken);
  if (r2.code !== 0) {
    logger.warn(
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

async function runGitleaks(repoDir: string): Promise<GitleaksRunResult> {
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
  const reportPath = path.join(repoDir, ".gitleaks-report.json");
  await run(
    "gitleaks",
    [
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
    ],
    { timeoutMs: 120_000 },
  );
  try {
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
): Promise<{ staticIssues: number; available: boolean; version: string | null; raw: unknown }> {
  if (!(await commandExists("semgrep"))) {
    return { staticIssues: 0, available: false, version: null, raw: null };
  }
  const version = await getToolVersion("semgrep");
  const r = await run(
    "semgrep",
    [
      "scan",
      "--config",
      "auto",
      "--json",
      "--quiet",
      "--timeout",
      "60",
      "--max-target-bytes",
      "5000000",
      repoDir,
    ],
    { timeoutMs: 180_000 },
  );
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
        sevRaw === "ERROR" ? "error" : sevRaw === "WARNING" ? "warning" : "info";
      let primaryUrl: string | null = null;
      const src = metadata.source ?? metadata.source_uri ?? metadata.shortlink;
      if (typeof src === "string") primaryUrl = src;
      return {
        checkId: typeof o.check_id === "string" ? o.check_id : "unknown",
        message: typeof extra.message === "string" ? extra.message : "",
        severity,
        file: stripRepoPrefix(typeof o.path === "string" ? o.path : "", repoDir),
        startLine: Number.isFinite(start.line) ? Number(start.line) : 0,
        endLine: Number.isFinite(end.line) ? Number(end.line) : 0,
        primaryUrl,
      };
    });
    return {
      staticIssues: rawFindings.length,
      available: true,
      version,
      raw: { findings },
    };
  } catch {
    return { staticIssues: 0, available: true, version, raw: null };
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

async function runTrivy(repoDir: string): Promise<TrivyResult> {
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
  const r = await run(
    "trivy",
    [
      "fs",
      "--quiet",
      "--scanners",
      "vuln",
      "--format",
      "json",
      "--timeout",
      "120s",
      repoDir,
    ],
    { timeoutMs: 180_000 },
  );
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

async function heuristicSecretScan(repoDir: string): Promise<number> {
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
    logger.warn({ err }, "heuristic secret scan failed");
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

async function heuristicStaticScan(repoDir: string): Promise<number> {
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
    logger.warn({ err }, "heuristic static scan failed");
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
};

export type StageReporter = (
  stage: string,
  progress: number,
) => Promise<void> | void;

export async function performScan(
  coords: RepoCoords,
  report: StageReporter,
  authToken?: string | null,
): Promise<ScanArtifacts> {
  const raw: Record<string, unknown> = {};

  await report("Fetching repository metadata", 10);
  const meta = await fetchRepoMeta(coords, authToken);

  await report("Analyzing repository activity", 25);
  const gh = await fetchGitHubSignals(coords, authToken);
  raw.github = gh;

  await report("Cloning repository", 40);
  const branch = meta?.defaultBranch ?? "main";
  const repoDir = await shallowClone(coords, branch, authToken);
  if (!repoDir) {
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

    await report("Scanning for secrets", 65);
    const gitleaks = await runGitleaks(repoDir);
    raw.gitleaks = {
      available: gitleaks.available,
      count: gitleaks.secretsFound,
      version: gitleaks.version,
      findings: gitleaks.enrichedFindings,
    };
    const secretsFound = gitleaks.secretsFound;
    let gitleaksRisk = gitleaks.gitleaksRisk;
    if (!gitleaks.available) {
      // Gitleaks not installed — fall back to simple heuristic scan.
      // The heuristic count is used as a rough proxy risk (no confidence model).
      const heuristic = await heuristicSecretScan(repoDir);
      // Map heuristic count to an approximate risk score matching the engine scale.
      // Each heuristic hit contributes a moderate fixed signal (confidence ~0.4).
      gitleaksRisk = heuristic * Math.log(1 + 0.4);
      raw.secretsHeuristic = { count: heuristic, synthetic: true };
    }

    await report("Running static analysis", 78);
    const semgrep = await runSemgrep(repoDir);
    raw.semgrep = {
      available: semgrep.available,
      count: semgrep.staticIssues,
      version: semgrep.version,
      findings:
        semgrep.raw && typeof semgrep.raw === "object"
          ? (semgrep.raw as { findings?: unknown[] }).findings ?? []
          : [],
    };
    let staticIssues = semgrep.staticIssues;
    if (!semgrep.available) {
      const heuristic = await heuristicStaticScan(repoDir);
      staticIssues = heuristic;
      raw.staticHeuristic = { count: heuristic, synthetic: true };
    }

    await report("Scanning dependencies for vulnerabilities", 90);
    const trivy = await runTrivy(repoDir);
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
      // Without trivy we can't know real CVEs. We don't fabricate vuln counts;
      // we estimate "outdated" by treating large dependency footprints in
      // unmaintained repos as proxy risk via the staleness factor.
      raw.trivySynthetic = { synthetic: true };
      // Rough proxy: any project with >100 deps and >1y stale → mark as 60% outdated.
      if (deps.totalDeps > 100 && gh.lastCommitDays > 365) {
        outdatedRatio = 0.6;
      } else if (deps.totalDeps > 50 && gh.lastCommitDays > 180) {
        outdatedRatio = 0.35;
      }
    }

    await report("Computing trust score", 96);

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

    return { signals, meta, raw };
  } finally {
    await rm(repoDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
