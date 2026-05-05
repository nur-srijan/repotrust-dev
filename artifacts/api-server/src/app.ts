import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import router from "./routes";
import { logger } from "./lib/logger";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
} from "./middlewares/clerkProxyMiddleware";
import path from "node:path";
import fs from "node:fs";

const app: Express = express();

// Behind the Replit proxy: trust the X-Forwarded-* headers from the single
// upstream hop so req.ip reflects the real client IP (used by the per-IP
// rate limiter on /api/scans).
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Clerk proxy must come before body parsers (it streams raw bytes).
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());

app.use(cors({ credentials: true, origin: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(clerkMiddleware());

app.use("/api", router);

// Static file serving for the frontend
// In production (Docker), the frontend build is located in the workspace relative to the server
// Robust path resolution for monorepo (checks local and root-level paths)
const getFrontendPath = () => {
  const rootPath = path.resolve(process.cwd(), "artifacts/repotrust-web/dist/public");
  const localPath = path.resolve(process.cwd(), "../../artifacts/repotrust-web/dist/public");

  if (fs.existsSync(rootPath)) return rootPath;
  if (fs.existsSync(localPath)) return localPath;
  return rootPath; // fallback
};

const frontendPath = getFrontendPath();

if (fs.existsSync(frontendPath)) {
  logger.info({ path: frontendPath }, "Serving static frontend files");
  app.use(express.static(frontendPath));

  // Catch-all route to serve index.html for client-side routing (SPA)
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith("/api")) {
      return next();
    }
    res.sendFile(path.join(frontendPath, "index.html"));
  });
} else {
  logger.warn(
    { path: frontendPath },
    "Frontend build directory not found. API-only mode.",
  );
}

export default app;
