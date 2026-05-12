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
COPY scripts/package.json ./scripts/

# 2. Install dependencies (frozen-lockfile for consistency)
ARG CACHE_BUST=1
ARG VITE_CLERK_PUBLISHABLE_KEY
ARG VITE_CLERK_PROXY_URL
ENV VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_CLERK_PROXY_URL=$VITE_CLERK_PROXY_URL
ENV PORT=8080
ENV BASE_PATH=/
RUN pnpm install --frozen-lockfile --ignore-scripts

# 3. Copy the rest of the source code
COPY . .

# 4. Build all packages in the workspace
RUN pnpm run build

# Stage 2: Runtime environment
FROM node:24-slim AS runner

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
    && apt-get update && apt-get install -y trivy

# 2. Install Gitleaks
RUN wget https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_arm64.tar.gz \
    && tar -zxvf gitleaks_8.30.1_linux_arm64.tar.gz \
    && mv gitleaks /usr/local/bin/gitleaks \
    && rm gitleaks_8.30.1_linux_arm64.tar.gz

# 3. Install Semgrep
RUN pip3 install semgrep --break-system-packages

WORKDIR /app

# Install pnpm globally in the runner for workspace execution
RUN npm install -g pnpm

# 5. Copy built artifacts and node_modules from builder
COPY --from=builder /app /app

# Set production environment
ENV NODE_ENV=production
ENV PORT=8080

# Cloud Run / Render expect the app to listen on PORT
EXPOSE 8080

# Start the API server package
# This uses the pnpm filter to run the start script in the specific backend package
CMD ["pnpm", "--filter", "@workspace/api-server", "run", "start"]
