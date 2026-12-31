/**
 * Clerk Frontend API Proxy Hook
 *
 * Proxies Clerk Frontend API requests through your domain, enabling Clerk
 * authentication on custom domains and .replit.app deployments without
 * requiring CNAME DNS configuration.
 *
 * AUTH CONFIGURATION: To manage users, enable/disable login providers
 * (Google, GitHub, etc.), change app branding, or configure OAuth credentials,
 * use the Auth pane in the workspace toolbar. There is no external Clerk
 * dashboard — all auth configuration is done through the Auth pane.
 *
 * IMPORTANT:
 * - Only active in production (Clerk proxying doesn't work for dev instances)
 * - Must be registered in an `onRequest` hook BEFORE body parsing (streams raw bytes)
 */

import type { onRequestAsyncHookHandler } from "fastify";
import { createProxyMiddleware } from "http-proxy-middleware";

const CLERK_FAPI = "https://frontend-api.clerk.dev";
export const CLERK_PROXY_PATH = "/api/__clerk";

export function clerkProxyMiddleware(): onRequestAsyncHookHandler {
  // Only run proxy in production — Clerk proxying doesn't work for dev instances
  if (process.env.NODE_ENV !== "production") {
    return async () => {};
  }

  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    return async () => {};
  }

  const proxy = createProxyMiddleware({
    target: CLERK_FAPI,
    changeOrigin: true,
    pathRewrite: (path: string) =>
      path.replace(new RegExp(`^${CLERK_PROXY_PATH}`), ""),
    on: {
      proxyReq: (proxyReq, req) => {
        const xfp = req.headers["x-forwarded-proto"];
        const protocol =
          (Array.isArray(xfp) ? xfp[0] : xfp)?.split(",")[0]?.trim() ||
          ((req.socket as { encrypted?: boolean } | undefined)?.encrypted
            ? "https"
            : "http");
        const host = req.headers.host || "";
        const proxyUrl = `${protocol}://${host}${CLERK_PROXY_PATH}`;

        proxyReq.setHeader("Clerk-Proxy-Url", proxyUrl);
        proxyReq.setHeader("Clerk-Secret-Key", secretKey);

        const xff = req.headers["x-forwarded-for"];
        const clientIp =
          (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim() ||
          req.socket?.remoteAddress ||
          "";
        if (clientIp) {
          proxyReq.setHeader("X-Forwarded-For", clientIp);
        }
      },
    },
  });

  return async (request, reply) => {
    const pathname = (request.url || "").split("?")[0] ?? "";
    if (
      pathname !== CLERK_PROXY_PATH &&
      !pathname.startsWith(`${CLERK_PROXY_PATH}/`)
    ) {
      return;
    }

    reply.hijack();
    proxy(request.raw, reply.raw, (err?: unknown) => {
      if (err && !reply.raw.headersSent && !reply.raw.writableEnded) {
        reply.raw.statusCode = 502;
        reply.raw.end("Bad Gateway");
      }
    });
  };
}
