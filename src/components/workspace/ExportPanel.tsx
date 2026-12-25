"use client";

import { useMemo } from "react";
import CopyButton from "@/components/CopyButton";
import { buildExportPackZip, buildJson, buildMarkdown } from "@/lib/export";
import { formatDuration } from "@/lib/format";
import type { PanelProps } from "./types";

function download(filename: string, content: string | Uint8Array<ArrayBuffer>, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function slug(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "promptforge-project"
  );
}

export default function ExportPanel({ project }: PanelProps) {
  const bp = project.blueprint;
  const markdown = useMemo(() => buildMarkdown(project), [project]);
  const json = useMemo(() => buildJson(project), [project]);
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  const total = bp.scenes.reduce((a, s) => a + s.durationSec, 0);
  const base = slug(project.title || bp.title);
  const narratedScenes = bp.scenes.filter((s) => s.narration.trim()).length;
  const captionFiles = narratedScenes > 0 ? narratedScenes + 1 : 0;
  const packFileCount = bp.scenes.length + 1 + captionFiles;

  const imagePromptsText = bp.scenes
    .map((s, i) => `SCENE ${String(i + 1).padStart(2, "0")} — ${s.title}\n${s.imagePrompt}`)
    .join("\n\n");
  const videoPromptsText = bp.scenes
    .map((s, i) => `SCENE ${String(i + 1).padStart(2, "0")} — ${s.title}\n${s.videoPrompt}`)
    .join("\n\n");

  function downloadPack() {
    download(`${base}-production-pack.zip`, buildExportPackZip(project), "application/zip");
  }

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Export production package</h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          One package with the concept, characters, full screenplay, storyboard, and narration timeline. The production
          pack (.zip) adds one numbered prompt file per scene, a CSV shot list, and subtitle caption files (.srt) built
          from the narration and scene timing.
        </p>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <button type="button" onClick={downloadPack} className="btn btn-primary">
            ⬇ Download production pack (.zip)
          </button>
          <button
            type="button"
            onClick={() => download(`${base}-production.md`, markdown, "text/markdown;charset=utf-8")}
            className="btn btn-ghost"
          >
            ⬇ Download Markdown (.md)
          </button>
          <button
            type="button"
            onClick={() => download(`${base}-production.json`, json, "application/json;charset=utf-8")}
            className="btn btn-ghost"
          >
            ⬇ Download JSON
          </button>
          <CopyButton text={markdown} label="Copy full package" className="btn btn-ghost" />
        </div>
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
