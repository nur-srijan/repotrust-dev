import { fork } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workerPath = path.join(__dirname, "server-worker.mjs");

function parseArgs(argv) {
  const opts = {
    target: "auto",
    concurrency: 32,
    durationMs: 5000,
    warmupMs: 1500,
    out: null,
    compare: null,
  };
  for (const arg of argv) {
    if (arg.startsWith("--target=")) opts.target = arg.slice("--target=".length);
    else if (arg.startsWith("--concurrency="))
      opts.concurrency = Number.parseInt(arg.slice("--concurrency=".length), 10);
    else if (arg.startsWith("--duration="))
      opts.durationMs = Number.parseInt(arg.slice("--duration=".length), 10);
    else if (arg.startsWith("--warmup="))
      opts.warmupMs = Number.parseInt(arg.slice("--warmup=".length), 10);
    else if (arg.startsWith("--out=")) opts.out = arg.slice("--out=".length);
    else if (arg.startsWith("--compare=")) opts.compare = arg.slice("--compare=".length);
  }
  return opts;
}

const WORKLOADS = [
  {
    name: "healthz_get",
    description: "GET /api/healthz (JSON serialization + Zod response parse)",
    method: "GET",
    path: "/api/healthz",
    headers: {},
    body: null,
    expectedStatus: 200,
  },
  {
    name: "scans_post_validation_400",
    description:
      "POST /api/scans (JSON body parse + optionalAuth + rate-limit + Zod + 400 JSON)",
    method: "POST",
    path: "/api/scans",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repoUrl: "not-a-github-url" }),
    expectedStatus: 400,
  },
  {
    name: "scans_get_unauth_401",
    description: "GET /api/scans (Clerk auth middleware + requireAuth 401 JSON)",
    method: "GET",
    path: "/api/scans",
    headers: {},
    body: null,
    expectedStatus: 401,
  },
  {
    name: "not_found_404",
    description: "GET /api/nonexistent (full middleware pipeline + 404 miss)",
    method: "GET",
    path: "/api/nonexistent",
    headers: {},
    body: null,
    expectedStatus: 404,
  },
  {
    name: "cors_preflight_options",
    description: "OPTIONS /api/healthz (CORS preflight 204)",
    method: "OPTIONS",
    path: "/api/healthz",
    headers: {
      origin: "https://repotrust.example.com",
      "access-control-request-method": "GET",
      "access-control-request-headers": "content-type",
    },
    body: null,
    expectedStatus: 204,
  },
];

function startWorker(target) {
  return new Promise((resolve, reject) => {
    const child = fork(workerPath, [], {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        BENCH_TARGET: target,
      },
    });

    let stderrBuf = "";
    child.stderr?.on("data", (d) => {
      stderrBuf += d.toString();
    });

    const onMessage = (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ready") {
        child.off("message", onMessage);
        resolve({ child, info: msg });
      } else if (msg.type === "error") {
        child.off("message", onMessage);
        reject(new Error(`Server worker failed:\n${msg.error}\n${stderrBuf}`));
      }
    };

    child.on("message", onMessage);
    child.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`Server worker exited early with code ${code}\n${stderrBuf}`));
      }
    });
  });
}

function queryMemory(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for memory stats")), 5000);
    const onMessage = (msg) => {
      if (msg && msg.type === "memory") {
        clearTimeout(timeout);
        child.off("message", onMessage);
        resolve(msg.memory);
      }
    };
    child.on("message", onMessage);
    child.send({ type: "memory" });
  });
}

function shutdownWorker(child) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 3000);
    const onMessage = (msg) => {
      if (msg && msg.type === "shutdown_ok") {
        clearTimeout(timeout);
        child.off("message", onMessage);
        resolve();
      }
    };
    child.on("message", onMessage);
    child.send({ type: "shutdown" });
  });
}

function sendHttpRequest(agent, port, workload, workerId) {
  return new Promise((resolve) => {
    const headers = {
      ...workload.headers,
      "x-forwarded-for": `192.0.2.${(workerId % 250) + 1}`,
    };
    if (workload.body !== null) {
      headers["content-length"] = Buffer.byteLength(workload.body);
    }

    const t0 = process.hrtime.bigint();
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: workload.path,
        method: workload.method,
        agent,
        headers,
      },
      (res) => {
        let bytes = 0;
        res.on("data", (chunk) => {
          bytes += chunk.length;
        });
        res.on("end", () => {
          const t1 = process.hrtime.bigint();
          resolve({
            ok: true,
            statusCode: res.statusCode ?? 0,
            bytes,
            latencyMs: Number(t1 - t0) / 1e6,
          });
        });
        res.on("error", () => {
          const t1 = process.hrtime.bigint();
          resolve({
            ok: false,
            statusCode: 0,
            bytes,
            latencyMs: Number(t1 - t0) / 1e6,
          });
        });
      },
    );

    req.on("error", (err) => {
      const t1 = process.hrtime.bigint();
      resolve({
        ok: false,
        statusCode: 0,
        bytes: 0,
        errorCode: err?.code || err?.message,
        latencyMs: Number(t1 - t0) / 1e6,
      });
    });

    if (workload.body !== null) {
      req.write(workload.body);
    }
    req.end();
  });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runPhase({ port, workload, concurrency, durationMs, record }) {
  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: concurrency,
    maxFreeSockets: concurrency,
  });

  const latencies = record ? [] : null;
  const statusCounts = {};
  let requests = 0;
  let errors = 0;
  let totalBytes = 0;

  const tStart = performance.now();
  const deadline = tStart + durationMs;

  const workers = Array.from({ length: concurrency }, (_, workerId) =>
    (async () => {
      while (performance.now() < deadline) {
        const res = await sendHttpRequest(agent, port, workload, workerId);
        if (record) {
          requests += 1;
          totalBytes += res.bytes;
          const codeKey = String(res.statusCode);
          statusCounts[codeKey] = (statusCounts[codeKey] ?? 0) + 1;
          if (!res.ok || res.statusCode !== workload.expectedStatus) {
            errors += 1;
          }
          latencies.push(res.latencyMs);
        } else if (!res.ok) {
          throw new Error(
            `Warmup request failed for ${workload.method} ${workload.path}: ${res.errorCode || "socket error"}`,
          );
        }
      }
    })(),
  );

  await Promise.all(workers);
  const actualDurationMs = performance.now() - tStart;
  agent.destroy();

  if (!record) return null;

  latencies.sort((a, b) => a - b);
  const sum = latencies.reduce((acc, v) => acc + v, 0);
  const round = (v) => Number(v.toFixed(3));

  return {
    name: workload.name,
    description: workload.description,
    method: workload.method,
    path: workload.path,
    expectedStatus: workload.expectedStatus,
    concurrency,
    durationMs: round(actualDurationMs),
    requests,
    errors,
    statusCounts,
    reqPerSec: Number(((requests / actualDurationMs) * 1000).toFixed(2)),
    bytesPerSec: Number(((totalBytes / actualDurationMs) * 1000).toFixed(2)),
    latencyMs: {
      min: round(latencies[0] ?? 0),
      avg: round(latencies.length > 0 ? sum / latencies.length : 0),
      p50: round(percentile(latencies, 50)),
      p95: round(percentile(latencies, 95)),
      p99: round(percentile(latencies, 99)),
      max: round(latencies[latencies.length - 1] ?? 0),
    },
  };
}

function printComparison(baseline, current) {
  console.log(`\n=== Comparison: ${current.target} vs ${baseline.target} ===`);
  const baseByName = new Map(baseline.workloads.map((w) => [w.name, w]));
  for (const w of current.workloads) {
    const b = baseByName.get(w.name);
    if (!b) continue;
    const rpsDelta = (((w.reqPerSec - b.reqPerSec) / b.reqPerSec) * 100).toFixed(1);
    const p50Delta = (((w.latencyMs.p50 - b.latencyMs.p50) / b.latencyMs.p50) * 100).toFixed(1);
    const p99Delta = (((w.latencyMs.p99 - b.latencyMs.p99) / b.latencyMs.p99) * 100).toFixed(1);
    console.log(
      `${w.name}: ${b.reqPerSec} -> ${w.reqPerSec} req/s (${rpsDelta >= 0 ? "+" : ""}${rpsDelta}%), ` +
        `p50 ${b.latencyMs.p50}ms -> ${w.latencyMs.p50}ms (${p50Delta}%), ` +
        `p99 ${b.latencyMs.p99}ms -> ${w.latencyMs.p99}ms (${p99Delta}%)`,
    );
  }
  const rssB = baseline.memory.afterBench.rssMB;
  const rssC = current.memory.afterBench.rssMB;
  const heapB = baseline.memory.afterBench.heapUsedMB;
  const heapC = current.memory.afterBench.heapUsedMB;
  console.log(
    `Memory (afterBench): RSS ${rssB}MB -> ${rssC}MB, HeapUsed ${heapB}MB -> ${heapC}MB`,
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  console.log(`Starting server worker (target=${opts.target})...`);
  const { child, info } = await startWorker(opts.target);

  try {
    console.log(
      `Server ready: target=${info.target}, port=${info.port}, pid=${info.pid}, ` +
        `startup=${info.startupMs}ms, baselineRSS=${info.memory.rssMB}MB, baselineHeap=${info.memory.heapUsedMB}MB`,
    );

    // Quick initial warmup across all endpoints before taking post-warmup memory baseline
    for (const w of WORKLOADS) {
      await runPhase({
        port: info.port,
        workload: w,
        concurrency: Math.min(8, opts.concurrency),
        durationMs: 300,
        record: false,
      });
    }
    const afterInitialWarmupMemory = await queryMemory(child);

    const workloadResults = [];
    for (const w of WORKLOADS) {
      process.stdout.write(`Benchmarking ${w.name} (warmup ${opts.warmupMs}ms + measure ${opts.durationMs}ms @ c=${opts.concurrency})... `);
      await runPhase({
        port: info.port,
        workload: w,
        concurrency: opts.concurrency,
        durationMs: opts.warmupMs,
        record: false,
      });
      const stats = await runPhase({
        port: info.port,
        workload: w,
        concurrency: opts.concurrency,
        durationMs: opts.durationMs,
        record: true,
      });
      const memAfter = await queryMemory(child);
      stats.serverMemoryAfter = memAfter;
      workloadResults.push(stats);
      console.log(
        `${stats.reqPerSec} req/s | avg=${stats.latencyMs.avg}ms p50=${stats.latencyMs.p50}ms p95=${stats.latencyMs.p95}ms p99=${stats.latencyMs.p99}ms | errors=${stats.errors} | rss=${memAfter.rssMB}MB`,
      );
    }

    const afterBenchMemory = await queryMemory(child);

    const report = {
      schemaVersion: 1,
      timestamp: new Date().toISOString(),
      target: info.target,
      environment: {
        nodeVersion: info.nodeVersion,
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? "unknown",
        totalMemoryMB: Number((os.totalmem() / (1024 * 1024)).toFixed(0)),
      },
      config: {
        concurrency: opts.concurrency,
        warmupMs: opts.warmupMs,
        durationMs: opts.durationMs,
        keepAlive: true,
        host: "127.0.0.1",
        env: {
          NODE_ENV: "production",
          LOG_LEVEL: "silent",
          SCAN_RATE_LIMIT_WINDOW_MS: process.env.SCAN_RATE_LIMIT_WINDOW_MS ?? "500",
          SCAN_RATE_LIMIT_MAX: process.env.SCAN_RATE_LIMIT_MAX ?? "1000000",
        },
      },
      startup: {
        buildMs: info.buildMs,
        startupMs: info.startupMs,
        totalBootMs: info.totalBootMs,
      },
      memory: {
        baseline: info.memory,
        afterWarmup: afterInitialWarmupMemory,
        afterBench: afterBenchMemory,
      },
      workloads: workloadResults,
    };

    const defaultOutName =
      info.target === "express" ? "baseline-express.json" : `results-${info.target}.json`;
    const outPath = opts.out
      ? path.resolve(process.cwd(), opts.out)
      : path.join(__dirname, defaultOutName);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`\nSaved benchmark results to ${outPath}`);

    if (opts.compare) {
      const comparePath = path.resolve(process.cwd(), opts.compare);
      const baseline = JSON.parse(fs.readFileSync(comparePath, "utf8"));
      printComparison(baseline, report);
    }

    const totalErrors = workloadResults.reduce((acc, w) => acc + w.errors, 0);
    if (totalErrors > 0) {
      console.error(`WARNING: ${totalErrors} request errors occurred during benchmark.`);
      process.exitCode = 1;
    }
  } finally {
    await shutdownWorker(child);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
