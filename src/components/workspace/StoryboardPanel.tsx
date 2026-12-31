"use client";

import { useEffect, useState } from "react";
import CopyButton from "@/components/CopyButton";
import { buildImagePrompt, buildVideoPrompt } from "@/lib/prompting";
import { withContinuityImagePrompt, withContinuityVideoPrompt } from "@/lib/continuity";
import { clamp, formatDuration, sceneRange, uid } from "@/lib/format";
import type { DialogueLine, Scene } from "@/lib/types";
import RewriteControl from "./RewriteControl";
import SceneFramePreview from "./SceneFramePreview";
import SceneClipPreview from "./SceneClipPreview";
import BulkGeneratePreview, { type BulkPreviewSkipped, type BulkPreviewTarget } from "./BulkGeneratePreview";
import Link from "next/link";
import UsageHint from "@/components/UsageHint";
import GenerateButton from "@/components/GenerateButton";
import { isUsageLimitError } from "@/lib/plans";
import { clipDurationForScene, clipPromptForScene } from "@/lib/clip-prompt";
import { DEFAULT_CLIP_QUALITY, type ClipQuality } from "@/lib/clip-quality";
import { summarizeBulkFailureRun } from "@/lib/bulk-plan";
import { downloadMediaZip } from "./media-download";
import { isRegenerating, type BulkProgress, type BulkResult, type StoryboardPanelProps } from "./types";

/** Keeps the typed text while editing, and only applies a valid number on blur or Enter. */
function DurationInput({ value, onChange, label }: { value: number; onChange: (seconds: number) => void; label: string }) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  function commit() {
    const n = parseInt(draft, 10);
    if (!Number.isFinite(n) || n < 1) {
      setDraft(String(value));
      return;
    }
    const next = clamp(n, 1, 3600);
    setDraft(String(next));
    if (next !== value) onChange(next);
  }

  return (
    <input
      type="number"
      min={1}
      max={3600}
      className="input w-14 px-1 py-1.5 text-center sm:w-16 sm:px-3"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      aria-label={label}
    />
  );
}

/** Progress bar and Stop control for a Generate all run. */
function BulkProgressBanner({
  progress,
  noun,
  note,
  onStop,
}: {
  progress: BulkProgress;
  noun: string;
  note?: string;
  onStop: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-3 rounded-lg border border-accent/30 bg-accent/10 px-4 py-2.5 text-xs text-slate-200"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {progress.stopping
            ? `Stopping after the current ${noun}…`
            : `Generating ${noun} ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`}
        </span>
        <button
          type="button"
          onClick={onStop}
          disabled={progress.stopping}
          className="btn btn-ghost btn-sm"
          title={`Stop after the ${noun} that is already being made`}
        >
          {progress.stopping ? "Stopping…" : "■ Stop"}
        </button>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded bg-black/30">
        <div
          className="h-full bg-accent transition-all"
          style={{ width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` }}
        />
      </div>
      <p className="mt-1 text-[11px] text-slate-400">
        {progress.done} of {progress.total} {noun}s done.{note ? ` ${note}` : ""}
      </p>
    </div>
  );
}

/** Summary of a Generate all run with failed items, plus a Retry button for only those items. */
function BulkFailureBanner({
  result,
  kind,
  busy,
  onRetry,
  onDismiss,
}: {
  result: BulkResult;
  kind: "frames" | "clips";
  busy: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const noun = kind === "frames" ? "key frame" : "video clip";
  const failedCount = result.failed.length;
  const summary = summarizeBulkFailureRun({
    kind,
    planned: result.planned,
    made: result.made,
    failed: failedCount,
    stopped: result.stopped,
    retry: result.retry,
  });
  return (
    <div
      role="alert"
      className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-100"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="leading-relaxed font-semibold">⚠️ {summary}</span>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          <button type="button" onClick={onRetry} disabled={busy} className="btn btn-primary btn-sm">
            ↻ Retry {failedCount} failed {failedCount === 1 ? noun : `${noun}s`}
          </button>
          <button type="button" onClick={onDismiss} className="btn btn-ghost btn-sm">
            Dismiss
          </button>
        </div>
      </div>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[11px] leading-relaxed text-amber-200/90">
        {result.failed.map((item) => (
          <li key={item.sceneId}>
            Scene {item.sceneNumber || "?"}
            {item.title ? ` “${item.title}”` : ""}: {item.error}
          </li>
        ))}
      </ul>
      {result.failed.some((item) => isUsageLimitError(item.error)) && (
        <p className="mt-2 text-[11px]">
          <Link href="/account" className="font-semibold text-amber-200 underline hover:text-white">
            Upgrade in Account
          </Link>{" "}
          to make the failed items.
        </p>
      )}
    </div>
  );
}

export default function StoryboardPanel({
  project,
  updateBlueprint,
  callGenerate,
  busy,
  frames,
  framesError,
  frameProvider,
  frameProgress,
  frameResult,
  refreshFrames,
  generateFrame,
  generateMissingFrames,
  generateAllFrames,
  retryFailedFrames,
  dismissFrameResult,
  stopFrames,
  clips,
  clipsError,
  clipProvider,
  clipProgress,
  clipResult,
  refreshClips,
  generateClip,
  generateAllClips,
  retryFailedClips,
  dismissClipResult,
  stopClips,
  usage,
}: StoryboardPanelProps) {
  const bp = project.blueprint;
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(bp?.scenes[0] ? [bp.scenes[0].id] : []));
  const [bulkPreview, setBulkPreview] = useState<"frames" | "clips" | null>(null);
  const [bulkClipQuality, setBulkClipQuality] = useState<ClipQuality>(DEFAULT_CLIP_QUALITY);
  const [mediaDownload, setMediaDownload] = useState<"frames" | "clips" | null>(null);
  const [mediaNote, setMediaNote] = useState("");

  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;
  const lockSource = bp;

  const total = bp.scenes.reduce((a, s) => a + s.durationSec, 0);
  let cursor = 0;
  const starts = bp.scenes.map((s) => {
    const start = cursor;
    cursor += s.durationSec;
    return start;
  });

  const sceneFrames = new Map((frames ?? []).map((frame) => [frame.sceneId, frame]));
  const framedCount = bp.scenes.filter((s) => sceneFrames.has(s.id)).length;
  const missingFrames = bp.scenes.filter((s) => !sceneFrames.has(s.id) && s.imagePrompt.trim().length > 0);
  const framesConfigured = frameProvider?.configured !== false;
  const frameBusyScene = busy?.type === "frame" || busy?.type === "bulk-frames" ? busy.sceneId : null;
  const sceneClips = new Map((clips ?? []).map((clip) => [clip.sceneId, clip]));
  const clipCount = bp.scenes.filter((s) => sceneClips.has(s.id)).length;
  const clipsConfigured = clipProvider?.configured !== false;
  const clipBusyScene = busy?.type === "clip" || busy?.type === "bulk-clips" ? busy.sceneId : null;
  const stockProvider = frameProvider?.stock ?? clipProvider?.stock;
  const stockConfigured = stockProvider?.configured === true;

  // Targets and skips for the Generate all previews. The same lists drive the run.
  const frameTargetIds: string[] = [];
  const frameTargets: BulkPreviewTarget[] = [];
  const frameSkipped: BulkPreviewSkipped[] = [];
  const clipTargetIds: string[] = [];
  const clipTargets: BulkPreviewTarget[] = [];
  const clipSkipped: BulkPreviewSkipped[] = [];
  const clipDurationsSec: number[] = [];
  bp.scenes.forEach((s, index) => {
    if (s.imagePrompt.trim()) {
      frameTargetIds.push(s.id);
      frameTargets.push({ sceneNumber: index + 1, title: s.title, replacing: sceneFrames.has(s.id) });
    } else {
      frameSkipped.push({ sceneNumber: index + 1, title: s.title, reason: "no image prompt" });
    }
    const prompt = clipPromptForScene(s, project, bp).trim();
    const hasFrame = sceneFrames.has(s.id);
    if (prompt && hasFrame) {
      clipTargetIds.push(s.id);
      clipDurationsSec.push(clipDurationForScene(s.durationSec));
      clipTargets.push({ sceneNumber: index + 1, title: s.title, replacing: sceneClips.has(s.id) });
    } else {
      clipSkipped.push({
        sceneNumber: index + 1,
        title: s.title,
        reason: prompt ? "needs a key frame first" : "no video prompt",
      });
    }
  });

  function toggle(sceneId: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(sceneId)) next.delete(sceneId);
      else next.add(sceneId);
      return next;
    });
  }

  function patchScene(sceneId: string, patch: Partial<Scene>) {
    updateBlueprint((b) => ({
      ...b,
      scenes: b.scenes.map((s) => (s.id === sceneId ? { ...s, ...patch } : s)),
    }));
  }

  function updateDuration(scene: Scene, durationSec: number) {
    const seconds = clamp(Math.round(durationSec) || 1, 1, 3600);
    const videoDirection = { ...scene.videoDirection, timing: `${seconds} seconds` };
    patchScene(scene.id, {
      durationSec: seconds,
      videoDirection,
      videoPrompt: withContinuityVideoPrompt(buildVideoPrompt(videoDirection, project, 0), scene, project, lockSource),
    });
  }

  function moveScene(from: number, to: number) {
    if (from === to || from < 0 || to < 0) return;
    updateBlueprint((b) => {
      const scenes = [...b.scenes];
      const [moved] = scenes.splice(from, 1);
      scenes.splice(to, 0, moved);
      return { ...b, scenes };
    }, true);
  }

  function addScene() {
    const n = bp!.scenes.length;
    const durationSec = Math.max(3, Math.round(project.durationSec / (n + 1)));
    const cameraMovement = "Slow push-in on a medium shot";
    const videoDirection = {
      subject: "the main character",
      action: "moves through the scene with purpose",
      camera: `${cameraMovement} toward the subject`,
      environment: "Subtle natural motion in the background",
      lighting: `Lighting with a ${project.mood.toLowerCase()} feel`,
      timing: `${durationSec} seconds`,
      transition: "Cut to the next scene",
      sound: "Ambient sound that fits the location",
    };
    const fresh: Scene = {
      id: uid("scn"),
      title: "New Scene",
      description: "Describe what the camera sees in this scene.",
      durationSec,
      dialogue: [],
      narration: "",
      sfx: "",
      music: "",
      cameraMovement,
      imagePrompt: "",
      videoPrompt: "",
      videoDirection,
    };
    fresh.characterIds = [];
    fresh.imagePrompt = withContinuityImagePrompt(buildImagePrompt(fresh, project, n), fresh, project, lockSource);
    fresh.videoPrompt = withContinuityVideoPrompt(buildVideoPrompt(videoDirection, project, n), fresh, project, lockSource);
    updateBlueprint((b) => ({ ...b, scenes: [...b.scenes, fresh] }), true);
    setExpanded((prev) => new Set(prev).add(fresh.id));
  }

  function splitScene(index: number) {
    updateBlueprint((b) => {
      const scenes = [...b.scenes];
      const s = scenes[index];
      const first = Math.max(1, Math.round(s.durationSec / 2));
      const second = Math.max(1, s.durationSec - first);
      const a: Scene = {
        ...s,
        durationSec: first,
        videoDirection: { ...s.videoDirection, timing: `${first} seconds` },
      };
      const bScene: Scene = {
        ...s,
        id: uid("scn"),
        title: `${s.title} (shot 2)`,
        durationSec: second,
        dialogue: [],
        narration: "",
        cameraMovement: "Slow pull-back to reveal the wider world",
        videoDirection: { ...s.videoDirection, camera: "Slow pull-back to reveal the wider world", timing: `${second} seconds` },
      };
      a.imagePrompt = withContinuityImagePrompt(buildImagePrompt(a, project, index), a, project, lockSource);
      a.videoPrompt = withContinuityVideoPrompt(buildVideoPrompt(a.videoDirection, project, index), a, project, lockSource);
      bScene.imagePrompt = withContinuityImagePrompt(buildImagePrompt(bScene, project, index + 1), bScene, project, lockSource);
      bScene.videoPrompt = withContinuityVideoPrompt(buildVideoPrompt(bScene.videoDirection, project, index + 1), bScene, project, lockSource);
      scenes.splice(index, 1, a, bScene);
      return { ...b, scenes };
    }, true);
  }

  function deleteScene(index: number) {
    if (bp!.scenes.length <= 1) return;
    const s = bp!.scenes[index];
    if (!window.confirm(`Delete scene ${index + 1} ("${s.title}")?`)) return;
    updateBlueprint((b) => ({ ...b, scenes: b.scenes.filter((_, i) => i !== index) }), true);
  }

  function rewriteImage(scene: Scene, guidance: string) {
    return callGenerate({ action: "scene-prompts", sceneId: scene.id, kind: "image", guidance: guidance || undefined });
  }

  function rewriteVideo(scene: Scene, guidance: string) {
    return callGenerate({ action: "scene-prompts", sceneId: scene.id, kind: "video", guidance: guidance || undefined });
  }

  function updateDialogue(scene: Scene, index: number, patch: Partial<DialogueLine>) {
    const dialogue = scene.dialogue.map((d, i) => (i === index ? { ...d, ...patch } : d));
    patchScene(scene.id, { dialogue });
  }

  function addDialogue(scene: Scene) {
    patchScene(scene.id, { dialogue: [...scene.dialogue, { speaker: "", line: "" }] });
  }

  function removeDialogue(scene: Scene, index: number) {
    patchScene(scene.id, { dialogue: scene.dialogue.filter((_, i) => i !== index) });
  }

  /** Save all saved key frames or all saved clips as one ZIP file. */
  async function downloadMedia(kind: "frames" | "clips") {
    if (mediaDownload !== null) return;
    setMediaDownload(kind);
    setMediaNote("");
    try {
      const { saved, missing } = await downloadMediaZip(project, kind, frames, clips);
      const noun =
        kind === "frames"
          ? saved === 1
            ? "key frame"
            : "key frames"
          : saved === 1
            ? "video clip"
            : "video clips";
      if (saved === 0) {
        setMediaNote(missing > 0 ? `Could not load the saved ${kind}. Please try again.` : `No saved ${kind} to download yet.`);
      } else if (missing > 0) {
        setMediaNote(
          `Downloaded ${saved} ${noun} as one ZIP file. ${missing} saved ${
            missing === 1 ? "file" : "files"
          } could not be loaded and ${missing === 1 ? "was" : "were"} left out.`,
        );
      } else {
        setMediaNote(`Downloaded ${saved} ${noun} as one ZIP file.`);
      }
    } catch {
      setMediaNote(`Could not build the ${kind} ZIP file. Please try again.`);
    } finally {
      setMediaDownload(null);
    }
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Storyboard</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {bp.scenes.length} scenes · {formatDuration(total)} · {framedCount} of {bp.scenes.length} key{" "}
            {bp.scenes.length === 1 ? "frame" : "frames"} ready · {clipCount} of {bp.scenes.length}{" "}
            {bp.scenes.length === 1 ? "clip" : "clips"} ready · Reorder with ↑ ↓ or by dragging ⠿. Changes save automatically.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setBulkPreview("frames")}
            disabled={busy !== null || frames === null || !framesConfigured}
            className="btn btn-ghost btn-sm"
            title={
              !framesConfigured
                ? "Frame generation is not set up yet"
                : frames === null
                  ? "Loading the saved frames…"
                  : "Preview plan limits and generate a key frame for every scene with an image prompt"
            }
          >
            🖼 Generate all frames
          </button>
          <button
            type="button"
            onClick={() => setBulkPreview("clips")}
            disabled={busy !== null || clips === null || !clipsConfigured}
            className="btn btn-ghost btn-sm"
            title={
              !clipsConfigured
                ? "Video clip generation is not set up yet"
                : clips === null
                  ? "Loading the saved clips…"
                  : "Preview plan limits and generate a video clip for every ready scene"
            }
          >
            🎬 Generate all clips
          </button>
          <button
            type="button"
            onClick={() => void downloadMedia("frames")}
            disabled={busy !== null || frames === null || framedCount === 0 || mediaDownload !== null}
            className="btn btn-ghost btn-sm"
            title={
              frames === null
                ? "Loading the saved frames…"
                : framedCount === 0
                  ? "No saved key frames to download yet"
                  : "Download all saved key frames as one ZIP file"
            }
          >
            {mediaDownload === "frames" ? "Packing key frames…" : "⬇ Download all frames"}
          </button>
          <button
            type="button"
            onClick={() => void downloadMedia("clips")}
            disabled={busy !== null || clips === null || clipCount === 0 || mediaDownload !== null}
            className="btn btn-ghost btn-sm"
            title={
              clips === null
                ? "Loading the saved clips…"
                : clipCount === 0
                  ? "No saved video clips to download yet"
                  : "Download all saved video clips as one ZIP file"
            }
          >
            {mediaDownload === "clips" ? "Packing video clips…" : "⬇ Download all clips"}
          </button>
          {missingFrames.length > 0 && frames !== null && (
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <GenerateButton
                label={`🖼 Generate ${missingFrames.length} missing ${missingFrames.length === 1 ? "frame" : "frames"}`}
                usage={usage?.usage.frame}
                onClick={() => void generateMissingFrames()}
                disabled={busy !== null || !framesConfigured}
                title={framesConfigured ? "Generate a key frame for each scene that has none" : "Frame generation is not set up yet"}
              />
              <UsageHint label="key frames" usage={usage?.usage.frame} />
            </div>
          )}
          <button type="button" onClick={addScene} disabled={busy !== null} className="btn btn-primary btn-sm">
            ＋ Add scene
          </button>
        </div>
      </div>

      {mediaNote && (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent/10 px-4 py-2.5 text-xs text-slate-200"
        >
          <span>{mediaNote}</span>
          <button type="button" onClick={() => setMediaNote("")} className="btn btn-ghost btn-sm">
            Dismiss
          </button>
        </div>
      )}

      {bulkPreview === "frames" && (
        <BulkGeneratePreview
          kind="frames"
          planName={usage?.planName ?? ""}
          totalScenes={bp.scenes.length}
          targets={frameTargets}
          skipped={frameSkipped}
          remaining={usage ? Math.max(0, usage.usage.frame.limit - usage.usage.frame.used) : null}
          limit={usage ? usage.usage.frame.limit : null}
          quality={bulkClipQuality}
          onQualityChange={setBulkClipQuality}
          busy={busy !== null}
          onCancel={() => setBulkPreview(null)}
          onStart={(count) => {
            setBulkPreview(null);
            void generateAllFrames(frameTargetIds.slice(0, count));
          }}
        />
      )}

      {bulkPreview === "clips" && (
        <BulkGeneratePreview
          kind="clips"
          planName={usage?.planName ?? ""}
          totalScenes={bp.scenes.length}
          targets={clipTargets}
          skipped={clipSkipped}
          remaining={usage ? Math.max(0, usage.usage.clip.limit - usage.usage.clip.used) : null}
          limit={usage ? usage.usage.clip.limit : null}
          clipDurationsSec={clipDurationsSec}
          quality={bulkClipQuality}
          onQualityChange={setBulkClipQuality}
          busy={busy !== null}
          onCancel={() => setBulkPreview(null)}
          onStart={(count) => {
            setBulkPreview(null);
            void generateAllClips(clipTargetIds.slice(0, count), bulkClipQuality);
          }}
        />
      )}

      {frameProgress && <BulkProgressBanner progress={frameProgress} noun="key frame" onStop={stopFrames} />}

      {!frameProgress && frameResult && frameResult.failed.length > 0 && (
        <BulkFailureBanner
          result={frameResult}
          kind="frames"
          busy={busy !== null}
          onRetry={() => void retryFailedFrames()}
          onDismiss={dismissFrameResult}
        />
      )}

      {clipProgress && (
        <BulkProgressBanner
          progress={clipProgress}
          noun="video clip"
          note="The current clip keeps running if you press Stop."
          onStop={stopClips}
        />
      )}

      {!clipProgress && clipResult && clipResult.failed.length > 0 && (
        <BulkFailureBanner
          result={clipResult}
          kind="clips"
          busy={busy !== null}
          onRetry={() => void retryFailedClips()}
          onDismiss={dismissClipResult}
        />
      )}

      {framesError && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
        >
          <span>{framesError}</span>
          <button type="button" onClick={() => void refreshFrames()} disabled={busy !== null} className="btn btn-ghost btn-sm">
            Try again
          </button>
        </div>
      )}

      {clipsError && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
        >
          <span>{clipsError}</span>
          <button type="button" onClick={() => void refreshClips()} disabled={busy !== null} className="btn btn-ghost btn-sm">
            Try again
          </button>
        </div>
      )}

      {frameProvider && !frameProvider.configured && (
        <div
          role="status"
          className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs leading-relaxed text-amber-200"
        >
          Frame generation is not set up yet. Add VIDEOGEN_API_KEY (or CLOUDFLARE_API_TOKEN for Cloudflare) to your
          project secrets, then reload this page. {frameProvider.name} makes the key frames.
        </div>
      )}

      {clipProvider && !clipProvider.configured && (
        <div
          role="status"
          className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs leading-relaxed text-amber-200"
        >
          Video clip generation is not set up yet. Add VIDEOGEN_API_KEY to your project secrets, then reload this
          page. {clipProvider.name} makes the clips from your key frames.
        </div>
      )}

      {stockProvider && !stockProvider.configured && (
        <div
          role="status"
          className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs leading-relaxed text-amber-200"
        >
          Stock photos and videos are not set up yet. Add PEXELS_API_KEY to your project secrets, then reload this
          page. {stockProvider.name} supplies the stock photo and stock video buttons.
        </div>
      )}

      <div className="space-y-3">
        {bp.scenes.map((s, i) => {
          const isOpen = expanded.has(s.id);
          const frame = sceneFrames.get(s.id);
          const clip = sceneClips.get(s.id);
          const clipPrompt = clipPromptForScene(s, project, bp);
          return (
            <div
              key={s.id}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null) moveScene(dragIndex, i);
                setDragIndex(null);
              }}
              className={`card transition ${dragIndex === i ? "opacity-50" : ""} ${dragIndex !== null && dragIndex !== i ? "hover:border-accent/60" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-2 p-3.5">
                <span
                  draggable
                  onDragStart={(e) => {
                    setDragIndex(i);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(i));
                  }}
                  onDragEnd={() => setDragIndex(null)}
                  className="hidden cursor-grab px-1 text-slate-500 select-none hover:text-accent active:cursor-grabbing sm:inline-block"
                  title="Drag to reorder"
                >
                  ⠿
                </span>
                <span className="rounded-md bg-accent/10 px-2 py-0.5 font-mono text-xs font-semibold text-accent">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <input
                  className="input w-full min-w-0 flex-1 basis-20 py-1.5 font-semibold sm:w-auto sm:min-w-32 sm:basis-0"
                  value={s.title}
                  onChange={(e) => patchScene(s.id, { title: e.target.value })}
                  aria-label={`Scene ${i + 1} title`}
                />
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => moveScene(i, i - 1)}
                    disabled={i === 0}
                    className="btn btn-ghost btn-sm px-2"
                    title="Move earlier"
                    aria-label={`Move scene ${i + 1} earlier`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => moveScene(i, i + 1)}
                    disabled={i === bp.scenes.length - 1}
                    className="btn btn-ghost btn-sm px-2"
                    title="Move later"
                    aria-label={`Move scene ${i + 1} later`}
                  >
                    ↓
                  </button>
                </div>
                <div className="flex w-full items-center justify-between gap-1.5 sm:w-auto sm:justify-end sm:gap-2">
                  <div className="flex items-center gap-1.5 text-xs text-slate-400">
                    <DurationInput value={s.durationSec} onChange={(seconds) => updateDuration(s, seconds)} label={`Scene ${i + 1} duration in seconds`} />
                    <span>sec</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => splitScene(i)} className="btn btn-ghost btn-sm" title="Split into two shots">
                      Split
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteScene(i)}
                      disabled={bp.scenes.length <= 1}
                      className="btn btn-danger btn-sm"
                      title="Delete scene"
                      aria-label={`Delete scene ${i + 1}`}
                    >
                      ✕
                    </button>
                    <button type="button" onClick={() => toggle(s.id)} aria-expanded={isOpen} className="btn btn-ghost btn-sm whitespace-nowrap">
                      {isOpen ? "Close ▲" : "Edit ▼"}
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 px-3.5 pb-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <textarea
                    className="textarea text-sm"
                    rows={2}
                    value={s.description}
                    onChange={(e) => patchScene(s.id, { description: e.target.value })}
                    placeholder="Describe what the camera sees in this scene."
                    aria-label={`Scene ${i + 1} description`}
                  />
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                    <span className="font-mono">{sceneRange(starts[i], s.durationSec)}</span>
                    <span className="min-w-0 break-words">🎥 {s.cameraMovement || "—"}</span>
                    {s.narration && <span className="min-w-0 max-w-full truncate">🎙️ {s.narration}</span>}
                  </div>
                </div>
                <div className="flex w-full flex-col gap-3 sm:w-auto sm:items-end">
                  <SceneFramePreview
                    frame={frame}
                    sceneNumber={i + 1}
                    sceneTitle={s.title}
                    aspectRatio={project.aspectRatio}
                    promptPresent={s.imagePrompt.trim().length > 0}
                    framesLoaded={frames !== null}
                    framesFailed={Boolean(framesError)}
                    configured={framesConfigured}
                    stockConfigured={stockConfigured}
                    generating={frameBusyScene === s.id}
                    busy={busy !== null}
                    promptChanged={frame ? frame.prompt.trim() !== s.imagePrompt.trim() : false}
                    usage={usage?.usage.frame}
                    onGenerate={() => void generateFrame(s.id)}
                    onGenerateStock={() => void generateFrame(s.id, "stock")}
                  />
                  <SceneClipPreview
                    clip={clip}
                    sceneNumber={i + 1}
                    sceneTitle={s.title}
                    aspectRatio={project.aspectRatio}
                    durationSec={clipDurationForScene(s.durationSec)}
                    hasFrame={Boolean(frame)}
                    promptPresent={clipPrompt.trim().length > 0}
                    clipsLoaded={clips !== null}
                    clipsFailed={Boolean(clipsError)}
                    configured={clipsConfigured}
                    stockConfigured={stockConfigured}
                    generating={clipBusyScene === s.id}
                    busy={busy !== null}
                    continuityLocked={Boolean(bp.continuity)}
                    frameChanged={Boolean(clip && frame && clip.frameId !== frame.id)}
                    promptChanged={clip ? clip.prompt.trim() !== clipPrompt.trim() : false}
                    usage={usage?.usage.clip}
                    onGenerate={(quality) => void generateClip(s.id, "ai", quality)}
                    onGenerateStock={() => void generateClip(s.id, "stock")}
                  />
                </div>
              </div>

              {isOpen && (
                <div className="space-y-4 border-t border-line p-3.5 sm:p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="label">Camera movement</label>
                      <input className="input text-sm" value={s.cameraMovement} onChange={(e) => patchScene(s.id, { cameraMovement: e.target.value })} />
                    </div>
                    <div>
                      <label className="label">Narration</label>
                      <input className="input text-sm" value={s.narration} onChange={(e) => patchScene(s.id, { narration: e.target.value })} placeholder="Spoken narration for this scene" />
                    </div>
                    <div>
                      <label className="label">Sound effects</label>
                      <input className="input text-sm" value={s.sfx} onChange={(e) => patchScene(s.id, { sfx: e.target.value })} placeholder="Ambience and sound effects" />
                    </div>
                    <div>
                      <label className="label">Music</label>
                      <input className="input text-sm" value={s.music} onChange={(e) => patchScene(s.id, { music: e.target.value })} placeholder="Music mood and instruments" />
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="label mb-0">Dialogue</span>
                      <button type="button" onClick={() => addDialogue(s)} className="btn btn-ghost btn-sm">
                        ＋ Add line
                      </button>
                    </div>
                    {s.dialogue.length === 0 ? (
                      <p className="text-xs text-slate-500">No dialogue in this scene.</p>
                    ) : (
                      <div className="space-y-2">
                        {s.dialogue.map((d, j) => (
                          <div key={j} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <input
                              className="input w-full text-xs sm:w-36 sm:shrink-0"
                              value={d.speaker}
                              placeholder="Speaker"
                              onChange={(e) => updateDialogue(s, j, { speaker: e.target.value })}
                              aria-label="Speaker"
                            />
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <input
                                className="input min-w-0 flex-1 text-sm"
                                value={d.line}
                                placeholder="Line of dialogue"
                                onChange={(e) => updateDialogue(s, j, { line: e.target.value })}
                                aria-label="Dialogue line"
                              />
                              <button
                                type="button"
                                onClick={() => removeDialogue(s, j)}
                                className="btn btn-danger btn-sm shrink-0"
                                title="Remove line"
                                aria-label={`Remove dialogue line ${j + 1}`}
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <div>
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="label mb-0">🎨 Image prompt</span>
                        <CopyButton text={s.imagePrompt} label="Copy" />
                      </div>
                      <textarea
                        className="prompt-box min-h-32"
                        value={s.imagePrompt}
                        onChange={(e) => patchScene(s.id, { imagePrompt: e.target.value })}
                        aria-label={`Scene ${i + 1} image prompt`}
                      />
                      <div className="mt-2">
                        <RewriteControl
                          inputLabel={`Guidance for scene ${i + 1} image prompt`}
                          placeholder="Guidance (optional): darker mood, closer shot…"
                          buttonLabel="↻ Rewrite"
                          busyLabel="Rewriting…"
                          busy={isRegenerating(busy, s.id, "image")}
                          disabled={busy !== null}
                          onRewrite={(guidance) => rewriteImage(s, guidance)}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="label mb-0">🎥 Image-to-video prompt</span>
                        <CopyButton text={s.videoPrompt} label="Copy" />
                      </div>
                      <textarea
                        className="prompt-box min-h-32"
                        value={s.videoPrompt}
                        onChange={(e) => patchScene(s.id, { videoPrompt: e.target.value })}
                        aria-label={`Scene ${i + 1} video prompt`}
                      />
                      <div className="mt-2">
                        <RewriteControl
                          inputLabel={`Guidance for scene ${i + 1} video prompt`}
                          placeholder="Guidance (optional): closer camera, add rain…"
                          buttonLabel="↻ Rewrite"
                          busyLabel="Rewriting…"
                          busy={isRegenerating(busy, s.id, "video")}
                          disabled={busy !== null}
                          onRewrite={(guidance) => rewriteVideo(s, guidance)}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <button type="button" onClick={addScene} className="btn btn-ghost mt-4 w-full border-dashed py-3 text-slate-400 hover:text-white">
        ＋ Add another scene
      </button>

      {stockConfigured && (
        <p className="mt-3 text-[11px] text-slate-500">
          Stock photos and videos are provided by{" "}
          <a href="https://www.pexels.com" target="_blank" rel="noreferrer" className="underline hover:text-slate-300">
            Pexels
          </a>
          . Each stock frame and clip shows its photographer or videographer credit.
        </p>
      )}
    </div>
  );
}
