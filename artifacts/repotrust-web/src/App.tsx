import { useEffect, useRef } from "react";
import {
  Switch,
  Route,
  Router as WouterRouter,
  Redirect,
  useLocation,
} from "wouter";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  ClerkProvider,
  SignIn,
  SignUp,
  Show,
  useClerk,
} from "@clerk/react";
import { shadcn } from "@clerk/themes";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";

import { Home } from "@/pages/home";
import { ScanDetail } from "@/pages/scan-detail";
import { ScanFindings } from "@/pages/scan-findings";
import { History } from "@/pages/history";
import { Settings } from "@/pages/settings";

const queryClient = new QueryClient();

const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as
  | string
  | undefined;
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL as
  | string
  | undefined;

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

if (!clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY");
}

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
    colorPrimary: "hsl(14 100% 55%)",
    colorForeground: "hsl(210 40% 96%)",
    colorMutedForeground: "hsl(215 20% 65%)",
    colorDanger: "hsl(0 84% 60%)",
    colorBackground: "hsl(220 26% 8%)",
    colorInput: "hsl(220 20% 12%)",
    colorInputForeground: "hsl(210 40% 96%)",
    colorNeutral: "hsl(220 14% 22%)",
    fontFamily:
      "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Monaco, Consolas, monospace",
    borderRadius: "0.5rem",
  },
  elements: {
    rootBox: "w-full",
    cardBox:
      "bg-[hsl(220_26%_10%)] border border-[hsl(220_14%_20%)] rounded-2xl w-[440px] max-w-full overflow-hidden shadow-2xl",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer:
      "!shadow-none !border-0 !bg-[hsl(220_26%_9%)] !rounded-none border-t !border-t-[hsl(220_14%_18%)]",
    headerTitle: "text-[hsl(210_40%_96%)] font-semibold tracking-tight",
    headerSubtitle: "text-[hsl(215_20%_65%)]",
    socialButtonsBlockButton:
      "bg-[hsl(14_100%_55%)] hover:bg-[hsl(14_100%_50%)] border-0 text-white",
    socialButtonsBlockButtonText: "text-white font-semibold",
    formFieldLabel: "text-[hsl(210_40%_96%)] font-medium",
    formFieldInput:
      "bg-[hsl(220_20%_12%)] border-[hsl(220_14%_22%)] text-[hsl(210_40%_96%)]",
    formButtonPrimary:
      "bg-[hsl(14_100%_55%)] hover:bg-[hsl(14_100%_50%)] text-white font-semibold",
    footerActionLink: "text-[hsl(14_100%_60%)] hover:text-[hsl(14_100%_65%)]",
    footerActionText: "text-[hsl(215_20%_65%)]",
    dividerText: "text-[hsl(215_20%_65%)]",
    dividerLine: "bg-[hsl(220_14%_22%)]",
    identityPreviewEditButton: "text-[hsl(14_100%_60%)]",
    formFieldSuccessText: "text-[hsl(142_70%_50%)]",
    alertText: "text-[hsl(210_40%_96%)]",
    alert: "bg-[hsl(220_20%_12%)] border-[hsl(220_14%_22%)]",
    otpCodeFieldInput:
      "bg-[hsl(220_20%_12%)] border-[hsl(220_14%_22%)] text-[hsl(210_40%_96%)]",
    logoBox: "justify-center py-2",
    logoImage: "h-10 w-auto",
    main: "gap-6",
    footerAction: "justify-center",
    formFieldRow: "gap-2",
  },
};

function SignInPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4 font-mono">
      <SignIn
        routing="path"
        path={`${basePath}/sign-in`}
        signUpUrl={`${basePath}/sign-up`}
      />
    </div>
  );
}

function SignUpPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4 font-mono">
      <SignUp
        routing="path"
        path={`${basePath}/sign-up`}
        signInUrl={`${basePath}/sign-in`}
      />
    </div>
  );
}

function Protected({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Show when="signed-in">{children}</Show>
      <Show when="signed-out">
        <Redirect to="/sign-in" />
      </Show>
    </>
  );
}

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

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();
  return (
    <ClerkProvider
      publishableKey={clerkPubKey!}
      proxyUrl={clerkProxyUrl}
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
      <QueryClientProvider client={queryClient}>
        <ClerkQueryClientCacheInvalidator />
        <TooltipProvider>
          <Switch>
            <Route path="/" component={Home} />
            <Route path="/sign-in/*?" component={SignInPage} />
            <Route path="/sign-up/*?" component={SignUpPage} />
            <Route path="/scan/:id/findings" component={ScanFindings} />
            <Route path="/scan/:id" component={ScanDetail} />
            <Route path="/history">
              <Protected>
                <History />
              </Protected>
            </Route>
            <Route path="/settings">
              <Protected>
                <Settings />
              </Protected>
            </Route>
            <Route component={NotFound} />
          </Switch>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      <ClerkProviderWithRoutes />
    </WouterRouter>
  );
}

export default App;
