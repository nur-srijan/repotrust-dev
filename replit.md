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
- **Multi-user auth (Clerk)**: Clerk identity protects `/history`, `/settings`, and `GET /api/scans` (list) + `/api/me/*`. Anonymous users can still scan public repos — `POST /api/scans` and `GET /api/scans/:id` use `optionalAuth`; anon scans have `userId=null` and are NOT saved to any user's history. Auth users only see their own scans; an owned scan cannot be viewed by another auth user.
- **Per-user GitHub PAT**: Users paste a GitHub PAT in `/settings`, validated via GitHub API (requires `repo` scope); stored in `user_tokens`. Scan runner fetches the PAT when the scan owner has one and passes it to git clone via a temp `GIT_ASKPASS` helper (token NEVER appears in argv, clone URL, or git stderr). Stderr is sanitized to redact any credential-bearing URLs before logging.
- **Report export**: Scan detail page has an Export menu — Download JSON (sanitized filename) and Print / Save as PDF (uses `window.print()` plus `@media print` styles in `src/index.css` to hide nav/buttons and force a paper-friendly theme).
- **One-click re-scan**: Re-scan button on scan detail POSTs to `/api/scans` with the same repo URL, shows toast feedback, and redirects to the new scan.
- **Score history per repo**: `GET /api/scans` accepts a `repoFullName` query param. New `ScoreSparkline` component (recharts) renders on scan detail when ≥2 completed scans exist for the repo. Includes accessible pill list of all scans for keyboard navigation.
