"use client";

import Link from "next/link";
import { CLIP_QUALITIES, clipQualityInfo, type ClipQuality } from "@/lib/clip-quality";
import { bulkClipCreditEstimate, planBulkRun } from "@/lib/bulk-plan";

export interface BulkPreviewTarget {
  sceneNumber: number;
  title: string;
  /** An existing frame or clip will be replaced by this run. */
  replacing: boolean;
}

export interface BulkPreviewSkipped {
  sceneNumber: number;
  title: string;
  reason: string;
}

/**
 * Plan limit preview shown before a Generate all run starts.
 * It lists what the run will make, what it will skip, and how much of the
 * monthly plan allowance is left, so the user sees the cost before starting.
 */
export default function BulkGeneratePreview({
  kind,
  planName,
  totalScenes,
  targets,
  skipped,
  remaining,
  limit,
  clipDurationsSec = [],
  quality,
  onQualityChange,
  busy,
  onStart,
  onCancel,
}: {
  kind: "frames" | "clips";
  planName: string;
  totalScenes: number;
  targets: BulkPreviewTarget[];
  skipped: BulkPreviewSkipped[];
  /** Monthly uses left, or null when plan usage is not loaded. */
  remaining: number | null;
  limit: number | null;
  /** Clip lengths in scene order, used for the VideoGen credit estimate. */
  clipDurationsSec?: number[];
  quality: ClipQuality;
  onQualityChange: (quality: ClipQuality) => void;
  busy: boolean;
  /** Starts the run with the number of items the plan allows now. */
  onStart: (count: number) => void;
  onCancel: () => void;
}) {
  const isFrames = kind === "frames";
  const noun = isFrames ? "key frame" : "video clip";
  const nouns = `${noun}s`;
  const existingCount = targets.filter((target) => target.replacing).length;
  const summary = planBulkRun({ planned: targets.length, existing: existingCount, remaining });
  const qualityInfo = clipQualityInfo(quality);
  const plannedCredits = isFrames ? 0 : bulkClipCreditEstimate(clipDurationsSec.slice(0, targets.length), quality);
  const runCredits = isFrames
    ? 0
    : bulkClipCreditEstimate(clipDurationsSec.slice(0, summary.willGenerate), quality);
  const planLabel = planName || "current";
  const remainingCount = remaining ?? 0;
  const limitCount = limit ?? 0;

  return (
    <section
      role="region"
      aria-label={`Generate all ${nouns} preview`}
      className="mb-4 rounded-lg border border-accent/40 bg-accent/5 p-4 text-xs text-slate-300"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">
            {isFrames ? "🖼 Generate all key frames" : "🎬 Generate all video clips"}
          </h3>
          <p className="mt-1 leading-relaxed text-slate-400">
            {isFrames
              ? `This run will make key frames for ${summary.planned} of ${totalScenes} scenes with an image prompt.`
              : `This run will make AI video clips for ${summary.planned} of ${totalScenes} scenes that have a video prompt and a key frame.`}
          </p>
        </div>
        <button type="button" onClick={onCancel} className="btn btn-ghost btn-sm" aria-label="Close preview">
          ✕
        </button>
      </div>

      {!isFrames && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="bulk-clip-quality" className="text-slate-400">
            Clip quality
          </label>
          <select
            id="bulk-clip-quality"
            className="input w-auto px-2 py-1 text-[11px]"
            value={quality}
            onChange={(e) => onQualityChange(e.target.value as ClipQuality)}
            disabled={busy}
            title={qualityInfo.blurb}
          >
            {CLIP_QUALITIES.map((tier) => (
              <option key={tier.value} value={tier.value}>
                {tier.label} — {tier.creditsPerSecond} cr/s
              </option>
            ))}
          </select>
          <span className="text-slate-500">{qualityInfo.blurb}</span>
        </div>
      )}

      {summary.existing > 0 && (
        <p className="mt-2 text-slate-400">
          {summary.existing} existing {summary.existing === 1 ? noun : nouns} will be replaced.
        </p>
      )}

      {skipped.length > 0 && (
        <div className="mt-2">
          <p className="text-slate-400">
            {skipped.length} {skipped.length === 1 ? "scene is" : "scenes are"} skipped:
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-500">
            {skipped.map((item) => (
              <li key={item.sceneNumber}>
                Scene {item.sceneNumber}
                {item.title ? ` “${item.title}”` : ""}: {item.reason}.
              </li>
            ))}
          </ul>
        </div>
      )}

      {!isFrames && summary.planned > 0 && (
        <p className="mt-3 leading-relaxed text-slate-300">
          Estimated VideoGen cost:{" "}
          <strong className="text-white">
            {runCredits} {runCredits === 1 ? "credit" : "credits"}
          </strong>{" "}
          for {summary.willGenerate} {summary.willGenerate === 1 ? "clip" : "clips"} at {qualityInfo.label} quality.
          {summary.overLimit > 0 && (
            <> The full run of {summary.planned} clips at this quality is {plannedCredits} credits.</>
          )}
        </p>
      )}

      <div className="mt-3 rounded-md border border-line bg-black/20 px-3 py-2 leading-relaxed">
        {remaining === null || limit === null ? (
          <p className="text-slate-300">
            Plan usage is not loaded yet. Your monthly limit still applies when the run starts.
          </p>
        ) : remainingCount <= 0 ? (
          <p className="text-amber-300">
            You have 0 of {limitCount} {nouns} left this month on the {planLabel} plan.
          </p>
        ) : (
          <>
            <p>
              You have <strong className="text-white">{remainingCount} of {limitCount}</strong> {nouns} left this month
              on the {planLabel} plan. This run needs {summary.planned}.
            </p>
            {summary.overLimit > 0 ? (
              <p className="mt-1 text-amber-300">
                Your plan covers {summary.willGenerate} {summary.willGenerate === 1 ? noun : nouns}. The run will make
                that many now; {summary.overLimit} more {summary.overLimit === 1 ? "needs" : "need"} an upgrade.
              </p>
            ) : (
              <p className="mt-1 text-emerald-300">All {summary.planned} fit in your plan this month.</p>
            )}
          </>
        )}
        {remaining !== null && summary.overLimit > 0 && (
          <p className="mt-1">
            <Link href="/account" className="font-semibold text-accent underline hover:text-white">
              Upgrade in Account
            </Link>{" "}
            to make the rest.
          </p>
        )}
        <p className="mt-1 text-slate-500">Each {noun} uses 1 from your monthly plan.</p>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn btn-ghost btn-sm">
          Cancel
        </button>
        {summary.canStart && (
          <button
            type="button"
            onClick={() => onStart(summary.willGenerate)}
            disabled={busy}
            className="btn btn-primary btn-sm"
          >
            Generate {summary.willGenerate} {summary.willGenerate === 1 ? noun : nouns}
          </button>
        )}
        {summary.planned === 0 && <span className="text-slate-400">Nothing to generate yet.</span>}
      </div>
    </section>
  );
}
