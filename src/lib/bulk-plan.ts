import type { Blueprint } from "./types.ts";
import { clipCreditEstimate, type ClipQuality } from "./clip-quality.ts";

/** Plan math for a Generate all run, shared by the preview and its tests. */

/** One scene that failed during a Generate all run. */
export interface BulkFailure {
  sceneId: string;
  /** Scene number when the failure was recorded, or 0 when the scene is gone. */
  sceneNumber: number;
  title: string;
  error: string;
}

/** Outcome of a Generate all run. The failure banner uses it to retry only the items that failed. */
export interface BulkResult {
  /** Items the run was asked to make. */
  planned: number;
  /** Items saved by this run. */
  made: number;
  failed: BulkFailure[];
  /** True when Stop ended the run before every item was attempted. */
  stopped: boolean;
  /** True for a run that retried earlier failed items. */
  retry: boolean;
}

export interface BulkPlanSummary {
  /** Items the run wants to make. */
  planned: number;
  /** Items that already exist and will be replaced. */
  existing: number;
  /** Items the plan allows the run to make now. */
  willGenerate: number;
  /** Items left for after the monthly limit is raised or the plan changes. */
  overLimit: number;
  /** True when the remaining usage was loaded and checked. */
  planKnown: boolean;
  /** True when the run can make at least one item. */
  canStart: boolean;
}

export function planBulkRun({
  planned,
  existing,
  remaining,
}: {
  planned: number;
  existing: number;
  /** Monthly uses left, or null when usage is not loaded. */
  remaining: number | null;
}): BulkPlanSummary {
  const safePlanned = Math.max(0, Math.floor(Number.isFinite(planned) ? planned : 0));
  const safeExisting = Math.min(
    safePlanned,
    Math.max(0, Math.floor(Number.isFinite(existing) ? existing : 0)),
  );
  const planKnown = remaining !== null && Number.isFinite(remaining);
  const safeRemaining = planKnown ? Math.max(0, Math.floor(remaining)) : 0;
  const willGenerate = planKnown ? Math.min(safePlanned, safeRemaining) : safePlanned;
  return {
    planned: safePlanned,
    existing: safeExisting,
    willGenerate,
    overLimit: safePlanned - willGenerate,
    planKnown,
    canStart: safePlanned > 0 && willGenerate > 0,
  };
}

/**One failed scene in a Generate all run, with its scene number and title from the blueprint. */
export function bulkFailureFor(
  scenes: Blueprint["scenes"] | null | undefined,
  sceneId: string,
  error: string,
): { sceneId: string; sceneNumber: number; title: string; error: string } {
  const index = scenes ? scenes.findIndex((scene) => scene.id === sceneId) : -1;
  return {
    sceneId,
    sceneNumber: index >= 0 ? index + 1 : 0,
    title: index >= 0 ? (scenes?.[index].title ?? "") : "",
    error,
  };
}

/**
 * Summary sentence for a Generate all run that has failed items.
 * It says how many items were saved, how many failed, and whether Stop ended the run early.
 */
export function summarizeBulkFailureRun(input: {
  kind: "frames" | "clips";
  planned: number;
  made: number;
  failed: number;
  stopped: boolean;
  retry: boolean;
}): string {
  const noun = input.kind === "frames" ? "key frame" : "video clip";
  const safePlanned = Math.max(0, Math.floor(Number.isFinite(input.planned) ? input.planned : 0));
  const safeMade = Math.min(safePlanned, Math.max(0, Math.floor(Number.isFinite(input.made) ? input.made : 0)));
  const safeFailed = Math.max(0, Math.floor(Number.isFinite(input.failed) ? input.failed : 0));
  const label = `${input.retry ? "retried " : ""}${safePlanned === 1 ? noun : `${noun}s`}`;
  if (input.stopped) {
    const attempted = Math.min(safePlanned, safeMade + safeFailed);
    return `Stopped after ${attempted} of ${safePlanned} ${label}. ${safeMade} ${safeMade === 1 ? "was" : "were"} saved and ${safeFailed} failed.`;
  }
  return `${safeMade} of ${safePlanned} ${label} ${safeMade === 1 || safePlanned === 1 ? "was" : "were"} saved. ${safeFailed} failed.`;
}

/** Total estimated VideoGen credits for clips of the given durations and quality. */
export function bulkClipCreditEstimate(durationsSec: number[], quality: ClipQuality): number {
  return durationsSec.reduce((sum, duration) => sum + clipCreditEstimate(quality, duration), 0);
}
