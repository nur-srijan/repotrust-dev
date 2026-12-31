import { lazy, Suspense, useMemo, type ReactNode } from "react";
import {
  getGetCapabilitiesQueryKey,
  useGetCapabilities,
  type CapabilitiesResponse,
} from "@workspace/api-client-react";
import { AppAuthContext, type AppAuthContextValue, type AppUser } from "./context";

const LazyClerkAuthProvider = lazy(() =>
  import("./clerk-auth").then((m) => ({ default: m.ClerkAuthProvider })),
);

const envClerkPubKey =
  (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined) || null;
const envClerkProxyUrl =
  (import.meta.env.VITE_CLERK_PROXY_URL as string | undefined) || null;

const LOCAL_USER: AppUser = {
  id: "local",
  firstName: "Local",
  username: "local",
  fullName: "Local Workspace",
  primaryEmail: null,
  imageUrl: null,
};

function AuthLoadingScreen() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background text-muted-foreground font-mono text-sm">
      Initializing workspace…
    </div>
  );
}

function MissingClerkKeyError() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4 font-sans">
      <div className="max-w-md rounded-xl border border-destructive/30 bg-card p-6 text-center space-y-2">
        <h1 className="text-lg font-bold text-foreground">
          Authentication configuration error
        </h1>
        <p className="text-sm text-muted-foreground">
          Server is configured for Clerk authentication, but no Clerk
          publishable key was provided by{" "}
          <code className="font-mono">/api/capabilities</code> or{" "}
          <code className="font-mono">VITE_CLERK_PUBLISHABLE_KEY</code>.
        </p>
      </div>
    </div>
  );
}

function LocalAuthProvider({
  capabilities,
  children,
}: {
  capabilities: CapabilitiesResponse;
  children: ReactNode;
}) {
  const value = useMemo<AppAuthContextValue>(
    () => ({
      authMode: "local",
      capabilities,
      isLoaded: true,
      isSignedIn: true,
      user: LOCAL_USER,
      signOut: null,
    }),
    [capabilities],
  );

  return (
    <AppAuthContext.Provider value={value}>{children}</AppAuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { data, isPending } = useGetCapabilities({
    query: {
      queryKey: getGetCapabilitiesQueryKey(),
      staleTime: Infinity,
      retry: 1,
    },
  });

  const capabilities = useMemo<CapabilitiesResponse | null>(() => {
    if (isPending) return null;
    if (data) {
      return {
        ...data,
        clerkPublishableKey: data.clerkPublishableKey ?? envClerkPubKey,
        clerkProxyUrl: data.clerkProxyUrl ?? envClerkProxyUrl,
      };
    }
    if (envClerkPubKey) {
      return {
        authMode: "clerk",
        clerkPublishableKey: envClerkPubKey,
        clerkProxyUrl: envClerkProxyUrl,
        githubOAuthEnabled: false,
        patEnabled: true,
      };
    }
    return {
      authMode: "local",
      clerkPublishableKey: null,
      clerkProxyUrl: null,
      githubOAuthEnabled: false,
      patEnabled: true,
    };
  }, [data, isPending]);

  if (!capabilities) {
    return <AuthLoadingScreen />;
  }

  if (capabilities.authMode === "local") {
    return (
      <LocalAuthProvider capabilities={capabilities}>
        {children}
      </LocalAuthProvider>
    );
  }

  if (!capabilities.clerkPublishableKey) {
    return <MissingClerkKeyError />;
  }

  return (
    <Suspense fallback={<AuthLoadingScreen />}>
      <LazyClerkAuthProvider
        capabilities={capabilities}
        publishableKey={capabilities.clerkPublishableKey}
        proxyUrl={capabilities.clerkProxyUrl}
      >
        {children}
      </LazyClerkAuthProvider>
    </Suspense>
  );
}
