import { clipCreditEstimate, type ClipQuality } from "./clip-quality.ts";

/** Plan math for a Generate all run, shared by the preview and its tests. */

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

/** Total estimated VideoGen credits for clips of the given durations and quality. */
export function bulkClipCreditEstimate(durationsSec: number[], quality: ClipQuality): number {
  return durationsSec.reduce((sum, duration) => sum + clipCreditEstimate(quality, duration), 0);
}
