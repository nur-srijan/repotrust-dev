import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const apiServerDir = path.resolve(__dirname, "..");

function formatMemory(mem) {
  return {
    rssBytes: mem.rss,
    heapTotalBytes: mem.heapTotal,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers ?? 0,
    rssMB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
    heapUsedMB: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
    heapTotalMB: Number((mem.heapTotal / (1024 * 1024)).toFixed(2)),
  };
}

function sendMsg(msg) {
  if (typeof process.send === "function") {
    process.send(msg);
  }
}

async function bundleApp(outDir) {
  const pkgJsonPath = path.join(apiServerDir, "package.json");
  const req = createRequire(pkgJsonPath);
  const { build } = req("esbuild");

  const plugins = [];
  try {
    const pinoPluginMod = req("esbuild-plugin-pino");
    const esbuildPluginPino = pinoPluginMod.default ?? pinoPluginMod;
    if (typeof esbuildPluginPino === "function") {
      plugins.push(esbuildPluginPino({ transports: ["pino-pretty"] }));
    }
  } catch {
    // esbuild-plugin-pino is optional if pino transports are not used
  }

  await build({
    entryPoints: [path.join(apiServerDir, "src/app.ts")],
    platform: "node",
    bundle: true,
    format: "esm",
    outdir: outDir,
    outExtension: { ".js": ".mjs" },
    logLevel: "silent",
    external: [
      "*.node",
      "pg-native",
      "fsevents",
    ],
    plugins,
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
`,
    },
  });
}

async function main() {
  const tStart = performance.now();

  // Configure deterministic benchmark environment before importing src/app.ts
  process.env.DATABASE_URL ??= "postgres://benchmark:benchmark@127.0.0.1:5432/benchmark";
  process.env.CLERK_PUBLISHABLE_KEY ??=
    "pk_test_" + Buffer.from("example.clerk.accounts.dev$").toString("base64");
  process.env.CLERK_SECRET_KEY ??= "sk_test_benchmark_dummy_secret_key_0000000000";
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = "silent";
  process.env.SCAN_RATE_LIMIT_WINDOW_MS ??= "500";
  process.env.SCAN_RATE_LIMIT_MAX ??= "1000000";

  const tempDir = path.join(__dirname, `.tmp-bundle-${process.pid}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const bundlePath = path.join(tempDir, "app.mjs");

  const cleanupBundle = () => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  };

  let closeServer = async () => {};

  try {
    const tBuild0 = performance.now();
    await bundleApp(tempDir);
    const buildMs = Number((performance.now() - tBuild0).toFixed(2));

    const tImport0 = performance.now();
    const mod = await import(pathToFileURL(bundlePath).href);
    let app = typeof mod.buildApp === "function" ? await mod.buildApp() : mod.default;
    if (
      typeof app === "function" &&
      typeof app.use !== "function" &&
      typeof app.listen !== "function"
    ) {
      app = await app();
    }

    if (!app || typeof app.listen !== "function") {
      throw new Error("Could not resolve Express app or Fastify instance from src/app.ts");
    }

    const detectedTarget = typeof app.inject === "function" ? "fastify" : "express";
    const requestedTarget = process.env.BENCH_TARGET || "auto";
    if (requestedTarget !== "auto" && requestedTarget !== detectedTarget) {
      throw new Error(
        `Requested target "${requestedTarget}" does not match detected app target "${detectedTarget}"`,
      );
    }

    let port;
    if (detectedTarget === "fastify") {
      await app.listen({ port: 0, host: "127.0.0.1" });
      const addr = app.server.address();
      port = typeof addr === "object" && addr ? addr.port : 0;
      closeServer = async () => {
        await app.close();
      };
    } else {
      const server = await new Promise((resolve, reject) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
        s.on("error", reject);
      });
      const addr = server.address();
      port = typeof addr === "object" && addr ? addr.port : 0;
      closeServer = () =>
        new Promise((resolve) => {
          server.close(() => resolve());
        });
    }

    const startupMs = Number((performance.now() - tImport0).toFixed(2));
    const totalBootMs = Number((performance.now() - tStart).toFixed(2));

    process.on("message", async (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "memory") {
        sendMsg({ type: "memory", memory: formatMemory(process.memoryUsage()) });
      } else if (msg.type === "shutdown") {
        await closeServer();
        cleanupBundle();
        sendMsg({ type: "shutdown_ok" });
        process.exit(0);
      }
    });

    sendMsg({
      type: "ready",
      target: detectedTarget,
      port,
      buildMs,
      startupMs,
      totalBootMs,
      pid: process.pid,
      nodeVersion: process.version,
      memory: formatMemory(process.memoryUsage()),
    });
  } catch (err) {
    cleanupBundle();
    sendMsg({
      type: "error",
      error: err instanceof Error ? err.stack || err.message : String(err),
    });
    process.exit(1);
  }
}

main();
