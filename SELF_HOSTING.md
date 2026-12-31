# Self-Hosting RepoTrust

This guide covers how to deploy RepoTrust using Docker, either locally with Docker Compose or on a cloud platform such as Google Cloud Run.

## Prerequisites

1. **Docker**: Ensure Docker (with Buildx / Docker Compose) is installed and running.
2. *(Optional)* **GitHub Personal Access Token (PAT)**: Only required if you want to scan **private** repositories. You can supply `GITHUB_TOKEN` as an environment variable or save a PAT in the UI under **Settings** (`/settings`).
3. *(Optional, Hosted Multi-User Only)* **Clerk & GitHub OAuth**: Self-hosted deployments run in single-user `local` mode by default and **do not require Clerk or a GitHub OAuth App**. Database migrations run automatically on startup.

## Environment Variables

For local Docker Compose, no `.env` file is required — RepoTrust boots in `local` mode out of the box. To customize settings or run a standalone container, copy `.env.example` to `.env`:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Yes (standalone) | Set by Compose | PostgreSQL connection string. |
| `AUTH_MODE` | No | Auto (`local` if no `CLERK_SECRET_KEY`, else `clerk`) | `local` (single-user, zero Clerk) or `clerk` (multi-user). |
| `GITHUB_TOKEN` | No | — | Optional GitHub PAT (`repo` scope) fallback for private repo scans in `local` mode. |
| `PORT` | No | `8080` | HTTP listen port. |
| `TRUST_PROXY` | No | `1` | Upstream proxy hops (`1`, `2`, `true`, `false`, or CIDR list). |
| `CORS_ORIGIN` | No | Reflective (`*`) | Comma-separated allowed origins, or `false` to disable. |
| `CLERK_PUBLISHABLE_KEY` | Clerk mode only | — | Runtime Clerk Publishable Key (served via `/api/capabilities`). |
| `CLERK_SECRET_KEY` | Clerk mode only | — | Clerk Secret Key. |
| `CLERK_PROXY_URL` | No | — | Optional Clerk Frontend API proxy URL. |
| `GITHUB_CLIENT_ID` | OAuth only | — | GitHub OAuth App Client ID. |
| `GITHUB_CLIENT_SECRET` | OAuth only | — | GitHub OAuth App Client Secret. |
| `GITHUB_OAUTH_STATE_SECRET` | OAuth only | — | Random 32+ char secret for HMAC OAuth state signing. |
| `APP_URL` | OAuth only | `http://localhost:8080` | Public URL of your app (no trailing slash). |

## Local Deployment (Docker Compose)

1. **Clone the repository**:
   ```bash
   git clone https://github.com/your-username/RepoTrust.git
   cd RepoTrust
   ```

2. **Start the application** (database schema is initialized automatically on first boot):
   ```bash
   docker compose up -d --build
   ```

The app will be available at `http://localhost:8080`.

## Manual Docker Deployment

If you already have a PostgreSQL database and want to run only the application container:

### 1. Build the Multi-Arch Image (`amd64` / `arm64`)
```bash
docker build -t repotrust .
```

### 2. Run the Container
Minimal self-hosted run (zero Clerk keys needed):
```bash
docker run -d \
  -p 8080:8080 \
  -e DATABASE_URL="postgresql://user:password@host:5432/repotrust" \
  --name repotrust-app \
  repotrust
```

Or with an env file:
```bash
docker run -d \
  -p 8080:8080 \
  --env-file .env \
  --name repotrust-app \
  repotrust
```

## Cloud Deployment (Google Cloud Run)

RepoTrust builds cleanly for both `linux/amd64` and `linux/arm64` and loads Clerk/OAuth config at runtime (no build-time secret args required).

1. **Build and Push**: Build for `linux/amd64` (e.g. `docker buildx build --platform linux/amd64 ...`) or use Google Cloud Build and push to Google Artifact Registry.
2. **Deploy**:
   * **Memory**: Allocate at least **2GB RAM** (Semgrep and Trivy can be memory-intensive).
   * **CPU**: Allocate at least **2 vCPUs**.
   * **Ingress**: Allow all traffic.
   * **Env Vars**: Configure `DATABASE_URL`, and for multi-user hosted deployments add `AUTH_MODE=clerk`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and optional GitHub OAuth vars (`TRUST_PROXY` as needed for Cloud Run).

## Updating the App

```bash
docker compose up -d --build
```
