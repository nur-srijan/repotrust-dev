# Stage 1: Build environment
FROM node:24-slim AS builder

# Install system dependencies needed for building (e.g. native modules)
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install pnpm
RUN npm install -g pnpm

WORKDIR /app

# 1. Copy workspace manifests first to leverage Docker layer caching
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
# Copy all package.json files from the workspace
COPY artifacts/api-server/package.json ./artifacts/api-server/
COPY artifacts/repotrust-web/package.json ./artifacts/repotrust-web/
COPY lib/db/package.json ./lib/db/
COPY lib/api-zod/package.json ./lib/api-zod/
COPY lib/api-spec/package.json ./lib/api-spec/
COPY lib/api-client-react/package.json ./lib/api-client-react/
COPY lib/scanner/package.json ./lib/scanner/
COPY scripts/package.json ./scripts/

# 2. Install dependencies (frozen-lockfile for consistency)
ARG CACHE_BUST=1
ENV PORT=8080
ENV BASE_PATH=/
RUN pnpm install --frozen-lockfile --ignore-scripts

# 3. Copy the rest of the source code
COPY . .

# 4. Build all packages in the workspace (zero Clerk keys needed at build time)
RUN pnpm run build

# Stage 2: Runtime environment
FROM node:24-slim AS runner

ARG TARGETARCH

# Install Runtime Dependencies (Git + Security Tools)
RUN apt-get update && apt-get install -y \
    git \
    curl \
    wget \
    gnupg \
    python3 \
    python3-pip \
    && rm -rf /var/lib/apt/lists/*

# --- Install Security Tools ---

# 1. Install Trivy
RUN wget -qO - https://aquasecurity.github.io/trivy-repo/deb/public.key | gpg --dearmor | tee /usr/share/keyrings/trivy.gpg > /dev/null \
    && echo "deb [signed-by=/usr/share/keyrings/trivy.gpg] https://aquasecurity.github.io/trivy-repo/deb generic main" | tee -a /etc/apt/sources.list.d/trivy.list \
    && apt-get update && apt-get install -y trivy \
    && rm -rf /var/lib/apt/lists/*

# 2. Install Gitleaks (multi-arch: linux/amd64 and linux/arm64)
RUN GITLEAKS_ARCH=$(case "${TARGETARCH:-$(uname -m)}" in \
      amd64|x86_64) echo "x64" ;; \
      arm64|aarch64) echo "arm64" ;; \
      *) echo "Unsupported architecture: ${TARGETARCH:-$(uname -m)}" >&2; exit 1 ;; \
    esac) \
    && wget -q "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_${GITLEAKS_ARCH}.tar.gz" -O /tmp/gitleaks.tar.gz \
    && tar -zxf /tmp/gitleaks.tar.gz -C /tmp gitleaks \
    && mv /tmp/gitleaks /usr/local/bin/gitleaks \
    && rm -f /tmp/gitleaks.tar.gz

# 3. Install Semgrep
RUN pip3 install --no-cache-dir semgrep --break-system-packages

WORKDIR /app

# 5. Copy built artifacts, Drizzle SQL migrations, and node_modules from builder
COPY --from=builder --chown=node:node /app /app

# Prepare non-root cache directory and pre-warm Trivy vulnerability DB at build time
# so Cloud Run scale-to-zero cold starts don't re-download the DB on first wake-up.
RUN mkdir -p /home/node/.cache /home/node/.semgrep && chown -R node:node /home/node

USER node

RUN trivy image --download-db-only --quiet || true

# Set production environment
ENV NODE_ENV=production
ENV PORT=8080

# Cloud Run / Docker expect the app to listen on PORT
EXPOSE 8080

# Run bundled Fastify API server directly with Node
CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
