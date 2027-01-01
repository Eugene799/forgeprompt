"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import Sidebar from "@/components/Sidebar";
import type { Blueprint, Project, ProjectSettings, ProjectVersionSummary } from "@/lib/types";
import { buildImagePrompt, buildVideoPrompt } from "@/lib/prompting";
import { syncStyleLock, withContinuityImagePrompt, withContinuityVideoPrompt } from "@/lib/continuity";
import { isUsageLimitError, describeProjectUsage } from "@/lib/plans";
import { contentType, formatOption, optionLabel, IMAGE_MODELS, VIDEO_MODELS } from "@/lib/options";
import { settingsFrom } from "@/lib/project-input";
import { formatDuration } from "@/lib/format";
import type { BusyState, GeneratePayload, PanelProps, RebuildTarget } from "./types";
import ScriptPanel from "./ScriptPanel";
import ImagePromptPanel from "./ImagePromptPanel";
import VideoPromptPanel from "./VideoPromptPanel";
import StoryboardPanel from "./StoryboardPanel";
import NarrationPanel from "./NarrationPanel";
import HistoryPanel from "./HistoryPanel";
import ExportPanel from "./ExportPanel";
import ContinuityPanel from "./ContinuityPanel";
import { useStoryboardFrames } from "./useStoryboardFrames";
import { useStoryboardClips } from "./useStoryboardClips";
import { notifyUsageChanged, useProjectUsage, useUsageSummary } from "@/lib/usage-client";

type TabKey = "script" | "image" | "video" | "storyboard" | "continuity" | "narration" | "history" | "export";

const TABS: { key: TabKey; label: string; icon: string }[] = [
  { key: "script", label: "Script Studio", icon: "✍️" },
  { key: "image", label: "Image Prompt Lab", icon: "🎨" },
  { key: "video", label: "Video Prompt Director", icon: "🎥" },
  { key: "storyboard", label: "Storyboard Studio", icon: "🎞️" },
  { key: "continuity", label: "Continuity Director", icon: "🧭" },
  { key: "narration", label: "Narration Studio", icon: "🎙️" },
  { key: "history", label: "History", icon: "🕘" },
  { key: "export", label: "Export", icon: "📦" },
];

export default function ProjectWorkspace({
  initial,
  userName,
  userEmail,
}: {
  initial: Project;
  userName: string;
  userEmail: string;
}) {
  const [project, setProject] = useState<Project>(initial);
  const [tab, setTab] = useState<TabKey>("script");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [busy, setBusy] = useState<BusyState>(null);
  const [genError, setGenError] = useState("");
  const [notice, setNotice] = useState<{ text: string; undo: boolean } | null>(null);
  const [versions, setVersions] = useState<ProjectVersionSummary[] | null>(null);
  const [versionsError, setVersionsError] = useState("");
  const [canUndo, setCanUndo] = useState(false);
  const { usage } = useUsageSummary();
  const projectUsage = useProjectUsage(project.id);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlight = useRef<Promise<void> | null>(null);
  const saveSeq = useRef(0);
  const latestProject = useRef(project);

  useEffect(() => {
    latestProject.current = project;
  });

  const {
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
  } = useStoryboardFrames({
    projectId: project.id,
    blueprint: project.blueprint,
    busy,
    flushPendingSaves,
    setBusy,
    setGenError,
    setNotice,
  });

  const {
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
  } = useStoryboardClips({
    projectId: project.id,
    blueprint: project.blueprint,
    busy,
    flushPendingSaves,
    setBusy,
    setGenError,
    setNotice,
  });

  useEffect(() => {
    return () => {
      // Leaving the page with a debounced edit still pending: send it before unmount.
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        void trackSave(() => performSave(latestProject.current));
      }
    };
    // performSave and trackSave only read refs and stable setters, so the mount-time copy is safe.
  }, []);

  async function performSave(next: Project, checkpointLabel?: string): Promise<void> {
    const seq = ++saveSeq.current;
    setSaveState("saving");
    const payload: Record<string, unknown> = {
      title: next.title,
      settings: settingsFrom(next),
      blueprint: next.blueprint,
    };
    if (checkpointLabel) {
      payload.checkpoint = true;
      payload.checkpointLabel = checkpointLabel;
    }
    try {
      const res = await fetch(`/api/projects/${next.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (seq === saveSeq.current) setSaveState(res.ok ? "saved" : "error");
    } catch {
      if (seq === saveSeq.current) setSaveState("error");
    }
  }

  // Runs save work after any save already in flight. The whole chain is tracked as the
  // in-flight save, so a rewrite or restore waits for every checkpoint PATCH to finish.
  function trackSave(task: () => Promise<void>): Promise<void> {
    const run = (async () => {
      const prior = saveInFlight.current;
      if (prior) await prior.catch(() => undefined);
      await task();
    })();
    saveInFlight.current = run;
    void run.then(
      () => {
        if (saveInFlight.current === run) saveInFlight.current = null;
      },
      () => {
        if (saveInFlight.current === run) saveInFlight.current = null;
      },
    );
    return run;
  }

  async function flushPendingSaves(): Promise<void> {
    const hadPending = saveTimer.current !== null;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (saveInFlight.current) await saveInFlight.current.catch(() => undefined);
    if (hadPending) await trackSave(() => performSave(project)).catch(() => undefined);
  }

  function applyProject(next: Project, options?: { immediate?: boolean; checkpointLabel?: string }) {
    const previous = project;
    const hadPending = saveTimer.current !== null;
    setProject(next);
    setNotice(null);
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!options?.immediate) {
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        void trackSave(() => performSave(next));
      }, 700);
      return;
    }
    if (options.checkpointLabel) {
      const checkpointLabel = options.checkpointLabel;
      // Save the latest typed edits first so the server checkpoint includes them.
      void trackSave(async () => {
        if (hadPending) await performSave(previous);
        await performSave(next, checkpointLabel);
      });
    } else {
      void trackSave(() => performSave(next));
    }
  }

  function updateSettings(patch: Partial<ProjectSettings>, options?: { rebuild?: RebuildTarget; immediate?: boolean }) {
    const next: Project = { ...project, ...patch };
    const rebuild = options?.rebuild;
    const nextBlueprint = next.blueprint;
    if (rebuild && nextBlueprint) {
      const continuity = syncStyleLock(nextBlueprint.continuity, project, next);
      const lockSource = { characters: nextBlueprint.characters, continuity };
      next.blueprint = {
        ...nextBlueprint,
        continuity,
        scenes: nextBlueprint.scenes.map((s, index) => ({
          ...s,
          imagePrompt:
            rebuild === "video"
              ? s.imagePrompt
              : withContinuityImagePrompt(buildImagePrompt(s, next, index), s, next, lockSource),
          videoPrompt:
            rebuild === "image"
              ? s.videoPrompt
              : withContinuityVideoPrompt(buildVideoPrompt(s.videoDirection, next, index), s, next, lockSource),
        })),
      };
    }
    const immediate = options?.immediate ?? false;
    applyProject(next, {
      immediate,
      checkpointLabel: rebuild && immediate ? "Before prompt rebuild" : undefined,
    });
  }

  function updateBlueprint(updater: (bp: Blueprint) => Blueprint, immediate = false) {
    if (!project.blueprint) return;
    const nextBp = updater(structuredClone(project.blueprint));
    applyProject(
      { ...project, blueprint: nextBp },
      immediate ? { immediate: true, checkpointLabel: "Before scene changes" } : undefined,
    );
  }

  async function callGenerate(payload: GeneratePayload): Promise<boolean> {
    setGenError("");
    setNotice(null);
    setBusy(
      payload.action === "full"
        ? { type: "full" }
        : { type: "scene", sceneId: payload.sceneId ?? "", prompt: payload.kind ?? "both" },
    );
    try {
      // Finish pending or in-flight autosaves first so the AI works from the latest
      // text, and an older save cannot overwrite the regenerated result.
      await flushPendingSaves();
      const res = await fetch(`/api/projects/${project.id}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { project?: Project; error?: string };
      if (!res.ok || !data.project) {
        setGenError(data.error || "The AI writer failed. Please try again.");
        return false;
      }
      // Drop any autosave queued while the request ran before showing the server result.
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      setProject(data.project);
      setSaveState("saved");
      const guided = Boolean(payload.guidance && payload.guidance.trim());
      const what = payload.action === "full" ? "Blueprint" : "Scene prompt";
      setNotice({
        text: `${what} ${guided ? "rewritten with your guidance" : "regenerated"}. The previous version is saved in History.`,
        undo: true,
      });
      return true;
    } catch {
      setGenError("Network error. Could not reach the server. Check your connection and try again.");
      return false;
    } finally {
      setBusy(null);
      notifyUsageChanged();
    }
  }

  async function refreshVersions(): Promise<void> {
    setVersionsError("");
    try {
      const res = await fetch(`/api/projects/${project.id}/versions`);
      const data = (await res.json().catch(() => ({}))) as {
        versions?: ProjectVersionSummary[];
        canUndo?: boolean;
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.versions)) {
        setVersionsError(data.error || "Could not load version history. Please try again.");
        return;
      }
      setVersions(data.versions);
      setCanUndo(data.canUndo === true);
    } catch {
      setVersionsError("Network error. Could not load version history.");
    }
  }

  async function restoreVersion(versionId: string): Promise<boolean> {
    setGenError("");
    setNotice(null);
    setBusy({ type: "restore", versionId });
    try {
      await flushPendingSaves();
      const res = await fetch(`/api/projects/${project.id}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore", versionId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        project?: Project;
        versions?: ProjectVersionSummary[];
        canUndo?: boolean;
        error?: string;
      };
      if (!res.ok || !data.project) {
        setGenError(data.error || "Could not restore the version. Please try again.");
        return false;
      }
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      setProject(data.project);
      setSaveState("saved");
      if (Array.isArray(data.versions)) setVersions(data.versions);
      setCanUndo(data.canUndo === true);
      setNotice({
        text: "Restored the saved version. The previous state was saved first, so you can undo this restore.",
        undo: true,
      });
      return true;
    } catch {
      setGenError("Network error. Could not reach the server. Check your connection and try again.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function undoVersion(): Promise<boolean> {
    setGenError("");
    setNotice(null);
    setBusy({ type: "restore", versionId: null });
    try {
      await flushPendingSaves();
      const res = await fetch(`/api/projects/${project.id}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undo" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        project?: Project;
        versions?: ProjectVersionSummary[];
        canUndo?: boolean;
        error?: string;
      };
      if (!res.ok || !data.project) {
        setGenError(data.error || "Could not undo the last change. Please try again.");
        return false;
      }
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      setProject(data.project);
      setSaveState("saved");
      if (Array.isArray(data.versions)) setVersions(data.versions);
      setCanUndo(data.canUndo === true);
      setNotice({ text: "Undid the last change. Use Undo again to go further back.", undo: false });
      return true;
    } catch {
      setGenError("Network error. Could not reach the server. Check your connection and try again.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  const ct = contentType(project.contentType);
  const fmt = formatOption(project.contentType, project.format);
  const total = project.blueprint?.scenes.reduce((a, s) => a + s.durationSec, 0) ?? project.durationSec;
  const panelProps: PanelProps = { project, updateSettings, updateBlueprint, callGenerate, busy, usage };
  // A Generate all run keeps the storyboard clickable so its Stop control works.
  const bulkRunning = busy?.type === "bulk-frames" || busy?.type === "bulk-clips";

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Sidebar userName={userName} userEmail={userEmail} />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6 sm:py-8 lg:px-8">
          <Link href="/dashboard" className="text-xs text-slate-400 hover:text-white">
            ← Dashboard
          </Link>

          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <input
                className="w-full max-w-2xl rounded-lg border border-transparent bg-transparent px-0 py-1 text-xl font-bold text-white outline-none transition hover:border-line focus:border-accent focus:px-3 sm:text-2xl"
                value={project.title}
                onChange={(e) => applyProject({ ...project, title: e.target.value })}
                inert={busy !== null}
                aria-label="Project title"
                maxLength={120}
              />
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="chip">{ct.label}</span>
                <span className="chip">{fmt.label}</span>
                <span className="chip">{project.blueprint?.scenes.length ?? 0} scenes</span>
                <span className="chip">{formatDuration(total)}</span>
                <span className="chip">{project.aspectRatio}</span>
                <span className="chip">{project.style}</span>
                <span className="chip">{project.mood}</span>
                <span className="chip">{project.language}</span>
              </div>
              {projectUsage && (
                <p className="mt-1.5 text-[11px] text-slate-500" title="Units this project used this month">
                  This project this month: {describeProjectUsage(projectUsage)}
                </p>
              )}
            </div>
            <div className="w-full pt-1 text-xs whitespace-nowrap sm:w-auto">
              {saveState === "saving" && <span className="text-slate-400">Saving…</span>}
              {saveState === "saved" && <span className="text-emerald-400">✓ All changes saved</span>}
              {saveState === "error" && <span className="text-red-400">Save failed — edit again to retry</span>}
              {saveState === "idle" && <span className="text-slate-600">Auto-save on</span>}
            </div>
          </div>

          <div className="mt-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line [scrollbar-width:none] sm:flex-wrap sm:overflow-visible [&::-webkit-scrollbar]:hidden">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm whitespace-nowrap transition ${
                  tab === t.key
                    ? "border-accent font-semibold text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                <span>{t.icon}</span>
                {t.label}
              </button>
            ))}
          </div>

          {notice && (
            <div
              role="status"
              className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-200"
            >
              <span className="leading-relaxed">✓ {notice.text}</span>
              <div className="flex shrink-0 flex-wrap gap-1.5">
                {notice.undo && (
                  <button
                    type="button"
                    onClick={() => void undoVersion()}
                    disabled={busy !== null}
                    className="cursor-pointer rounded px-2 py-1 text-xs font-medium text-emerald-100 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    ↶ Undo
                  </button>
                )}
                {tab !== "history" && (
                  <button
                    type="button"
                    onClick={() => setTab("history")}
                    className="cursor-pointer rounded px-2 py-1 text-xs font-medium text-emerald-100 transition hover:bg-emerald-500/20"
                  >
                    View history
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="cursor-pointer rounded px-2 py-1 text-xs text-emerald-200/80 transition hover:bg-emerald-500/20 hover:text-white"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {genError && (
            <div
              role="alert"
              className="sticky top-[4.5rem] z-30 mt-4 flex items-start justify-between gap-3 rounded-lg border border-red-500/50 bg-[#2a1114] px-4 py-3 text-sm text-red-200 shadow-xl shadow-black/40 md:top-3"
            >
              <span className="leading-relaxed">
                ⚠️ {genError}
                {isUsageLimitError(genError) && (
                  <>
                    {" "}
                    <Link href="/account" className="font-semibold underline hover:text-white">
                      Upgrade in Account
                    </Link>
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={() => setGenError("")}
                className="shrink-0 cursor-pointer rounded px-2 py-0.5 text-xs text-red-300 transition hover:bg-red-500/20 hover:text-white"
              >
                Dismiss
              </button>
            </div>
          )}

          {busy?.type === "full" && (
            <div className="mt-4 rounded-lg border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-accent">
              Building your blueprint… This can take a few seconds.
            </div>
          )}

          <div className="py-6" inert={busy !== null && !bulkRunning} aria-busy={busy !== null}>
            {tab === "script" && <ScriptPanel {...panelProps} />}
            {tab === "image" && <ImagePromptPanel {...panelProps} />}
            {tab === "video" && <VideoPromptPanel {...panelProps} />}
            {tab === "storyboard" && (
              <StoryboardPanel
                {...panelProps}
                frames={frames}
                framesError={framesError}
                frameProvider={frameProvider}
                frameProgress={frameProgress}
                frameResult={frameResult}
                refreshFrames={refreshFrames}
                generateFrame={generateFrame}
                generateMissingFrames={generateMissingFrames}
                generateAllFrames={generateAllFrames}
                retryFailedFrames={retryFailedFrames}
                dismissFrameResult={dismissFrameResult}
                stopFrames={stopFrames}
                clips={clips}
                clipsError={clipsError}
                clipProvider={clipProvider}
                clipProgress={clipProgress}
                clipResult={clipResult}
                refreshClips={refreshClips}
                generateClip={generateClip}
                generateAllClips={generateAllClips}
                retryFailedClips={retryFailedClips}
                dismissClipResult={dismissClipResult}
                stopClips={stopClips}
              />
            )}
            {tab === "continuity" && <ContinuityPanel {...panelProps} />}
            {tab === "narration" && <NarrationPanel {...panelProps} />}
            {tab === "history" && (
              <HistoryPanel
                {...panelProps}
                versions={versions}
                versionsError={versionsError}
                canUndo={canUndo}
                refreshVersions={refreshVersions}
                restoreVersion={restoreVersion}
                undoVersion={undoVersion}
              />
            )}
            {tab === "export" && <ExportPanel {...panelProps} frames={frames} clips={clips} />}
          </div>

          <div className="border-t border-line pt-4 text-[11px] text-slate-600">
            Prompt targets: {optionLabel(IMAGE_MODELS, project.targetImageModel)} (image) ·{" "}
            {optionLabel(VIDEO_MODELS, project.targetVideoModel)} (video)
          </div>
        </div>
      </main>
    </div>
  );
}
