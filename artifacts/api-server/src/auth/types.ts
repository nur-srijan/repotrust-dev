import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig, AuthMode } from "../config";

export type { AuthMode };

export interface AuthResult {
  userId: string | null;
  mode: AuthMode;
}

export interface AuthAdapter {
  readonly mode: AuthMode;
  register(app: FastifyInstance, config: AppConfig): Promise<void>;
  authenticate(request: FastifyRequest): Promise<AuthResult> | AuthResult;
  requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  optionalAuth(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  resolveGithubToken(
    userId: string | null,
    config: AppConfig,
  ): Promise<string | null>;
}
