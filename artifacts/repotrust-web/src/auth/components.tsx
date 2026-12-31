import { lazy, Suspense, type ReactNode } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { LogOut, Settings as SettingsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppAuth } from "./context";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

const LazyClerkSignInPage = lazy(() =>
  import("./clerk-auth").then((m) => ({ default: m.ClerkSignInPage })),
);

const LazyClerkSignUpPage = lazy(() =>
  import("./clerk-auth").then((m) => ({ default: m.ClerkSignUpPage })),
);

export function SignedInGate({
  children,
  fallback = null,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const { authMode, isLoaded, isSignedIn } = useAppAuth();
  if (authMode === "local") {
    return <>{children}</>;
  }
  if (!isLoaded) {
    return null;
  }
  return <>{isSignedIn ? children : fallback}</>;
}

export function SignedOutGate({ children }: { children: ReactNode }) {
  const { authMode, isLoaded, isSignedIn } = useAppAuth();
  if (authMode === "local") {
    return null;
  }
  if (!isLoaded || isSignedIn) {
    return null;
  }
  return <>{children}</>;
}

function UserMenu() {
  const { user, signOut } = useAppAuth();
  const initials =
    user?.firstName?.[0] ??
    user?.username?.[0] ??
    user?.primaryEmail?.[0] ??
    "?";
  const label =
    user?.primaryEmail ?? user?.username ?? user?.fullName ?? "Signed in";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="w-9 h-9 rounded-full bg-primary/10 border border-primary/30 text-primary font-bold uppercase text-xs flex items-center justify-center hover:bg-primary/20 transition-colors"
          data-testid="button-user-menu"
        >
          {user?.imageUrl ? (
            <img
              src={user.imageUrl}
              alt=""
              className="w-full h-full rounded-full object-cover"
            />
          ) : (
            initials.toUpperCase()
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px]">
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col">
            <span className="text-xs uppercase tracking-wider text-muted-foreground">
              Signed in as
            </span>
            <span className="font-mono text-sm truncate">{label}</span>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings" className="cursor-pointer">
            <SettingsIcon className="w-4 h-4 mr-2" />
            Settings
          </Link>
        </DropdownMenuItem>
        {signOut && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="cursor-pointer"
              onClick={() => signOut({ redirectUrl: basePath || "/" })}
              data-testid="button-sign-out"
            >
              <LogOut className="w-4 h-4 mr-2" />
              Sign out
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AuthControls() {
  const [location] = useLocation();
  const { authMode, isLoaded, isSignedIn } = useAppAuth();

  if (authMode === "local") {
    return (
      <>
        <Link
          href="/history"
          className={`hover:text-foreground transition-colors ${location === "/history" ? "text-foreground font-semibold" : "text-muted-foreground"}`}
          data-testid="link-history"
        >
          History
        </Link>
        <Link
          href="/settings"
          className={`hover:text-foreground transition-colors inline-flex items-center gap-1.5 ${location === "/settings" ? "text-foreground font-semibold" : "text-muted-foreground"}`}
          data-testid="link-settings"
        >
          <SettingsIcon className="w-4 h-4" />
          Settings
        </Link>
      </>
    );
  }

  if (!isLoaded) {
    return null;
  }

  if (isSignedIn) {
    return (
      <>
        <Link
          href="/history"
          className={`hover:text-foreground transition-colors ${location === "/history" ? "text-foreground font-semibold" : "text-muted-foreground"}`}
        >
          History
        </Link>
        <UserMenu />
      </>
    );
  }

  return (
    <>
      <Link href="/sign-in">
        <Button size="sm" variant="ghost">
          Sign in
        </Button>
      </Link>
      <Link href="/sign-up">
        <Button size="sm" data-testid="button-sign-up">
          Get started
        </Button>
      </Link>
    </>
  );
}

export function SignInRoute() {
  const { authMode } = useAppAuth();
  if (authMode === "local") {
    return <Redirect to="/" />;
  }
  return (
    <Suspense fallback={null}>
      <LazyClerkSignInPage />
    </Suspense>
  );
}

export function SignUpRoute() {
  const { authMode } = useAppAuth();
  if (authMode === "local") {
    return <Redirect to="/" />;
  }
  return (
    <Suspense fallback={null}>
      <LazyClerkSignUpPage />
    </Suspense>
  );
}
