"use client";

import { useState } from "react";
import type { SceneFrame } from "@/lib/types";
import type { UsageCount } from "@/lib/usage-client";
import UsageHint from "@/components/UsageHint";
import { usageLeftSuffix } from "@/lib/plans";

/**
 * The storyboard key frame area for one scene: the saved image (or a clear
 * placeholder when there is none or the stored image cannot load) and the
 * generate / regenerate button.
 */
export default function SceneFramePreview({
  frame,
  sceneNumber,
  sceneTitle,
  aspectRatio,
  promptPresent,
  framesLoaded,
  framesFailed,
  configured,
  stockConfigured,
  generating,
  busy,
  promptChanged,
  usage,
  onGenerate,
  onGenerateStock,
}: {
  frame: SceneFrame | undefined;
  sceneNumber: number;
  sceneTitle: string;
  aspectRatio: string;
  promptPresent: boolean;
  framesLoaded: boolean;
  framesFailed: boolean;
  configured: boolean;
  stockConfigured: boolean;
  generating: boolean;
  busy: boolean;
  promptChanged: boolean;
  usage?: UsageCount | null;
  onGenerate: () => void;
  onGenerateStock: () => void;
}) {
  // Remember which image URL failed, so a newly generated frame tries to load again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const broken = frame !== undefined && failedUrl === frame.url;
  const left = usageLeftSuffix(usage);

  const boxClass =
    aspectRatio === "9:16"
      ? "aspect-[9/16] w-24 sm:w-28"
      : aspectRatio === "1:1"
        ? "aspect-square w-36 sm:w-40"
        : "aspect-video w-full max-w-xs sm:w-52";

  const placeholder = broken
    ? "Frame image missing"
    : generating
      ? "Generating frame…"
      : framesFailed
        ? "Frames unavailable"
        : !framesLoaded
          ? "Loading frame…"
          : "No frame yet";

  const buttonTitle = !promptPresent
    ? "Write an image prompt for this scene first"
    : !configured
      ? "Frame generation is not set up yet"
      : frame
        ? "Make a new key frame from the current image prompt"
        : "Make one key frame from this scene's image prompt";

  return (
    <div className="flex w-full flex-col gap-1.5 sm:w-auto sm:items-end">
      {frame && !broken ? (
        <a
          href={frame.url}
          target="_blank"
          rel="noreferrer"
          className={`block overflow-hidden rounded-lg border border-line bg-black/40 ${boxClass}`}
          title="Open the full key frame in a new tab"
        >
          <img
            src={frame.url}
            alt={`Key frame for scene ${sceneNumber}: ${sceneTitle || "Untitled scene"}`}
            className="h-full w-full object-cover"
            onError={() => setFailedUrl(frame.url)}
          />
        </a>
      ) : (
        <div
          className={`flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-black/30 p-2 text-center text-[11px] ${
            broken ? "border-amber-500/40 text-amber-200/90" : "border-line text-slate-500"
          } ${boxClass}`}
        >
          <span aria-hidden="true" className="text-base">
            {broken ? "⚠️" : "🖼️"}
          </span>
          <span>{placeholder}</span>
        </div>
      )}
      <div className="flex w-full flex-wrap gap-1.5 sm:w-auto sm:justify-end">
        <button
          type="button"
          onClick={onGenerate}
          disabled={busy || !promptPresent || !configured}
          className="btn btn-ghost btn-sm flex-1 whitespace-nowrap sm:flex-none"
          title={buttonTitle}
        >
          {generating ? "Generating frame…" : `${frame ? "↻ Regenerate frame" : "＋ Generate frame"}${left}`}
        </button>
        <button
          type="button"
          onClick={onGenerateStock}
          disabled={busy || !promptPresent || !stockConfigured}
          className="btn btn-ghost btn-sm flex-1 whitespace-nowrap sm:flex-none"
          title={
            !promptPresent
              ? "Write an image prompt for this scene first"
              : !stockConfigured
                ? "Stock photos are not set up yet"
                : "Find a Pexels stock photo from this scene's image prompt"
          }
        >
          {generating ? "Working…" : `📷 Stock photo${left}`}
        </button>
      </div>
      <UsageHint label="key frames" usage={usage} className="sm:justify-end sm:text-right" />
      {frame && !broken && (
        <a
          href={`${frame.url}?download=1`}
          className="text-[11px] text-slate-400 underline hover:text-white sm:text-right"
          title="Download this key frame image"
        >
          ⬇ Save image
        </a>
      )}
      {frame?.credit && (
        <p className="text-[10px] leading-snug text-slate-500 sm:max-w-52 sm:text-right">{frame.credit}</p>
      )}
      {frame && broken && (
        <p className="text-[11px] leading-snug text-amber-300/90 sm:max-w-52 sm:text-right">
          The stored frame image could not be loaded. Regenerate the frame to make a new one.
        </p>
      )}
      {frame && !broken && promptChanged && (
        <p className="text-[11px] leading-snug text-amber-300/90 sm:max-w-52 sm:text-right">
          The image prompt changed since this frame was made. Regenerate the frame to match.
        </p>
      )}
    </div>
  );
}
