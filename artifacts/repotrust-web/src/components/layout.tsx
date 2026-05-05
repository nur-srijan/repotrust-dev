import { Link, useLocation } from "wouter";
import { Shield, LogOut, Settings as SettingsIcon } from "lucide-react";
import { useEffect } from "react";
import { Show, useUser, useClerk } from "@clerk/react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function UserMenu() {
  const { user } = useUser();
  const { signOut } = useClerk();
  const initials =
    user?.firstName?.[0] ??
    user?.username?.[0] ??
    user?.primaryEmailAddress?.emailAddress?.[0] ??
    "?";
  const label =
    user?.primaryEmailAddress?.emailAddress ??
    user?.username ??
    user?.fullName ??
    "Signed in";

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
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="cursor-pointer"
          onClick={() => signOut({ redirectUrl: basePath || "/" })}
          data-testid="button-sign-out"
        >
          <LogOut className="w-4 h-4 mr-2" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Layout({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();

  useEffect(() => {
    document.documentElement.classList.add("dark");
  }, []);

  return (
    <div className="min-h-[100dvh] flex flex-col bg-background text-foreground font-mono selection:bg-primary/30 selection:text-primary">
      <header className="border-b border-border/50 bg-card/50 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-4 md:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="w-8 h-8 rounded bg-primary/10 border border-primary/20 flex items-center justify-center group-hover:bg-primary/20 transition-colors">
              <Shield className="w-4 h-4 text-primary" />
            </div>
            <span className="font-bold tracking-tight text-lg">RepoTrust</span>
          </Link>
          <nav className="flex items-center gap-6 text-sm">
            <Link
              href="/"
              className={`hover:text-foreground transition-colors ${location === "/" ? "text-foreground font-semibold" : "text-muted-foreground"}`}
            >
              New Scan
            </Link>
            <Show when="signed-in">
              <Link
                href="/history"
                className={`hover:text-foreground transition-colors ${location === "/history" ? "text-foreground font-semibold" : "text-muted-foreground"}`}
              >
                History
              </Link>
              <UserMenu />
            </Show>
            <Show when="signed-out">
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
            </Show>
          </nav>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 md:px-8 py-8 md:py-12">
        {children}
      </main>

      <footer className="border-t border-border/50 py-8 text-center text-sm text-muted-foreground">
        <p>RepoTrust — Codebase Intelligence & Trust Scoring</p>
        <div className="flex flex-wrap items-center justify-center gap-4 md:gap-6 mt-4 text-xs">
          <Link href="/privacy" className="hover:text-foreground transition-colors">Privacy Policy</Link>
          <Link href="/tos" className="hover:text-foreground transition-colors">Terms of Service</Link>
          <a href="https://github.com/nur-srijan/Decision-Maker-Tool" target="_blank" rel="noopener noreferrer" className="hover:text-foreground transition-colors">GitHub</a>
          <a href="https://github.com/nur-srijan/Decision-Maker-Tool/issues" target="_blank" rel="noopener noreferrer" className="hover:text-foreground transition-colors">Report an Issue</a>
          <Link href="/security" className="hover:text-foreground transition-colors">Security</Link>
        </div>
      </footer>
    </div>
  );
}
