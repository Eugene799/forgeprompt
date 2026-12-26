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
import { clipDurationForScene, clipPromptForScene } from "@/lib/clip-prompt";
import { isRegenerating, type StoryboardPanelProps } from "./types";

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

export default function StoryboardPanel({
  project,
  updateBlueprint,
  callGenerate,
  busy,
  frames,
  framesError,
  frameProvider,
  frameProgress,
  refreshFrames,
  generateFrame,
  generateMissingFrames,
  clips,
  clipsError,
  clipProvider,
  refreshClips,
  generateClip,
}: StoryboardPanelProps) {
  const bp = project.blueprint;
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(bp?.scenes[0] ? [bp.scenes[0].id] : []));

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
  const frameBusyScene = busy?.type === "frame" ? busy.sceneId : null;
  const sceneClips = new Map((clips ?? []).map((clip) => [clip.sceneId, clip]));
  const clipCount = bp.scenes.filter((s) => sceneClips.has(s.id)).length;
  const clipsConfigured = clipProvider?.configured !== false;
  const clipBusyScene = busy?.type === "clip" ? busy.sceneId : null;
  const stockProvider = frameProvider?.stock ?? clipProvider?.stock;
  const stockConfigured = stockProvider?.configured === true;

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
        <div className="flex flex-wrap items-center gap-2">
          {missingFrames.length > 0 && frames !== null && (
            <button
              type="button"
              onClick={() => void generateMissingFrames()}
              disabled={busy !== null || !framesConfigured}
              className="btn btn-ghost btn-sm"
              title={framesConfigured ? "Generate a key frame for each scene that has none" : "Frame generation is not set up yet"}
            >
              {frameProgress
                ? `Generating ${Math.min(frameProgress.done + 1, frameProgress.total)} of ${frameProgress.total}…`
                : `🖼 Generate ${missingFrames.length} missing ${missingFrames.length === 1 ? "frame" : "frames"}`}
            </button>
          )}
          <button type="button" onClick={addScene} disabled={busy !== null} className="btn btn-primary btn-sm">
            ＋ Add scene
          </button>
        </div>
      </div>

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
                    onGenerate={() => void generateClip(s.id)}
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
