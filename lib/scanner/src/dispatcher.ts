import type { RepoMeta } from "./scanner.js";
import type { RepoPolicyDecision } from "./policy.js";

export interface ScanDispatchPayload {
  scanId: string;
  repoUrl: string;
  userId: string | null;
  precomputedMeta?: RepoMeta | null;
  policy?: RepoPolicyDecision;
  headCommitSha?: string | null;
  forceRefresh?: boolean;
}

export interface ScanDispatcher {
  dispatch(payload: ScanDispatchPayload): Promise<void> | void;
}
