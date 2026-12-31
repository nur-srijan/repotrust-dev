import { useState } from "react";
import { useLocation, Link } from "wouter";
import { useCreateScan, useListScans, getListScansQueryKey } from "@workspace/api-client-react";
import { SignedInGate, SignedOutGate, useAppAuth } from "@/auth";
import { Layout } from "@/components/layout";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, ArrowRight, ShieldAlert, GitBranch, Activity, Clock, ShieldCheck } from "lucide-react";
import { RiskBadge } from "@/components/risk-badge";
import { formatDistanceToNow } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";

export function Home() {
  const [repoUrl, setRepoUrl] = useState("");
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const { isSignedIn } = useAppAuth();

  const createScan = useCreateScan();
  const { data: recentScans, isLoading } = useListScans(
    { limit: 3 },
    {
      query: {
        queryKey: getListScansQueryKey({ limit: 3 }),
        enabled: !!isSignedIn,
      },
    },
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoUrl.trim()) return;

    createScan.mutate(
      { data: { repoUrl } },
      {
        onSuccess: (scan) => {
          queryClient.invalidateQueries({ queryKey: getListScansQueryKey() });
          setLocation(`/scan/${scan.id}`);
        }
      }
    );
  };

  return (
    <Layout>
      <div className="flex flex-col items-center justify-center min-h-[60vh] max-w-3xl mx-auto text-center space-y-8">
        
        <div className="space-y-4">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-xs font-semibold uppercase tracking-wider mb-4">
            <Activity className="w-3.5 h-3.5" />
            System Online
          </div>
          <h1 className="text-4xl md:text-6xl font-black tracking-tight leading-tight">
            Trust no code. <br/>
            <span className="text-muted-foreground">Verify everything.</span>
          </h1>
          <p className="text-lg text-muted-foreground max-w-xl mx-auto">
            Deep forensic analysis for GitHub repositories. Evaluate dependencies for security risks, maintenance health, and codebase quality before you commit.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="w-full max-w-xl relative group mt-8">
          <div className="absolute inset-0 bg-primary/20 blur-xl rounded-full opacity-0 group-focus-within:opacity-100 transition-opacity duration-500" />
          <div className="relative flex items-center bg-card border border-border rounded-lg shadow-lg overflow-hidden focus-within:ring-2 focus-within:ring-primary focus-within:border-primary transition-all">
            <div className="pl-4 text-muted-foreground">
              <Search className="w-5 h-5" />
            </div>
            <Input
              type="url"
              placeholder="https://github.com/owner/repo"
              className="border-0 focus-visible:ring-0 bg-transparent h-14 text-lg font-mono placeholder:text-muted-foreground/50"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              required
              disabled={createScan.isPending}
            />
            <Button 
              type="submit" 
              size="lg" 
              className="h-14 rounded-none px-8 font-bold tracking-wide"
              disabled={createScan.isPending}
              data-testid="button-scan"
            >
              {createScan.isPending ? (
                "INITIATING..."
              ) : (
                <>SCAN REPO<ArrowRight className="w-4 h-4 ml-2" /></>
              )}
            </Button>
          </div>
        </form>

        <SignedOutGate>
          <div className="mt-4 text-sm text-muted-foreground flex items-center justify-center gap-1">
            To scan private repositories and save your scan history, 
            <Link href="/sign-in">
              <Button variant="link" className="p-0 h-auto font-bold text-primary">Sign in</Button>
            </Link>
          </div>
        </SignedOutGate>

        <SignedInGate>
        <div className="w-full max-w-xl pt-16">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Recent Scans</h3>
          </div>
          
          <div className="space-y-3">
            {isLoading ? (
              <div className="space-y-3">
                {[1,2,3].map(i => (
                  <div key={i} className="h-16 bg-muted/50 rounded animate-pulse" />
                ))}
              </div>
            ) : recentScans?.length === 0 ? (
              <div className="text-center py-8 border border-dashed rounded text-sm text-muted-foreground">
                No scans recorded yet. Enter a repository URL to begin.
              </div>
            ) : (
              recentScans?.map(scan => (
                <button
                  key={scan.id}
                  onClick={() => setLocation(`/scan/${scan.id}`)}
                  className="w-full flex items-center justify-between p-4 rounded bg-card border border-border hover:border-primary/50 transition-colors text-left group"
                >
                  <div className="flex flex-col">
                    <span className="font-bold font-mono group-hover:text-primary transition-colors">{scan.repoFullName || scan.repoUrl.split('/').slice(-2).join('/')}</span>
                    <span className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatDistanceToNow(new Date(scan.createdAt), { addSuffix: true })}
                    </span>
                  </div>
                  <div className="flex items-center gap-4">
                    {scan.status === "complete" && scan.score !== null ? (
                      <div className="flex flex-col items-end">
                        <span className="font-bold text-lg">{scan.score}</span>
                        <RiskBadge risk={scan.riskLevel} />
                      </div>
                    ) : scan.status === "failed" ? (
                      <span className="text-xs text-destructive font-bold uppercase tracking-wider">Failed</span>
                    ) : (
                      <span className="text-xs text-primary font-bold uppercase tracking-wider animate-pulse">Running</span>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
        </SignedInGate>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 w-full max-w-4xl mt-12 pt-12 border-t border-border/50 text-sm text-left">
          <div>
            <ShieldAlert className="w-5 h-5 text-primary mb-3" />
            <h4 className="font-bold mb-1">Vulnerability Detection</h4>
            <p className="text-muted-foreground">Scans dependencies for known CVEs and identifies hardcoded secrets.</p>
          </div>
          <div>
            <GitBranch className="w-5 h-5 text-primary mb-3" />
            <h4 className="font-bold mb-1">Maintenance Health</h4>
            <p className="text-muted-foreground">Analyzes commit frequency, bus factor, and community engagement.</p>
          </div>
          <div>
            <ShieldCheck className="w-5 h-5 text-primary mb-3" />
            <h4 className="font-bold mb-1">Best Practices</h4>
            <p className="text-muted-foreground">Verifies CI/CD pipelines, licensing, and documentation presence.</p>
          </div>
        </div>
      </div>
    </Layout>
  );
}

