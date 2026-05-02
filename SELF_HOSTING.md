# Self-Hosting RepoTrust

This guide covers how to deploy RepoTrust using Docker, either locally or on a cloud provider like Google Cloud Run.

## Prerequisites

1.  **Docker**: Ensure Docker is installed and running on your system.
2.  **GitHub OAuth App**:
    *   Go to [GitHub Developer Settings](https://github.com/settings/developers) -> OAuth Apps.
    *   Create a new OAuth App.
    *   **Homepage URL**: Your app URL (e.g., `http://localhost:8080` for local testing).
    *   **Authorization callback URL**: `https://<YOUR_APP_URL>/api/auth/github/callback`.
3.  **Clerk Account**:
    *   Set up a project at [Clerk](https://clerk.com).
    *   Obtain your Publishable Key and Secret Key.

## Environment Variables

Create a `.env` file in the root directory (see `.env.example` for a template).

| Variable | Description |
| :--- | :--- |
| `DATABASE_URL` | PostgreSQL connection string (Supabase or local). |
| `VITE_CLERK_PUBLISHABLE_KEY` | Your Clerk Publishable Key. |
| `CLERK_SECRET_KEY` | Your Clerk Secret Key. |
| `GITHUB_CLIENT_ID` | From your GitHub OAuth App. |
| `GITHUB_CLIENT_SECRET` | From your GitHub OAuth App. |
| `GITHUB_OAUTH_STATE_SECRET` | A random 32+ character string for CSRF protection. |
| `APP_URL` | The public URL where the app is hosted (e.g. `http://localhost:8080`). |

## Local Deployment (Docker)

### 1. Build the Image
```bash
docker build -t repotrust .
```

### 2. Run the Container
```bash
docker run -d \
  -p 8080:8080 \
  --env-file .env \
  --name repotrust-app \
  repotrust
```

## Cloud Deployment (Google Cloud Run)

RepoTrust is optimized for Cloud Run. 

1.  **Build and Push**: Use Google Cloud Build or push your image to Google Artifact Registry.
2.  **Deploy**:
    *   **Memory**: Allocate at least **2GB RAM** (Semgrep and Trivy can be memory-intensive).
    *   **CPU**: Allocate at least **2 vCPUs**.
    *   **Ingress**: Allow all traffic.
    *   **Env Vars**: Configure the environment variables listed above in the Cloud Run console.

## Updating the App

To update, pull the latest code, rebuild the image, and restart the container:
```bash
docker stop repotrust-app
docker rm repotrust-app
docker build -t repotrust .
docker run -d -p 8080:8080 --env-file .env --name repotrust-app repotrust
```
