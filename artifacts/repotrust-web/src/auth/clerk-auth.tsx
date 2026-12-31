import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  ClerkProvider,
  SignIn,
  SignUp,
  useAuth,
  useClerk,
  useUser,
} from "@clerk/react";
import { shadcn } from "@clerk/themes";
import type { CapabilitiesResponse } from "@workspace/api-client-react";
import { AppAuthContext, type AppAuthContextValue } from "./context";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: "clerk",
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: basePath || "/",
    logoImageUrl:
      typeof window !== "undefined"
        ? `${window.location.origin}${basePath}/logo.svg`
        : "/logo.svg",
  },
  variables: {
    colorPrimary: "hsl(var(--primary))",
    colorForeground: "hsl(var(--foreground))",
    colorMutedForeground: "hsl(var(--muted-foreground))",
    colorDanger: "hsl(var(--destructive))",
    colorBackground: "hsl(var(--background))",
    colorInput: "hsl(var(--input))",
    colorInputForeground: "hsl(var(--foreground))",
    colorNeutral: "hsl(var(--muted))",
    fontFamily: "var(--app-font-sans)",
    borderRadius: "var(--radius)",
  },
  elements: {
    rootBox: "w-full flex justify-center items-center",
    cardBox:
      "bg-card border border-border rounded-xl w-[440px] max-w-full overflow-hidden shadow-2xl",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer:
      "!shadow-none !border-0 !bg-card !rounded-none border-t border-border",
    headerTitle: "text-card-foreground font-semibold tracking-tight",
    headerSubtitle: "text-muted-foreground",
    socialButtonsBlockButton:
      "bg-background hover:bg-muted border border-border text-foreground",
    socialButtonsBlockButtonText: "text-foreground font-semibold",
    formFieldLabel: "text-foreground font-medium",
    formFieldInput:
      "bg-background border border-input text-foreground focus:ring-ring",
    formButtonPrimary:
      "bg-primary hover:bg-primary/90 text-primary-foreground font-semibold",
    footerActionLink: "text-primary hover:text-primary/90",
    footerActionText: "text-muted-foreground",
    dividerText: "text-muted-foreground",
    dividerLine: "bg-border",
    identityPreviewEditButton: "text-primary",
    formFieldSuccessText: "text-emerald-500",
    alertText: "text-foreground",
    alert: "bg-background border-border",
    otpCodeFieldInput: "bg-background border-border text-foreground",
    logoBox: "justify-center py-2",
    logoImage: "h-10 w-auto",
    main: "gap-6",
    footerAction: "justify-center",
    formFieldRow: "gap-2",
  },
};

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const qc = useQueryClient();
  const prev = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const id = user?.id ?? null;
      if (prev.current !== undefined && prev.current !== id) qc.clear();
      prev.current = id;
    });
    return unsubscribe;
  }, [addListener, qc]);
  return null;
}

function ClerkAppAuthBridge({
  capabilities,
  children,
}: {
  capabilities: CapabilitiesResponse;
  children: ReactNode;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const { user } = useUser();
  const { signOut } = useClerk();

  const value = useMemo<AppAuthContextValue>(
    () => ({
      authMode: "clerk",
      capabilities,
      isLoaded,
      isSignedIn: Boolean(isSignedIn),
      user: user
        ? {
            id: user.id,
            firstName: user.firstName ?? null,
            username: user.username ?? null,
            fullName: user.fullName ?? null,
            primaryEmail: user.primaryEmailAddress?.emailAddress ?? null,
            imageUrl: user.imageUrl ?? null,
          }
        : null,
      signOut: (options) =>
        signOut({ redirectUrl: options?.redirectUrl ?? (basePath || "/") }),
    }),
    [capabilities, isLoaded, isSignedIn, user, signOut],
  );

  return (
    <AppAuthContext.Provider value={value}>{children}</AppAuthContext.Provider>
  );
}

export function ClerkAuthProvider({
  capabilities,
  publishableKey,
  proxyUrl,
  children,
}: {
  capabilities: CapabilitiesResponse;
  publishableKey: string;
  proxyUrl?: string | null;
  children: ReactNode;
}) {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      proxyUrl={proxyUrl ?? undefined}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: "Sign in to RepoTrust",
            subtitle:
              "Score any GitHub repository — public or private — on a 0 to 100 trust scale.",
          },
        },
        signUp: {
          start: {
            title: "Create your RepoTrust account",
            subtitle: "Audit your repos in minutes.",
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <ClerkQueryClientCacheInvalidator />
      <ClerkAppAuthBridge capabilities={capabilities}>
        {children}
      </ClerkAppAuthBridge>
    </ClerkProvider>
  );
}

export function ClerkSignInPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4 font-sans">
      <SignIn
        routing="path"
        path={`${basePath}/sign-in`}
        signUpUrl={`${basePath}/sign-up`}
      />
    </div>
  );
}

export function ClerkSignUpPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4 font-sans">
      <SignUp
        routing="path"
        path={`${basePath}/sign-up`}
        signInUrl={`${basePath}/sign-in`}
        fallbackRedirectUrl={`${basePath}/settings`}
      />
    </div>
  );
}
