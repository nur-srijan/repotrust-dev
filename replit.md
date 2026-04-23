# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.

## Recent Updates (2026-04-23)
- **Report export**: Scan detail page has an Export menu — Download JSON (sanitized filename) and Print / Save as PDF (uses `window.print()` plus `@media print` styles in `src/index.css` to hide nav/buttons and force a paper-friendly theme).
- **One-click re-scan**: Re-scan button on scan detail POSTs to `/api/scans` with the same repo URL, shows toast feedback, and redirects to the new scan.
- **Score history per repo**: `GET /api/scans` accepts a `repoFullName` query param. New `ScoreSparkline` component (recharts) renders on scan detail when ≥2 completed scans exist for the repo. Includes accessible pill list of all scans for keyboard navigation.
