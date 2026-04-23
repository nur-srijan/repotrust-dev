import { useMemo, useState } from "react";
import { useLocation, useParams } from "wouter";
import {
  useGetScan,
  getGetScanQueryKey,
  type VulnerabilityFinding,
  type SecretFinding,
  type StaticFinding,
} from "@workspace/api-client-react";
import { Layout } from "@/components/layout";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  AlertCircle,
  ArrowLeft,
  ExternalLink,
  KeyRound,
  ShieldAlert,
  FileWarning,
  Search,
} from "lucide-react";

const SEVERITY_ORDER: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  unknown: 4,
  error: 0,
  warning: 1,
  info: 2,
};

function severityColor(sev: string): string {
  switch (sev) {
    case "critical":
    case "error":
      return "bg-red-500/15 text-red-400 border-red-500/30";
    case "high":
      return "bg-orange-500/15 text-orange-400 border-orange-500/30";
    case "medium":
    case "warning":
      return "bg-amber-500/15 text-amber-400 border-amber-500/30";
    case "low":
    case "info":
      return "bg-sky-500/15 text-sky-400 border-sky-500/30";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
}

export function ScanFindings() {
  const params = useParams();
  const [, setLocation] = useLocation();
  const id = params.id!;
  const [query, setQuery] = useState("");

  const { data: scan, isLoading, isError } = useGetScan(id, {
    query: { queryKey: getGetScanQueryKey(id), enabled: !!id },
  });

  const vulnerabilities = useMemo<VulnerabilityFinding[]>(() => {
    const arr = scan?.findings?.vulnerabilities ?? [];
    return [...arr].sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9),
    );
  }, [scan]);

  const secrets = useMemo<SecretFinding[]>(
    () => scan?.findings?.secrets ?? [],
    [scan],
  );

  const staticIssues = useMemo<StaticFinding[]>(() => {
    const arr = scan?.findings?.staticIssues ?? [];
    return [...arr].sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9),
    );
  }, [scan]);

  const filterText = query.trim().toLowerCase();
  const filteredVulns = useMemo(
    () =>
      filterText
        ? vulnerabilities.filter(
            (v) =>
              v.id.toLowerCase().includes(filterText) ||
              v.pkgName.toLowerCase().includes(filterText) ||
              (v.title ?? "").toLowerCase().includes(filterText),
          )
        : vulnerabilities,
    [vulnerabilities, filterText],
  );
  const filteredSecrets = useMemo(
    () =>
      filterText
        ? secrets.filter(
            (s) =>
              s.ruleId.toLowerCase().includes(filterText) ||
              s.file.toLowerCase().includes(filterText),
          )
        : secrets,
    [secrets, filterText],
  );
  const filteredStatic = useMemo(
    () =>
      filterText
        ? staticIssues.filter(
            (s) =>
              s.checkId.toLowerCase().includes(filterText) ||
              s.file.toLowerCase().includes(filterText) ||
              s.message.toLowerCase().includes(filterText),
          )
        : staticIssues,
    [staticIssues, filterText],
  );

  if (isLoading) {
    return (
      <Layout>
        <div className="animate-pulse h-[400px] bg-muted/40 rounded-xl" />
      </Layout>
    );
  }

  if (isError || !scan) {
    return (
      <Layout>
        <div className="flex flex-col items-center justify-center py-20">
          <AlertCircle className="w-12 h-12 text-destructive mb-4" />
          <h2 className="text-2xl font-bold mb-2">Scan Not Found</h2>
          <Button onClick={() => setLocation("/")} variant="outline">
            <ArrowLeft className="w-4 h-4 mr-2" /> Return Home
          </Button>
        </div>
      </Layout>
    );
  }

  const repoName =
    scan.repoFullName || scan.repoUrl.split("/").slice(-2).join("/");

  return (
    <Layout>
      <div className="mb-6">
        <button
          onClick={() => setLocation(`/scan/${id}`)}
          className="text-sm text-muted-foreground hover:text-foreground flex items-center transition-colors"
          data-testid="link-back-to-scan"
        >
          <ArrowLeft className="w-4 h-4 mr-1" /> Back to score
        </button>
      </div>

      <div className="mb-6">
        <h1 className="text-2xl md:text-3xl font-black font-mono tracking-tight">
          {repoName}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Detailed findings — every vulnerability, secret, and code issue the
          scanners surfaced.
        </p>
      </div>

      <div className="mb-4 relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
        <Input
          placeholder="Filter by id, package, file, or message…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="pl-9"
          data-testid="input-findings-filter"
        />
      </div>

      <Tabs defaultValue="vulns" className="w-full">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="vulns" data-testid="tab-vulnerabilities">
            <ShieldAlert className="w-4 h-4 mr-2" /> CVEs ({vulnerabilities.length})
          </TabsTrigger>
          <TabsTrigger value="secrets" data-testid="tab-secrets">
            <KeyRound className="w-4 h-4 mr-2" /> Secrets ({secrets.length})
          </TabsTrigger>
          <TabsTrigger value="static" data-testid="tab-static">
            <FileWarning className="w-4 h-4 mr-2" /> Code Issues ({staticIssues.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="vulns" className="mt-4">
          {filteredVulns.length === 0 ? (
            <EmptyState
              title={
                vulnerabilities.length === 0
                  ? "No CVEs detected in dependencies."
                  : "No matches for your filter."
              }
              hint={
                vulnerabilities.length === 0 && !scan.scanners?.dependencies?.available
                  ? "Trivy was not available; only built-in heuristics ran. Install trivy for production-grade CVE coverage."
                  : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              {filteredVulns.map((v, i) => (
                <Card key={`${v.id}-${v.pkgName}-${i}`} className="p-4" data-testid={`card-vuln-${v.id}`}>
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge className={`uppercase text-xs ${severityColor(v.severity)}`} variant="outline">
                          {v.severity}
                        </Badge>
                        <a
                          href={v.primaryUrl ?? `https://nvd.nist.gov/vuln/detail/${v.id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-sm text-primary hover:underline inline-flex items-center gap-1"
                        >
                          {v.id}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <span className="text-sm text-muted-foreground">in</span>
                        <span className="font-mono text-sm">{v.pkgName}</span>
                      </div>
                      {v.title && (
                        <p className="text-sm mt-2 leading-snug">{v.title}</p>
                      )}
                      <div className="mt-2 text-xs text-muted-foreground font-mono space-x-3">
                        {v.installedVersion && (
                          <span>
                            installed: <span className="text-foreground">{v.installedVersion}</span>
                          </span>
                        )}
                        {v.fixedVersion ? (
                          <span>
                            fix: <span className="text-emerald-400">{v.fixedVersion}</span>
                          </span>
                        ) : (
                          <span className="text-amber-400">no fix yet</span>
                        )}
                      </div>
                      {v.references && v.references.length > 0 && (
                        <details className="mt-3">
                          <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground">
                            {v.references.length} reference link{v.references.length === 1 ? "" : "s"}
                          </summary>
                          <ul className="mt-2 space-y-1 text-xs">
                            {v.references.map((r) => (
                              <li key={r}>
                                <a
                                  href={r}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-primary hover:underline break-all inline-flex items-start gap-1"
                                >
                                  <ExternalLink className="w-3 h-3 mt-0.5 flex-shrink-0" />
                                  {r}
                                </a>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="secrets" className="mt-4">
          {filteredSecrets.length === 0 ? (
            <EmptyState
              title={
                secrets.length === 0
                  ? "No secrets detected."
                  : "No matches for your filter."
              }
              hint={
                secrets.length === 0 && !scan.scanners?.secrets?.available
                  ? "Gitleaks was not available; only built-in regex heuristics ran. Install gitleaks for production-grade secret detection."
                  : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              {filteredSecrets.map((s, i) => (
                <Card key={`${s.file}-${s.startLine}-${i}`} className="p-4" data-testid={`card-secret-${i}`}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge className={`uppercase text-xs ${severityColor("critical")}`} variant="outline">
                      secret
                    </Badge>
                    <span className="font-mono text-sm">{s.ruleId}</span>
                  </div>
                  {s.description && (
                    <p className="text-sm mt-2 text-muted-foreground">{s.description}</p>
                  )}
                  <div className="mt-2 font-mono text-xs">
                    <span className="text-muted-foreground">at </span>
                    <span>{s.file}</span>
                    <span className="text-muted-foreground">:</span>
                    <span>{s.startLine}</span>
                    {s.endLine !== s.startLine && (
                      <>
                        <span className="text-muted-foreground">-</span>
                        <span>{s.endLine}</span>
                      </>
                    )}
                  </div>
                  {s.redactedPreview && (
                    <div className="mt-2 font-mono text-xs bg-muted/50 rounded px-2 py-1 inline-block">
                      {s.redactedPreview}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="static" className="mt-4">
          {filteredStatic.length === 0 ? (
            <EmptyState
              title={
                staticIssues.length === 0
                  ? "No static-analysis findings."
                  : "No matches for your filter."
              }
              hint={
                staticIssues.length === 0 && !scan.scanners?.staticAnalysis?.available
                  ? "Semgrep was not available; only built-in heuristics ran. Install semgrep for production-grade analysis."
                  : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              {filteredStatic.map((s, i) => (
                <Card key={`${s.checkId}-${s.file}-${s.startLine}-${i}`} className="p-4" data-testid={`card-static-${i}`}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge className={`uppercase text-xs ${severityColor(s.severity)}`} variant="outline">
                      {s.severity}
                    </Badge>
                    {s.primaryUrl ? (
                      <a
                        href={s.primaryUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-sm text-primary hover:underline inline-flex items-center gap-1"
                      >
                        {s.checkId}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="font-mono text-sm">{s.checkId}</span>
                    )}
                  </div>
                  <p className="text-sm mt-2">{s.message}</p>
                  <div className="mt-2 font-mono text-xs text-muted-foreground">
                    {s.file}:{s.startLine}
                    {s.endLine !== s.startLine && `-${s.endLine}`}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </Layout>
  );
}

function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="text-center py-16 border border-dashed border-border rounded-xl">
      <p className="text-muted-foreground">{title}</p>
      {hint && (
        <p className="text-xs text-muted-foreground/80 mt-2 max-w-md mx-auto">
          {hint}
        </p>
      )}
    </div>
  );
}
