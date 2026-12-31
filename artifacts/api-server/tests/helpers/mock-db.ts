import type { ScanRow, UserTokenRow } from "@workspace/db";

export interface MockDbHandlers {
  selectRows?: (table: unknown, state: { where?: unknown; limit?: number }) => Promise<unknown[]> | unknown[];
  insertReturning?: (table: unknown, values: Record<string, unknown>) => Promise<unknown[]> | unknown[];
  updateReturning?: (table: unknown, values: Record<string, unknown>, where: unknown) => Promise<unknown[]> | unknown[];
  onConflictUpdate?: (
    table: unknown,
    values: Record<string, unknown>,
    conflictArg: unknown,
  ) => Promise<void> | void;
  deleteWhere?: (table: unknown, where: unknown) => Promise<void> | void;
  execute?: (query: unknown) => Promise<unknown> | unknown;
}

export function createMockDb(handlers: MockDbHandlers = {}) {
  return {
    async execute(query: unknown) {
      if (handlers.execute) return handlers.execute(query);
      return { rows: [{ "?column?": 1 }] };
    },
    select() {
      let fromTable: unknown;
      let whereClause: unknown;
      let limitVal: number | undefined;
      const chain = {
        from(table: unknown) {
          fromTable = table;
          return chain;
        },
        where(clause: unknown) {
          whereClause = clause;
          return chain;
        },
        orderBy() {
          return chain;
        },
        limit(n: number) {
          limitVal = n;
          return chain;
        },
        then<TResult1 = unknown[], TResult2 = never>(
          onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          const promise = Promise.resolve(
            handlers.selectRows
              ? handlers.selectRows(fromTable, { where: whereClause, limit: limitVal })
              : [],
          );
          return promise.then(onfulfilled, onrejected);
        },
      };
      return chain;
    },
    insert(table: unknown) {
      return {
        values(values: Record<string, unknown>) {
          return {
            async returning() {
              if (handlers.insertReturning) {
                return handlers.insertReturning(table, values);
              }
              return [values];
            },
            async onConflictDoUpdate(conflictArg: unknown) {
              if (handlers.onConflictUpdate) {
                await handlers.onConflictUpdate(table, values, conflictArg);
              }
            },
          };
        },
      };
    },
    update(table: unknown) {
      return {
        set(values: Record<string, unknown>) {
          return {
            where(clause: unknown) {
              const resPromise = Promise.resolve(
                handlers.updateReturning
                  ? handlers.updateReturning(table, values, clause)
                  : [],
              );
              return {
                returning() {
                  return resPromise;
                },
                then<TResult1 = unknown[], TResult2 = never>(
                  onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
                  onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
                ) {
                  return resPromise.then(onfulfilled, onrejected);
                },
              };
            },
          };
        },
      };
    },
    delete(table: unknown) {
      return {
        async where(clause: unknown) {
          if (handlers.deleteWhere) {
            await handlers.deleteWhere(table, clause);
          }
        },
      };
    },
  };
}

export function makeScanRow(overrides: Partial<ScanRow> = {}): ScanRow {
  return {
    id: "scan-123",
    userId: null,
    repoUrl: "https://github.com/octocat/Hello-World",
    repoFullName: "octocat/Hello-World",
    isPrivate: "false",
    status: "pending",
    progress: 0,
    currentStage: "Queued",
    score: null,
    riskLevel: null,
    signals: null,
    factors: [],
    summary: null,
    rawResults: null,
    errorMessage: null,
    headCommitSha: null,
    analysisTier: null,
    cacheHit: "false",
    durationMs: null,
    stageTimings: null,
    workerInstanceId: null,
    heartbeatAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    completedAt: null,
    ...overrides,
  };
}

export function makeUserTokenRow(
  overrides: Partial<UserTokenRow> = {},
): UserTokenRow {
  return {
    userId: "user_1",
    githubToken: "ghp_super_secret_token_123456",
    githubLogin: "octocat",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    ...overrides,
  };
}

export const mockTables = {
  scansTable: {
    id: "scans.id",
    userId: "scans.userId",
    repoUrl: "scans.repoUrl",
    repoFullName: "scans.repoFullName",
    isPrivate: "scans.isPrivate",
    status: "scans.status",
    score: "scans.score",
    riskLevel: "scans.riskLevel",
    headCommitSha: "scans.headCommitSha",
    heartbeatAt: "scans.heartbeatAt",
    createdAt: "scans.createdAt",
    completedAt: "scans.completedAt",
  },
  userTokensTable: {
    userId: "userTokens.userId",
    githubToken: "userTokens.githubToken",
    githubLogin: "userTokens.githubLogin",
    createdAt: "userTokens.createdAt",
    updatedAt: "userTokens.updatedAt",
  },
};

export const mockDbExtraExports = {
  getPoolStats: () => ({ totalCount: 2, idleCount: 1, waitingCount: 0 }),
  closeDb: async () => {},
};
