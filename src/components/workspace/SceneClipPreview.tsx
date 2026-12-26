"use client";

import { useState } from "react";
import type { SceneClip } from "@/lib/types";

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
  onGenerate: () => void;
  onGenerateStock: () => void;
}) {
  // Remember which video URL failed, so a newly generated clip tries to load again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const broken = clip !== undefined && failedUrl === clip.url;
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
      <div className="flex w-full flex-wrap gap-1.5 sm:w-auto sm:justify-end">
        <button
          type="button"
          onClick={onGenerate}
          disabled={busy || !promptPresent || !hasFrame || !configured}
          className="btn btn-ghost btn-sm flex-1 whitespace-nowrap sm:flex-none"
          title={buttonTitle}
        >
          {generating ? "Generating clip…" : clip ? "↻ Regenerate clip" : `＋ Generate ${durationSec}s clip`}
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
          {generating ? "Working…" : "🎞 Stock video"}
        </button>
      </div>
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
