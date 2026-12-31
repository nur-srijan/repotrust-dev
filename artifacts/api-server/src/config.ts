import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_POLICY_CONFIG,
  type RepoPolicyConfig,
} from "@workspace/scanner";

export type AuthMode = "local" | "clerk";

export type TrustProxySetting =
  | boolean
  | string
  | string[]
  | ((address: string, hop: number) => boolean);

export type CorsOriginSetting = boolean | string | string[];

export interface GithubOAuthConfig {
  clientId: string;
  clientSecret: string;
  stateSecret: string;
  appUrl: string;
}

export interface CapabilitiesPayload {
  authMode: AuthMode;
  clerkPublishableKey: string | null;
  clerkProxyUrl: string | null;
  githubOAuthEnabled: boolean;
  patEnabled: boolean;
}

export interface CacheConfig {
  enabled: boolean;
  ttlMs: number;
  maxEntries: number;
  maxBytes: number;
  frequencyWeight: number;
  starWeight: number;
}

export interface LifecycleConfig {
  instanceId: string;
  staleScanTimeoutMs: number;
  heartbeatIntervalMs: number;
  shutdownGraceMs: number;
}

export interface TelemetryConfig {
  enableMetrics: boolean;
  metricsToken: string | null;
}

export interface AppConfig {
  port: number;
  host: string;
  authMode: AuthMode;
  clerkPublishableKey: string | null;
  clerkSecretKey: string | null;
  clerkProxyUrl: string | null;
  trustProxy: TrustProxySetting;
  corsOrigin: CorsOriginSetting;
  serveStatic: boolean;
  staticDir: string | null;
  githubToken: string | null;
  githubPublicToken: string | null;
  githubOAuth: GithubOAuthConfig | null;
  githubOAuthEnabled: boolean;
  capabilities: CapabilitiesPayload;
  policy: RepoPolicyConfig;
  cache: CacheConfig;
  lifecycle: LifecycleConfig;
  telemetry: TelemetryConfig;
  bodyLimitBytes: number;
  requestTimeoutMs: number;
}

function parsePort(raw: string | undefined): number {
  if (!raw || raw.trim() === "") return 8080;
  const port = Number(raw);
  if (Number.isNaN(port) || port <= 0) {
    throw new Error(`Invalid PORT value: "${raw}"`);
  }
  return port;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
): number {
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseAuthMode(env: NodeJS.ProcessEnv): AuthMode {
  const raw = env["AUTH_MODE"]?.trim().toLowerCase();
  if (raw === "local" || raw === "clerk") {
    return raw;
  }
  if (raw && raw.length > 0) {
    throw new Error(
      `Invalid AUTH_MODE value: "${raw}". Expected "local" or "clerk".`,
    );
  }
  return env["CLERK_SECRET_KEY"]?.trim() ? "clerk" : "local";
}

function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return (_address: string, hop: number) => hop < 1;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false" || lower === "0") return false;
  if (/^\d+$/.test(trimmed)) {
    const maxHops = Number.parseInt(trimmed, 10);
    return (_address: string, hop: number) => hop < maxHops;
  }
  const parts = trimmed
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length === 1 ? parts[0] : parts;
}

function parseCorsOrigin(raw: string | undefined): CorsOriginSetting {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === "*" || trimmed.toLowerCase() === "true") {
    return true;
  }
  if (trimmed.toLowerCase() === "false") {
    return false;
  }
  const parts = trimmed
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length === 1 ? parts[0] : parts;
}

function parseGithubOAuth(env: NodeJS.ProcessEnv): GithubOAuthConfig | null {
  const clientId = env["GITHUB_CLIENT_ID"]?.trim();
  const clientSecret = env["GITHUB_CLIENT_SECRET"]?.trim();
  const stateSecret = env["GITHUB_OAUTH_STATE_SECRET"]?.trim();
  const appUrl = env["APP_URL"]?.trim().replace(/\/+$/, "");

  if (!clientId || !clientSecret || !stateSecret || !appUrl) {
    return null;
  }

  return { clientId, clientSecret, stateSecret, appUrl };
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getFrontendPath(staticDirOverride?: string | null): string {
  if (staticDirOverride) {
    return path.resolve(process.cwd(), staticDirOverride);
  }
  const rootPath = path.resolve(
    process.cwd(),
    "artifacts/repotrust-web/dist/public",
  );
  const localPath = path.resolve(
    process.cwd(),
    "../../artifacts/repotrust-web/dist/public",
  );

  if (fs.existsSync(rootPath)) return rootPath;
  if (fs.existsSync(localPath)) return localPath;
  return rootPath;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const authMode = parseAuthMode(env);
  const clerkSecretKey = env["CLERK_SECRET_KEY"]?.trim() || null;
  const clerkPublishableKey =
    authMode === "clerk"
      ? env["CLERK_PUBLISHABLE_KEY"]?.trim() ||
        env["VITE_CLERK_PUBLISHABLE_KEY"]?.trim() ||
        null
      : null;
  const clerkProxyUrl =
    authMode === "clerk"
      ? env["CLERK_PROXY_URL"]?.trim() ||
        env["VITE_CLERK_PROXY_URL"]?.trim() ||
        null
      : null;

  const githubOAuth = parseGithubOAuth(env);
  const githubOAuthEnabled = githubOAuth !== null;

  // Strictly-local bypass hatch: NEVER honored in multi-tenant clerk mode.
  const allowUnlimitedLocal =
    authMode === "local" &&
    env["ALLOW_UNLIMITED_LOCAL_SCANS"]?.trim().toLowerCase() === "true";

  const revisionPrefix = env["K_REVISION"]?.trim();
  const instanceId = revisionPrefix
    ? `${revisionPrefix}-${randomUUID().slice(0, 8)}`
    : randomUUID().slice(0, 12);

  return {
    port: parsePort(env["PORT"]),
    host: env["HOST"]?.trim() || "0.0.0.0",
    authMode,
    clerkPublishableKey,
    clerkSecretKey,
    clerkProxyUrl,
    trustProxy: parseTrustProxy(env["TRUST_PROXY"]),
    corsOrigin: parseCorsOrigin(env["CORS_ORIGIN"]),
    serveStatic: env["SERVE_STATIC"]?.trim().toLowerCase() !== "false",
    staticDir: env["STATIC_DIR"]?.trim() || null,
    githubToken: env["GITHUB_TOKEN"]?.trim() || null,
    githubPublicToken: env["GITHUB_PUBLIC_TOKEN"]?.trim() || null,
    githubOAuth,
    githubOAuthEnabled,
    capabilities: {
      authMode,
      clerkPublishableKey,
      clerkProxyUrl,
      githubOAuthEnabled,
      patEnabled: true,
    },
    policy: {
      maxRepoSizeKb: parsePositiveInt(
        env["MAX_REPO_SIZE_KB"],
        DEFAULT_POLICY_CONFIG.maxRepoSizeKb,
      ),
      lightThresholdKb: parsePositiveInt(
        env["LIGHT_TIER_THRESHOLD_KB"],
        DEFAULT_POLICY_CONFIG.lightThresholdKb,
      ),
      standardThresholdKb: parsePositiveInt(
        env["STANDARD_TIER_THRESHOLD_KB"],
        DEFAULT_POLICY_CONFIG.standardThresholdKb,
      ),
      denyRepoPatterns: parseCsvList(env["DENY_REPO_PATTERNS"]),
      allowUnlimitedLocal,
    },
    cache: {
      enabled: env["SCAN_CACHE_ENABLED"]?.trim().toLowerCase() !== "false",
      ttlMs: parsePositiveInt(
        env["SCAN_CACHE_TTL_MS"],
        24 * 60 * 60 * 1000,
      ),
      maxEntries: parsePositiveInt(env["SCAN_CACHE_MAX_ENTRIES"], 256),
      maxBytes: parsePositiveInt(
        env["SCAN_CACHE_MAX_BYTES"],
        32 * 1024 * 1024,
      ),
      frequencyWeight: 0.65,
      starWeight: 0.35,
    },
    lifecycle: {
      instanceId,
      staleScanTimeoutMs: parsePositiveInt(
        env["SCAN_STALE_TIMEOUT_MS"],
        5 * 60 * 1000,
      ),
      heartbeatIntervalMs: parsePositiveInt(
        env["SCAN_HEARTBEAT_INTERVAL_MS"],
        15_000,
      ),
      shutdownGraceMs: parsePositiveInt(env["SHUTDOWN_GRACE_MS"], 8_000),
    },
    telemetry: {
      enableMetrics: env["ENABLE_METRICS"]?.trim().toLowerCase() !== "false",
      metricsToken: env["METRICS_TOKEN"]?.trim() || null,
    },
    bodyLimitBytes: parsePositiveInt(env["BODY_LIMIT_BYTES"], 64 * 1024),
    requestTimeoutMs: parsePositiveInt(env["REQUEST_TIMEOUT_MS"], 30_000),
  };
}
