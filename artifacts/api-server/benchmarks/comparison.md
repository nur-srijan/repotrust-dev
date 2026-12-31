# Express vs Fastify Benchmark Comparison

- **Baseline**: [baseline-express.json](./baseline-express.json) (`2026-12-04T15:08:58.248Z`)
- **Fastify**: [results-fastify.json](./results-fastify.json) (`2026-12-04T15:20:25.259Z`)
- **Environment**: Node `v22.20.0`, `darwin` (`arm64`), Apple M2 (8 CPUs), 16384 MB RAM
- **Config**: `127.0.0.1:0` (isolated worker process), HTTP keep-alive, `concurrency=32`, `warmup=1500ms`, `duration=5000ms` per workload, `NODE_ENV=production`, `LOG_LEVEL=silent`, `SCAN_RATE_LIMIT_WINDOW_MS=500`, `SCAN_RATE_LIMIT_MAX=1000000`, `0` errors across all workloads.

## Throughput & Latency

| Workload | Express req/s | Fastify req/s | Throughput Delta | Express p50 / p99 | Fastify p50 / p99 | p50 / p99 Delta |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `healthz_get` (`GET /api/healthz` -> 200) | 6,606.86 | 16,688.41 | +152.6% | 4.56ms / 9.857ms | 1.74ms / 4.287ms | -61.8% / -56.5% |
| `scans_post_validation_400` (`POST /api/scans` -> 400) | 5,913.14 | 14,082.94 | +138.2% | 5.223ms / 9.756ms | 2.1ms / 4.403ms | -59.8% / -54.9% |
| `scans_get_unauth_401` (`GET /api/scans` -> 401) | 6,655.34 | 17,164.58 | +157.9% | 4.619ms / 8.945ms | 1.728ms / 3.597ms | -62.6% / -59.8% |
| `not_found_404` (`GET /api/nonexistent` -> 404) | 7,105.59 | 17,182.43 | +141.8% | 4.36ms / 7.331ms | 1.733ms / 3.495ms | -60.3% / -52.3% |
| `cors_preflight_options` (`OPTIONS /api/healthz` -> 204) | 13,632.55 | 41,206.32 | +202.3% | 2.109ms / 4.614ms | 0.678ms / 1.957ms | -67.9% / -57.6% |

## Memory & Startup

| Metric | Express | Fastify | Delta |
| --- | ---: | ---: | ---: |
| Startup (`startupMs`) | 53.96 ms | 86.39 ms | +32.43 ms |
| Memory at boot (`RSS` / `heapUsed`) | 73.72 MB / 17.61 MB | 80.55 MB / 20.70 MB | +9.3% / +17.5% |
| Memory after warmup (`RSS` / `heapUsed`) | 179.17 MB / 40.91 MB | 97.22 MB / 25.98 MB | -45.7% / -36.5% |
| Memory after all workloads (`RSS` / `heapUsed`) | 188.84 MB / 78.30 MB | 114.94 MB / 25.56 MB | -39.1% / -67.4% |

## Conclusion

No regressions on any runtime workload: Fastify delivers **+138.2% to +202.3% higher throughput**, **-59.8% to -67.9% lower median latency**, **-52.3% to -59.8% lower p99 latency**, and **-39.1% lower RSS / -67.4% lower heapUsed** under sustained load, with **0 errors**.
