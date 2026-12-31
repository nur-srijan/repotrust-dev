import type { AppConfig } from "../config";
import { clerkAuthAdapter } from "./clerk";
import { localAuthAdapter, LOCAL_USER_ID } from "./local";
import type { AuthAdapter, AuthMode, AuthResult } from "./types";

export type { AuthAdapter, AuthMode, AuthResult };
export { clerkAuthAdapter, localAuthAdapter, LOCAL_USER_ID };

export function createAuthAdapter(config: AppConfig): AuthAdapter {
  return config.authMode === "clerk" ? clerkAuthAdapter : localAuthAdapter;
}
