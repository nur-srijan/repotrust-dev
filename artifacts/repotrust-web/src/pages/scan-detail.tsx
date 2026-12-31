import { useLocation, useParams } from "wouter";
import { useGetScan, getGetScanQueryKey, useCreateScan, type ScannerInfo } from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Card } from "@/components/ui/card";
import { ScanGauge } from "@/components/scan-gauge";
import { RiskBadge, SeverityBadge } from "@/components/risk-badge";
import { Progress } from "@/components/ui/progress";
import { AlertCircle, ArrowLeft, CheckCircle2, GitCommit, Users, Star, AlertTriangle, FileCode2, Shield, Activity, GitPullRequest, CheckCircle, Beaker, ListChecks, RefreshCcw, Download, Printer, FileJson, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ScoreSparkline } from "@/components/score-sparkline";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";

export function ScanDetail() {
  const params = useParams();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const id = params.id!;

  const { data: scan, isLoading, isError } = useGetScan(id, {
    query: {
      queryKey: getGetScanQueryKey(id),
      enabled: !!id,
      retry: 3,
      refetchInterval: (q) => {
        const status = q.state.data?.status;
        if (status !== "pending" && status !== "running") return false;
        // Back off gently on transient network/restart errors instead of hammering.
        if (q.state.errorUpdateCount > 0) {
          return Math.min(10_000, 1500 * Math.pow(2, q.state.errorUpdateCount));
        }
        return 1500;
      },
    },
  });

  const createScan = useCreateScan({
    mutation: {
      onSuccess: (created) => {
        toast({
          title: "Re-scan started",
          description: "Running a fresh analysis…",
        });
        setLocation(`/scan/${created.id}`);
      },
      onError: (err: unknown) => {
        const msg =
          err && typeof err === "object" && "message" in err
            ? String((err as { message: unknown }).message)
            : "Could not start a new scan.";
        toast({
          title: "Re-scan failed",
          description: msg,
          variant: "destructive",
        });
      },
    },
  });

  const handleRescan = () => {
    if (!scan) return;
    createScan.mutate({ data: { repoUrl: scan.repoUrl, forceRefresh: true } });
  };

  const handleExportJson = () => {
    if (!scan) return;
    const blob = new Blob([JSON.stringify(scan, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const safeName = (scan.repoFullName || "scan").replace(/[^a-z0-9_.-]/gi, "_");
    a.download = `${safeName}-${scan.id.slice(0, 8)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    window.print();
  };

  if (isLoading) {
    return (
      <Layout>
        <div className="animate-pulse space-y-8">
          <div className="h-8 w-64 bg-muted rounded" />
          <div className="h-[400px] bg-muted/50 rounded-xl" />
        </div>
      </Layout>
    );
  }

  if (isError || !scan) {
    return (
      <Layout>
        <div className="flex flex-col items-center justify-center py-20">
          <AlertCircle className="w-12 h-12 text-destructive mb-4" />
          <h2 className="text-2xl font-bold mb-2">Scan Not Found</h2>
          <p className="text-muted-foreground mb-6">Could not retrieve the requested scan report.</p>
          <Button onClick={() => setLocation("/")} variant="outline">
            <ArrowLeft className="w-4 h-4 mr-2" /> Return Home
          </Button>
        </div>
      </Layout>
    );
  }

  const isRunning = scan.status === "pending" || scan.status === "running";
  const isFailed = scan.status === "failed";
  const repoName = scan.repoFullName || scan.repoUrl.split('/').slice(-2).join('/');

  return (
    <Layout>
      <div className="mb-6">
        <button 
          onClick={() => setLocation("/")}
          className="text-sm text-muted-foreground hover:text-foreground flex items-center transition-colors"
        >
          <ArrowLeft className="w-4 h-4 mr-1" /> New Scan
        </button>
      </div>

      <div className="flex items-start justify-between gap-4 mb-8 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-black font-mono tracking-tight">{repoName}</h1>
          <a href={scan.repoUrl} target="_blank" rel="noreferrer" className="text-sm text-primary hover:underline font-mono">
            {scan.repoUrl}
          </a>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {!isRunning && !isFailed && scan.cacheHit && (
            <span className="text-xs px-2.5 py-1 rounded border border-primary/30 bg-primary/10 text-primary font-mono">
              Cached
            </span>
          )}
          {!isRunning && !isFailed && scan.analysisTier && scan.analysisTier !== "full" && (
            <span className="text-xs px-2.5 py-1 rounded border border-border bg-muted/50 text-muted-foreground font-mono uppercase">
              {scan.analysisTier} scan
            </span>
          )}
          {!isRunning && !isFailed && scan.riskLevel && (
            <RiskBadge risk={scan.riskLevel} className="text-sm px-4 py-1" />
          )}
          <div className="flex items-center gap-2 print:hidden">
            <Button
              variant="outline"
              size="sm"
              onClick={handleRescan}
              disabled={createScan.isPending || isRunning}
              data-testid="button-rescan"
            >
              <RefreshCcw
                className={`w-4 h-4 mr-2 ${createScan.isPending ? "animate-spin" : ""}`}
              />
              {createScan.isPending ? "Starting…" : "Re-scan"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" data-testid="button-export">
                  <Download className="w-4 h-4 mr-2" />
                  Export
                  <ChevronDown className="w-3 h-3 ml-1 opacity-60" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={handleExportJson} data-testid="export-json">
                  <FileJson className="w-4 h-4 mr-2" /> Download JSON
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handlePrint} data-testid="export-pdf">
                  <Printer className="w-4 h-4 mr-2" /> Print / Save as PDF
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {isRunning && (
        <Card className="p-8 border-primary/20 bg-primary/5 flex flex-col items-center justify-center text-center space-y-6">
          <Activity className="w-12 h-12 text-primary animate-pulse" />
          <div className="w-full max-w-md space-y-2">
            <div className="flex justify-between text-sm font-mono">
              <span className="text-primary font-bold uppercase tracking-wider">{scan.currentStage || "Initializing..."}</span>
              <span>{scan.progress}%</span>
            </div>
            <Progress value={scan.progress} className="h-2" />
          </div>
          <p className="text-muted-foreground text-sm max-w-md">
            Analyzing repository metadata, dependency trees, and commit history. This usually takes 15-30 seconds.
          </p>
        </Card>
      )}

      {isFailed && (
        <Card className="p-8 border-destructive/20 bg-destructive/5 flex flex-col items-center justify-center text-center space-y-4">
          <AlertCircle className="w-12 h-12 text-destructive" />
          <h3 className="text-xl font-bold text-destructive">Scan Failed</h3>
          <p className="text-muted-foreground font-mono bg-card px-4 py-2 rounded text-sm border border-destructive/10">
            {scan.errorMessage || "Unknown error occurred during analysis."}
          </p>
          <Button onClick={() => setLocation("/")} variant="outline" className="mt-4">
            Try Another Repository
          </Button>
        </Card>
      )}

      {scan.status === "complete" && (
        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
          
          {/* Top Section: Gauge & Summary */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <Card className="p-6 flex flex-col items-center justify-center bg-card border-border">
              <ScanGauge score={scan.score || 0} risk={scan.riskLevel} />
            </Card>
            <Card className="p-6 md:col-span-2 bg-card border-border flex flex-col justify-center">
              <h3 className="text-sm font-bold uppercase tracking-widest text-muted-foreground mb-4 flex items-center gap-2">
                <FileCode2 className="w-4 h-4" /> Executive Summary
              </h3>
              <p className="text-lg leading-relaxed">
                {scan.summary || "Analysis complete. Review the factors below."}
              </p>
            </Card>
          </div>

          {/* Score history (only renders when 2+ scans exist for this repo) */}
          {scan.repoFullName && (
            <ScoreSparkline
              repoFullName={scan.repoFullName}
              currentScanId={scan.id}
            />
          )}

          {/* View detailed findings */}
          {scan.findings &&
            (scan.findings.vulnerabilities.length > 0 ||
              scan.findings.secrets.length > 0 ||
              scan.findings.staticIssues.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/50 px-4 py-3">
                <div className="flex items-center gap-3 text-sm">
                  <ListChecks className="w-4 h-4 text-primary" />
                  <span>
                    <span className="font-mono font-bold">
                      {scan.findings.vulnerabilities.length}
                    </span>{" "}
                    CVEs ·{" "}
                    <span className="font-mono font-bold">
                      {scan.findings.secrets.length}
                    </span>{" "}
                    secrets ·{" "}
                    <span className="font-mono font-bold">
                      {scan.findings.staticIssues.length}
                    </span>{" "}
                    code issues
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLocation(`/scan/${id}/findings`)}
                  data-testid="button-view-findings"
                >
                  View detailed findings →
                </Button>
              </div>
            )}

          {/* Scanner Provenance */}
          {scan.scanners && (scan.scanners.secrets || scan.scanners.dependencies || scan.scanners.staticAnalysis) && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                <Beaker className="w-4 h-4" /> Scanner Sources
              </h3>
              <TooltipProvider delayDuration={150}>
                <div className="flex flex-wrap gap-2">
                  {scan.scanners.secrets && (
                    <ScannerBadge label="Secrets" info={scan.scanners.secrets} />
                  )}
                  {scan.scanners.dependencies && (
                    <ScannerBadge label="Dependencies" info={scan.scanners.dependencies} />
                  )}
                  {scan.scanners.staticAnalysis && (
                    <ScannerBadge label="Static Analysis" info={scan.scanners.staticAnalysis} />
                  )}
                </div>
              </TooltipProvider>
            </div>
          )}

          {/* Signals Grid */}
          {scan.signals && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                <Activity className="w-4 h-4" /> Telemetry Data
              </h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard 
                  label="Critical Vulns" 
                  value={scan.signals.criticalVulns} 
                  icon={<AlertTriangle className="w-4 h-4 text-destructive" />} 
                  alert={scan.signals.criticalVulns > 0} 
                />
                <StatCard 
                  label="Secrets Found" 
                  value={scan.signals.secretsFound} 
                  icon={<Shield className="w-4 h-4 text-destructive" />} 
                  alert={scan.signals.secretsFound > 0} 
                />
                <StatCard 
                  label="Bus Factor" 
                  value={scan.signals.busFactor} 
                  icon={<Users className="w-4 h-4 text-primary" />} 
                  alert={scan.signals.busFactor <= 1} 
                />
                <StatCard 
                  label="Outdated Deps" 
                  value={`${(scan.signals.outdatedDependenciesRatio * 100).toFixed(0)}%`} 
                  icon={<GitPullRequest className="w-4 h-4 text-primary" />} 
                />
                <StatCard 
                  label="Stars" 
                  value={scan.signals.stars.toLocaleString()} 
                  icon={<Star className="w-4 h-4 text-primary" />} 
                />
                <StatCard 
                  label="Contributors" 
                  value={scan.signals.contributorCount.toLocaleString()} 
                  icon={<Users className="w-4 h-4 text-primary" />} 
                />
                <StatCard 
                  label="Last Commit" 
                  value={`${scan.signals.lastCommitDays} days ago`} 
                  icon={<GitCommit className="w-4 h-4 text-primary" />} 
                  alert={scan.signals.lastCommitDays > 180} 
                />
                <StatCard 
                  label="CI Present" 
                  value={scan.signals.ciPresent ? "Yes" : "No"} 
                  icon={scan.signals.ciPresent ? <CheckCircle2 className="w-4 h-4 text-emerald-500" /> : <AlertCircle className="w-4 h-4 text-amber-500" />} 
                />
              </div>
            </div>
          )}

          {/* Factors Breakdown */}
          <div className="space-y-4">
            <h3 className="text-sm font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
              <Shield className="w-4 h-4" /> Factor Breakdown
            </h3>
            <div className="bg-card border border-border rounded-lg overflow-hidden divide-y divide-border/50">
              {scan.factors.map((factor) => (
                <div key={factor.key} className="p-4 md:p-5 hover:bg-muted/20 transition-colors flex flex-col md:flex-row gap-4 md:items-start justify-between">
                  <div className="space-y-1.5 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{factor.label}</span>
                      <SeverityBadge severity={factor.severity} />
                    </div>
                    <p className="text-sm text-muted-foreground leading-relaxed">{factor.explanation}</p>
                  </div>
                  <div className="flex items-center gap-6 md:justify-end min-w-[200px]">
                    <div className="text-right">
                      <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Value</div>
                      <div className="font-mono text-sm font-semibold">{factor.value}</div>
                    </div>
                    <div className="text-right w-16">
                      <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Impact</div>
                      <div className={`font-mono font-bold ${factor.impact > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                        {factor.impact > 0 ? `-${factor.impact}` : "0"}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              {scan.factors.length === 0 && (
                <div className="p-8 text-center text-muted-foreground">
                  No factors recorded for this scan.
                </div>
              )}
            </div>
          </div>

        </div>
      )}
    </Layout>
  );
}

const TOOL_DISPLAY_NAMES: Record<string, string> = {
  gitleaks: "Gitleaks",
  trivy: "Trivy",
  semgrep: "Semgrep",
  heuristic: "Heuristic fallback",
};

// Which production-grade scanner each dimension expects when available.
// Used to give an accurate fallback message that names the missing tool.
const EXPECTED_TOOL_BY_LABEL: Record<string, string> = {
  Secrets: "Gitleaks",
  Dependencies: "Trivy",
  "Static Analysis": "Semgrep",
};

function ScannerBadge({ label, info }: { label: string; info: ScannerInfo }) {
  const isReal = info.available;
  const displayTool = TOOL_DISPLAY_NAMES[info.tool] ?? info.tool;
  const versionSuffix = isReal && info.version ? ` ${info.version}` : "";
  const badgeText = isReal
    ? `${displayTool}${versionSuffix}`
    : "Heuristic fallback";

  const expectedTool = EXPECTED_TOOL_BY_LABEL[label] ?? "the production-grade scanner";
  const tooltipText = isReal
    ? `${label} were scanned with ${displayTool}${versionSuffix}, a production-grade open-source scanner.`
    : `${expectedTool} wasn't available on the server, so ${label.toLowerCase()} were estimated with a built-in conservative heuristic instead.`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-mono cursor-help ${
            isReal
              ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200"
              : "border-amber-500/30 bg-amber-500/5 text-amber-200"
          }`}
          data-testid={`scanner-badge-${label.toLowerCase().replace(/\s+/g, "-")}`}
        >
          {isReal ? (
            <CheckCircle className="w-3.5 h-3.5" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5" />
          )}
          <span className="uppercase tracking-wider text-[10px] text-muted-foreground">
            {label}
          </span>
          <span className="font-bold">{badgeText}</span>
        </div>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs leading-relaxed">
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  );
}

function StatCard({ label, value, icon, alert = false }: { label: string, value: string | number, icon: React.ReactNode, alert?: boolean }) {
  return (
    <Card className={`p-4 border ${alert ? 'border-destructive/30 bg-destructive/5' : 'border-border/50 bg-card/50'}`}>
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</span>
      </div>
      <div className="text-xl font-mono font-bold">{value}</div>
    </Card>
  );
}
