import type { FastifyReply, FastifyRequest } from "fastify";
import { clerkAuthAdapter } from "../auth/clerk";

export type AuthedRequest = FastifyRequest;

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const adapter = request.server?.auth ?? clerkAuthAdapter;
  return adapter.requireAuth(request, reply);
}

export async function optionalAuth(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const adapter = request.server?.auth ?? clerkAuthAdapter;
  return adapter.optionalAuth(request, reply);
}
