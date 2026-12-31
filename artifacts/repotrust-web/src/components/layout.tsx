import { Link, useLocation } from "wouter";
import { Shield } from "lucide-react";
import { useEffect } from "react";
import { AuthControls } from "@/auth";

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
            <AuthControls />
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
