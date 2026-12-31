import { createContext, useContext } from "react";
import type { CapabilitiesResponse } from "@workspace/api-client-react";

export interface AppUser {
  id: string;
  firstName: string | null;
  username: string | null;
  fullName: string | null;
  primaryEmail: string | null;
  imageUrl: string | null;
}

export interface AppAuthContextValue {
  authMode: CapabilitiesResponse["authMode"];
  capabilities: CapabilitiesResponse;
  isLoaded: boolean;
  isSignedIn: boolean;
  user: AppUser | null;
  signOut: ((options?: { redirectUrl?: string }) => Promise<void> | void) | null;
}

export const AppAuthContext = createContext<AppAuthContextValue | null>(null);

export function useAppAuth(): AppAuthContextValue {
  const ctx = useContext(AppAuthContext);
  if (!ctx) {
    throw new Error("useAppAuth must be used within an AuthProvider");
  }
  return ctx;
}
