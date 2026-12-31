import { useState, useEffect } from "react";
import {
  useGetMyGithubToken,
  useSetMyGithubToken,
  useDeleteMyGithubToken,
  getGetMyGithubTokenQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Layout } from "@/components/layout";
import { useAppAuth } from "@/auth";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  KeyRound,
  CheckCircle2,
  Trash2,
  ExternalLink,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";

const GithubIcon = ({ className }: { className?: string }) => (
  <svg
    role="img"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    fill="currentColor"
  >
    <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
  </svg>
);

export function Settings() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { capabilities } = useAppAuth();
  const githubOAuthEnabled = capabilities.githubOAuthEnabled;
  const patEnabled = capabilities.patEnabled;
  const [token, setToken] = useState("");
  const [showManualPat, setShowManualPat] = useState(!githubOAuthEnabled);
  const [, setLocation] = useLocation();

  const { data: status, isLoading } = useGetMyGithubToken();

  // Handle redirect back from GitHub OAuth (?github=connected|error|cancelled)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const github = params.get("github");
    if (!github) return;

    // Strip the query param from the URL without a reload
    const clean = window.location.pathname;
    window.history.replaceState({}, "", clean);

    if (github === "connected") {
      queryClient.invalidateQueries({
        queryKey: getGetMyGithubTokenQueryKey(),
      });
      toast({
        title: "GitHub connected",
        description:
          "Your GitHub account is now linked. Private repos are scannable.",
      });
    } else if (github === "cancelled") {
      toast({
        title: "GitHub connection cancelled",
        description: "You can connect at any time from this page.",
        variant: "destructive",
      });
    } else if (github === "error") {
      const reason = params.get("reason") ?? "unknown";
      toast({
        title: "GitHub connection failed",
        description: `Something went wrong (${reason}). Please try again.`,
        variant: "destructive",
      });
    }
  }, [queryClient, toast, setLocation]);

  const setMutation = useSetMyGithubToken({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: getGetMyGithubTokenQueryKey(),
        });
        setToken("");
        toast({
          title: "GitHub token saved",
          description:
            "Private repositories you own are now accessible to the scanner.",
        });
      },
      onError: (err: unknown) => {
        const message =
          err instanceof Error
            ? err.message
            : "Could not save token. Double-check it and try again.";
        toast({
          title: "Token not saved",
          description: message,
          variant: "destructive",
        });
      },
    },
  });

  const deleteMutation = useDeleteMyGithubToken({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: getGetMyGithubTokenQueryKey(),
        });
        toast({
          title: "GitHub token removed",
          description: "Private repositories will no longer be scannable.",
        });
      },
    },
  });

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) return;
    setMutation.mutate({ data: { token: trimmed } });
  };

  return (
    <Layout>
      <div className="max-w-2xl mx-auto space-y-8">
        <div className="space-y-2">
          <h1 className="text-3xl font-black tracking-tight">Settings</h1>
          <p className="text-muted-foreground">
            Manage how RepoTrust talks to GitHub on your behalf.
          </p>
        </div>

        <Card className="p-6 space-y-6">
          {/* Header */}
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
              <GithubIcon className="w-5 h-5 text-primary" />
            </div>
            <div className="flex-1">
              <h2 className="font-bold text-lg">GitHub Access</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Required to scan{" "}
                <span className="font-semibold">private</span> repositories.
                Your token is stored securely and is never displayed back to you
                after saving.
              </p>
            </div>
          </div>

          {/* Current connection status */}
          {isLoading ? (
            <div className="h-16 bg-muted/50 rounded animate-pulse" />
          ) : status?.connected ? (
            <div className="flex items-center justify-between p-4 rounded border border-primary/30 bg-primary/5">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="w-5 h-5 text-primary" />
                <div>
                  <div className="font-semibold text-sm">
                    Connected as{" "}
                    <span className="font-mono">
                      {status.githubLogin ?? "unknown"}
                    </span>
                  </div>
                  {status.updatedAt ? (
                    <div className="text-xs text-muted-foreground">
                      Saved{" "}
                      {formatDistanceToNow(new Date(status.updatedAt), {
                        addSuffix: true,
                      })}
                    </div>
                  ) : null}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => deleteMutation.mutate()}
                disabled={deleteMutation.isPending}
                data-testid="button-remove-token"
              >
                <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                Disconnect
              </Button>
            </div>
          ) : (
            <div className="flex items-start gap-2 p-3 rounded border border-border/60 bg-muted/30 text-sm">
              <ShieldAlert className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
              <span className="text-muted-foreground">
                No GitHub account connected. You can still scan public
                repositories.
              </span>
            </div>
          )}

          {/* Primary: One-click OAuth button (only when GitHub OAuth is configured) */}
          {githubOAuthEnabled && (
            <div className="space-y-3">
              <a href="/api/auth/github/start">
                <Button
                  className="w-full gap-2 font-bold"
                  size="lg"
                  data-testid="button-connect-github"
                >
                  <GithubIcon className="w-5 h-5" />
                  {status?.connected
                    ? "Re-connect with GitHub"
                    : "Connect with GitHub"}
                </Button>
              </a>
              <p className="text-xs text-center text-muted-foreground">
                You&apos;ll be redirected to GitHub to authorize RepoTrust.
                Requires the <span className="font-mono">repo</span> scope for
                private repository access.
              </p>
            </div>
          )}

          {/* Divider (when both OAuth and PAT are enabled) */}
          {githubOAuthEnabled && patEnabled && (
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border/50" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-card px-2 text-muted-foreground">
                  or use a personal access token
                </span>
              </div>
            </div>
          )}

          {/* Personal Access Token form (collapsible when OAuth is enabled, expanded by default when OAuth is disabled) */}
          {patEnabled && (
            <div>
              {githubOAuthEnabled ? (
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors mb-3"
                  onClick={() => setShowManualPat((v) => !v)}
                  data-testid="button-toggle-pat"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Manual token (for CI / fine-grained PATs)
                  {showManualPat ? (
                    <ChevronUp className="w-3.5 h-3.5 ml-1" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 ml-1" />
                  )}
                </button>
              ) : (
                <p className="text-xs text-muted-foreground mb-3 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Paste a GitHub Personal Access Token below, or configure{" "}
                    <span className="font-mono">GITHUB_TOKEN</span> in your
                    server environment.
                  </span>
                </p>
              )}

              {(showManualPat || !githubOAuthEnabled) && (
                <form onSubmit={handleSave} className="space-y-3">
                  <label
                    htmlFor="gh-token"
                    className="block text-xs uppercase tracking-wider font-bold text-muted-foreground"
                  >
                    {status?.connected ? "Replace token" : "Paste a new token"}
                  </label>
                  <Input
                    id="gh-token"
                    type="password"
                    placeholder="ghp_… or github_pat_…"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    autoComplete="off"
                    className="font-mono"
                    data-testid="input-github-token"
                  />
                  <div className="flex items-center justify-between gap-4">
                    <a
                      href="https://github.com/settings/tokens/new?scopes=repo&description=RepoTrust"
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-primary hover:underline inline-flex items-center gap-1"
                    >
                      Create a token with{" "}
                      <span className="font-mono">repo</span> scope
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <Button
                      type="submit"
                      disabled={!token.trim() || setMutation.isPending}
                      data-testid="button-save-token"
                    >
                      {setMutation.isPending ? "Verifying…" : "Save token"}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </Card>
      </div>
    </Layout>
  );
}
