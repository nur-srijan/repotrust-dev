import { useListScans } from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Link, useLocation } from "wouter";
import { format } from "date-fns";
import { RiskBadge } from "@/components/risk-badge";
import { Clock, Search, ArrowRight } from "lucide-react";
import { Card } from "@/components/ui/card";

export function History() {
  const [, setLocation] = useLocation();
  const { data: scans, isLoading } = useListScans({ limit: 50 });

  return (
    <Layout>
      <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
        <div>
          <h1 className="text-3xl font-black tracking-tight mb-2">Scan History</h1>
          <p className="text-muted-foreground">Archive of all previously analyzed repositories.</p>
        </div>
        <Link href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-primary hover:text-primary/80 transition-colors">
          <Search className="w-4 h-4" /> New Scan
        </Link>
      </div>

      <Card className="border-border overflow-hidden">
        {isLoading ? (
          <div className="divide-y divide-border/50">
            {[1, 2, 3, 4, 5].map(i => (
              <div key={i} className="p-4 flex items-center justify-between">
                <div className="space-y-2">
                  <div className="h-5 w-48 bg-muted rounded animate-pulse" />
                  <div className="h-3 w-32 bg-muted/50 rounded animate-pulse" />
                </div>
                <div className="h-8 w-16 bg-muted rounded animate-pulse" />
              </div>
            ))}
          </div>
        ) : !scans || scans.length === 0 ? (
          <div className="p-12 text-center flex flex-col items-center">
            <Clock className="w-12 h-12 text-muted-foreground/30 mb-4" />
            <h3 className="text-lg font-bold mb-2">No history found</h3>
            <p className="text-muted-foreground mb-6">You haven't run any repository scans yet.</p>
            <Link href="/" className="inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2">
              Run First Scan
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-border/50">
            {scans.map(scan => {
              const repoName = scan.repoFullName || scan.repoUrl.split('/').slice(-2).join('/');
              const isFailed = scan.status === "failed";
              const isPending = scan.status === "pending" || scan.status === "running";

              return (
                <button
                  key={scan.id}
                  onClick={() => setLocation(`/scan/${scan.id}`)}
                  className="w-full p-4 hover:bg-muted/20 transition-colors flex items-center justify-between group text-left"
                >
                  <div className="flex flex-col md:flex-row md:items-center gap-1 md:gap-4 flex-1 min-w-0">
                    <span className="font-bold font-mono text-base group-hover:text-primary transition-colors truncate">
                      {repoName}
                    </span>
                    <span className="text-xs text-muted-foreground flex items-center gap-1 shrink-0">
                      <Clock className="w-3 h-3" />
                      {format(new Date(scan.createdAt), "MMM d, yyyy HH:mm")}
                    </span>
                  </div>

                  <div className="flex items-center gap-4 md:gap-8 shrink-0 ml-4">
                    <div className="flex items-center gap-3">
                      {isPending ? (
                        <span className="text-xs text-primary font-bold uppercase tracking-wider animate-pulse">Running</span>
                      ) : isFailed ? (
                        <span className="text-xs text-destructive font-bold uppercase tracking-wider">Failed</span>
                      ) : (
                        <>
                          <RiskBadge risk={scan.riskLevel} />
                          <span className="font-mono font-bold text-lg hidden md:inline-block w-8 text-right">
                            {scan.score}
                          </span>
                        </>
                      )}
                    </div>
                    <ArrowRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors opacity-0 md:opacity-100 -ml-4 group-hover:ml-0 group-hover:translate-x-1 duration-200" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Card>
    </Layout>
  );
}
