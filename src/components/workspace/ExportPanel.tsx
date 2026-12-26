"use client";

import { useMemo, useState } from "react";
import CopyButton from "@/components/CopyButton";
import { buildExportPackZip, buildJson, buildMarkdown } from "@/lib/export";
import { formatDuration } from "@/lib/format";
import { downloadFile, loadSavedMedia, projectSlug } from "./media-download";
import type { ExportPanelProps } from "./types";

export default function ExportPanel({ project, frames, clips }: ExportPanelProps) {
  const bp = project.blueprint;
  const markdown = useMemo(() => buildMarkdown(project), [project]);
  const json = useMemo(() => buildJson(project), [project]);
  const [packBusy, setPackBusy] = useState(false);
  const [packNote, setPackNote] = useState("");
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  const total = bp.scenes.reduce((a, s) => a + s.durationSec, 0);
  const base = projectSlug(project.title || bp.title);
  const narratedScenes = bp.scenes.filter((s) => s.narration.trim()).length;
  const captionFiles = narratedScenes > 0 ? narratedScenes + 1 : 0;
  const sceneIds = new Set(bp.scenes.map((s) => s.id));
  const frameCount = (frames ?? []).filter((frame) => sceneIds.has(frame.sceneId)).length;
  const clipCount = (clips ?? []).filter((clip) => sceneIds.has(clip.sceneId)).length;
  const packFileCount = bp.scenes.length + frameCount + clipCount + 1 + captionFiles;

  const imagePromptsText = bp.scenes
    .map((s, i) => `SCENE ${String(i + 1).padStart(2, "0")} — ${s.title}\n${s.imagePrompt}`)
    .join("\n\n");
  const videoPromptsText = bp.scenes
    .map((s, i) => `SCENE ${String(i + 1).padStart(2, "0")} — ${s.title}\n${s.videoPrompt}`)
    .join("\n\n");

  async function downloadPack() {
    if (!bp || packBusy) return;
    setPackBusy(true);
    setPackNote("");
    try {
      const { media, missing } = await loadSavedMedia(bp.scenes, frames, clips);
      downloadFile(`${base}-production-pack.zip`, buildExportPackZip(project, media), "application/zip");
      if (missing > 0) {
        setPackNote(
          `${missing} saved ${missing === 1 ? "file" : "files"} could not be loaded and ${
            missing === 1 ? "was" : "were"
          } left out of the pack.`,
        );
      }
    } catch {
      setPackNote("Could not build the production pack. Please try again.");
    } finally {
      setPackBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Export production package</h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          One package with the concept, characters, full screenplay, storyboard, and narration timeline. The production
          pack (.zip) adds one numbered prompt file per scene, a CSV shot list, subtitle caption files (.srt) built
          from the narration and scene timing, and each saved key frame (frames/) and video clip (clips/). Scenes with
          no frame or clip yet are left out of the media folders.
        </p>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <button type="button" onClick={() => void downloadPack()} disabled={packBusy} className="btn btn-primary">
            {packBusy ? "Packing saved media…" : "⬇ Download production pack (.zip)"}
          </button>
          <button
            type="button"
            onClick={() => downloadFile(`${base}-production.md`, markdown, "text/markdown;charset=utf-8")}
            className="btn btn-ghost"
          >
            ⬇ Download Markdown (.md)
          </button>
          <button
            type="button"
            onClick={() => downloadFile(`${base}-production.json`, json, "application/json;charset=utf-8")}
            className="btn btn-ghost"
          >
            ⬇ Download JSON
          </button>
          <CopyButton text={markdown} label="Copy full package" className="btn btn-ghost" />
        </div>
        {packNote && (
          <p role="status" className="mt-3 text-xs leading-relaxed text-amber-300">
            {packNote}
          </p>
        )}
        <div className="mt-4 grid gap-2 text-xs text-slate-400 sm:grid-cols-3">
          <span>
            ✓ {bp.scenes.length} scenes · {formatDuration(total)}
          </span>
          <span>✓ {bp.scenes.length} image prompts</span>
          <span>✓ {bp.scenes.length} video prompts</span>
          <span>✓ {bp.characters.length} characters</span>
          <span>✓ {bp.scenes.length} narration lines</span>
          <span>✓ Narration timeline table</span>
          <span>✓ ZIP pack with {packFileCount} files</span>
          <span>✓ CSV shot list (shot-list.csv)</span>
          {captionFiles > 0 ? (
            <span>
              ✓ {captionFiles} caption {captionFiles === 1 ? "file" : "files"} (.srt)
            </span>
          ) : (
            <span>○ No captions yet — add narration to get .srt files</span>
          )}
          {frames === null ? (
            <span>○ Key frames not loaded yet</span>
          ) : frameCount > 0 ? (
            <span>
              ✓ {frameCount} key {frameCount === 1 ? "frame" : "frames"} (frames/)
            </span>
          ) : (
            <span>○ No key frames yet — add them in Storyboard Studio</span>
          )}
          {clips === null ? (
            <span>○ Video clips not loaded yet</span>
          ) : clipCount > 0 ? (
            <span>
              ✓ {clipCount} video {clipCount === 1 ? "clip" : "clips"} (clips/)
            </span>
          ) : (
            <span>○ No video clips yet — add them in Storyboard Studio</span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2.5">
        <CopyButton text={imagePromptsText} label="Copy all image prompts" className="btn btn-ghost btn-sm" />
        <CopyButton text={videoPromptsText} label="Copy all video prompts" className="btn btn-ghost btn-sm" />
      </div>

      <div>
        <div className="label">Markdown preview</div>
        <pre className="max-h-[520px] overflow-auto rounded-xl border border-line bg-black/50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-300">
          {markdown}
        </pre>
      </div>
    </div>
  );
}
