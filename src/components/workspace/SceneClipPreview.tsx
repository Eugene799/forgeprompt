"use client";

import { useState } from "react";
import type { SceneClip } from "@/lib/types";
import type { UsageCount } from "@/lib/usage-client";
import { usageLeftSuffix } from "@/lib/plans";
import {
  CLIP_QUALITIES,
  DEFAULT_CLIP_QUALITY,
  clipCreditEstimate,
  clipQualityInfo,
  type ClipQuality,
} from "@/lib/clip-quality";
import UsageHint from "@/components/UsageHint";

/**
 * The storyboard video clip area for one scene: the saved clip video (or a
 * clear placeholder when there is none or the stored video cannot load) and the
 * generate / regenerate button. A clip starts from the scene's key frame and
 * uses the scene's video prompt with continuity locks.
 */
export default function SceneClipPreview({
  clip,
  sceneNumber,
  sceneTitle,
  aspectRatio,
  durationSec,
  hasFrame,
  promptPresent,
  clipsLoaded,
  clipsFailed,
  configured,
  stockConfigured,
  generating,
  busy,
  continuityLocked,
  frameChanged,
  promptChanged,
  usage,
  onGenerate,
  onGenerateStock,
}: {
  clip: SceneClip | undefined;
  sceneNumber: number;
  sceneTitle: string;
  aspectRatio: string;
  durationSec: number;
  hasFrame: boolean;
  promptPresent: boolean;
  clipsLoaded: boolean;
  clipsFailed: boolean;
  configured: boolean;
  stockConfigured: boolean;
  generating: boolean;
  busy: boolean;
  continuityLocked: boolean;
  frameChanged: boolean;
  promptChanged: boolean;
  usage?: UsageCount | null;
  onGenerate: (quality: ClipQuality) => void;
  onGenerateStock: () => void;
}) {
  // Remember which video URL failed, so a newly generated clip tries to load again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [quality, setQuality] = useState<ClipQuality>(DEFAULT_CLIP_QUALITY);
  const qualityInfo = clipQualityInfo(quality);
  const creditEstimate = clipCreditEstimate(quality, durationSec);
  const broken = clip !== undefined && failedUrl === clip.url;
  const left = usageLeftSuffix(usage);
  // A clip with no key frame came from Pexels stock video, not image-to-video.
  const isStock = Boolean(clip && !clip.frameId);

  const boxClass =
    aspectRatio === "9:16"
      ? "aspect-[9/16] w-24 sm:w-28"
      : aspectRatio === "1:1"
        ? "aspect-square w-36 sm:w-40"
        : "aspect-video w-full max-w-xs sm:w-52";

  const placeholder = broken
    ? "Clip video missing"
    : generating
      ? "Generating clip…"
      : clipsFailed
        ? "Clips unavailable"
        : !clipsLoaded
          ? "Loading clip…"
          : !promptPresent
            ? "No video prompt"
            : !hasFrame && !stockConfigured
              ? "Generate a key frame first"
              : "No clip yet";

  const buttonTitle = !promptPresent
    ? "Write a video prompt for this scene first"
    : !configured
      ? "Video clip generation is not set up yet"
      : !hasFrame
        ? "Generate a key frame for this scene first"
        : clip
          ? "Make a new clip from the current key frame and video prompt"
          : `Make one ${durationSec}-second clip from this scene's key frame`;

  return (
    <div className="flex w-full flex-col gap-1.5 sm:w-auto sm:items-end">
      {clip && !broken ? (
        <div
          className={`overflow-hidden rounded-lg border border-line bg-black/40 ${boxClass}`}
          title={`${clip.durationSec}s clip · ${clip.resolution} · ${clip.model}${clip.credit ? ` · ${clip.credit}` : ""}`}
        >
          <video
            src={clip.url}
            controls
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
            aria-label={`Video clip for scene ${sceneNumber}: ${sceneTitle || "Untitled scene"}`}
            onError={() => setFailedUrl(clip.url)}
          />
        </div>
      ) : (
        <div
          className={`flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-black/30 p-2 text-center text-[11px] ${
            broken ? "border-amber-500/40 text-amber-200/90" : "border-line text-slate-500"
          } ${boxClass}`}
        >
          <span aria-hidden="true" className="text-base">
            {broken ? "⚠️" : generating ? "🎬" : "🎥"}
          </span>
          <span>{placeholder}</span>
        </div>
      )}
      {clip && !broken && (
        <p className="text-[11px] font-medium text-slate-300 sm:text-right">
          <span className="font-mono text-accent">{clip.resolution}</span> · {clip.durationSec}s · {clip.model}
        </p>
      )}
      <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-slate-400 sm:w-auto sm:justify-end">
        <label htmlFor={`clip-quality-${sceneNumber}`} className="text-slate-500">
          Quality
        </label>
        <select
          id={`clip-quality-${sceneNumber}`}
          className="input w-auto px-2 py-1 text-[11px]"
          value={quality}
          onChange={(e) => setQuality(e.target.value as ClipQuality)}
          disabled={busy || generating || !configured}
          title={qualityInfo.blurb}
        >
          {CLIP_QUALITIES.map((tier) => (
            <option key={tier.value} value={tier.value}>
              {tier.label} — {tier.creditsPerSecond} cr/s
            </option>
          ))}
        </select>
      </div>
      <p
        className="text-[11px] leading-snug text-slate-500 sm:text-right"
        title={`VideoGen rate: ${qualityInfo.creditsPerSecond} credits per second at ${qualityInfo.label} quality`}
      >
        Est. {creditEstimate} VideoGen credits for {durationSec}s · uses 1 video clip
      </p>
      <div className="flex w-full flex-wrap gap-1.5 sm:w-auto sm:justify-end">
        <button
          type="button"
          onClick={() => onGenerate(quality)}
          disabled={busy || !promptPresent || !hasFrame || !configured}
          className="btn btn-ghost btn-sm flex-1 whitespace-nowrap sm:flex-none"
          title={buttonTitle}
        >
          {generating ? "Generating clip…" : `${clip ? "↻ Regenerate clip" : `＋ Generate ${durationSec}s clip`}${left}`}
        </button>
        <button
          type="button"
          onClick={onGenerateStock}
          disabled={busy || !promptPresent || !stockConfigured}
          className="btn btn-ghost btn-sm flex-1 whitespace-nowrap sm:flex-none"
          title={
            !promptPresent
              ? "Write a video prompt for this scene first"
              : !stockConfigured
                ? "Stock videos are not set up yet"
                : "Find a Pexels stock video from this scene's video prompt (no continuity lock)"
          }
        >
          {generating ? "Working…" : `🎞 Stock video${left}`}
        </button>
      </div>
      <UsageHint label="video clips" usage={usage} className="sm:justify-end sm:text-right" />
      {clip && !broken && (
        <a
          href={`${clip.url}?download=1`}
          className="text-[11px] text-slate-400 underline hover:text-white sm:text-right"
          title="Download this clip video"
        >
          ⬇ Save clip
        </a>
      )}
      {clip?.credit && (
        <p className="text-[10px] leading-snug text-slate-500 sm:max-w-52 sm:text-right">{clip.credit}</p>
      )}
      {clip && broken && (
        <p className="text-[11px] leading-snug text-amber-300/90 sm:max-w-52 sm:text-right">
          The stored clip video could not be loaded. Regenerate the clip to make a new one.
        </p>
      )}
      {clip && !broken && !isStock && frameChanged && (
        <p className="text-[11px] leading-snug text-amber-300/90 sm:max-w-52 sm:text-right">
          The key frame changed since this clip was made. Generate a new clip to match.
        </p>
      )}
      {clip && !broken && !isStock && !frameChanged && promptChanged && (
        <p className="text-[11px] leading-snug text-amber-300/90 sm:max-w-52 sm:text-right">
          The video prompt changed since this clip was made. Generate a new clip to match.
        </p>
      )}
      {clip && !broken && isStock && (
        <p className="text-[10px] leading-snug text-slate-500 sm:max-w-52 sm:text-right">
          Stock video clip from Pexels. It does not use the continuity lock.
        </p>
      )}
      {continuityLocked && !isStock && (
        <p className="text-[10px] leading-snug text-slate-500 sm:max-w-52 sm:text-right">
          🔒 Continuity lock included in the clip prompt.
        </p>
      )}
    </div>
  );
}
