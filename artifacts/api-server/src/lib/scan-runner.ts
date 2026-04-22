import { db, scansTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";
import { performScan, parseRepoUrl } from "./scanner";
import { computeScore } from "./scoring";
import { releaseScanSlot } from "./scan-concurrency";

export async function runScanJob(scanId: string, repoUrl: string) {
  const update = async (patch: Record<string, unknown>) => {
    try {
      await db.update(scansTable).set(patch).where(eq(scansTable.id, scanId));
    } catch (err) {
      logger.error({ err, scanId }, "failed to persist scan update");
    }
  };

  try {
    const coords = parseRepoUrl(repoUrl);
    if (!coords) {
      await update({
        status: "failed",
        progress: 0,
        currentStage: null,
        errorMessage: "Could not parse repository URL.",
        completedAt: new Date(),
      });
      return;
    }

    await update({
      status: "running",
      progress: 5,
      currentStage: "Initializing scan",
    });

    const reporter = async (stage: string, progress: number) => {
      await update({ currentStage: stage, progress });
    };

    const artifacts = await performScan(coords, reporter);
    const result = computeScore(artifacts.signals);

    await update({
      status: "complete",
      progress: 100,
      currentStage: null,
      score: result.score,
      riskLevel: result.riskLevel,
      signals: artifacts.signals,
      factors: result.factors,
      summary: result.summary,
      rawResults: artifacts.raw,
      repoFullName: artifacts.meta?.fullName ?? `${coords.owner}/${coords.repo}`,
      completedAt: new Date(),
    });
  } catch (err) {
    logger.error({ err, scanId }, "scan job failed");
    await update({
      status: "failed",
      progress: 0,
      currentStage: null,
      errorMessage:
        err instanceof Error ? err.message : "Unknown scan failure.",
      completedAt: new Date(),
    });
  } finally {
    releaseScanSlot();
  }
}
