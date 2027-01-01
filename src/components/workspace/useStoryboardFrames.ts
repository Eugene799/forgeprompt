"use client";

import { useEffect, useRef, useState } from "react";
import type { Blueprint, SceneFrame } from "@/lib/types";
import { notifyUsageChanged } from "@/lib/usage-client";
import { bulkFailureFor } from "@/lib/bulk-plan";
import { clearBulkRun, loadBulkRun, saveBulkRun } from "@/lib/bulk-failure-store";
import {
  clearFrameRun,
  isFrameRunLocked,
  loadFrameRun,
  resumeFrameRunPlan,
  saveFrameRun,
  withFrameRunLock,
} from "@/lib/frame-run-store";

type FrameRunMode = "missing" | "all" | "retry" | "resume";
import type { BulkFailure, BulkProgress, BulkResult, BusyState, FrameProviderInfo, MediaSource } from "./types";

export interface StoryboardFramesOptions {
  projectId: string;
  blueprint: Blueprint | null;
  busy: BusyState;
  flushPendingSaves: () => Promise<void>;
  setBusy: (next: BusyState) => void;
  setGenError: (message: string) => void;
  setNotice: (notice: { text: string; undo: boolean } | null) => void;
}

export interface StoryboardFramesState {
  frames: SceneFrame[] | null;
  framesError: string;
  frameProvider: FrameProviderInfo | null;
  frameProgress: BulkProgress | null;
  frameResult: BulkResult | null;
  refreshFrames: () => Promise<void>;
  generateFrame: (sceneId: string, source?: MediaSource) => Promise<boolean>;
  generateMissingFrames: () => Promise<void>;
  generateAllFrames: (sceneIds: string[]) => Promise<void>;
  retryFailedFrames: () => Promise<void>;
  dismissFrameResult: () => void;
  stopFrames: () => void;
}

/**
 * Owns storyboard key frames for one project: loading the saved frames, generating
 * one frame for a scene from its image prompt, and filling in missing frames.
 */
export function useStoryboardFrames({
  projectId,
  blueprint,
  busy,
  flushPendingSaves,
  setBusy,
  setGenError,
  setNotice,
}: StoryboardFramesOptions): StoryboardFramesState {
  const [frames, setFrames] = useState<SceneFrame[] | null>(null);
  const [framesError, setFramesError] = useState("");
  const [frameProvider, setFrameProvider] = useState<FrameProviderInfo | null>(null);
  const [frameProgress, setFrameProgress] = useState<BulkProgress | null>(null);
  const [frameResult, setFrameResult] = useState<BulkResult | null>(null);
  const stopRequested = useRef(false);
  const alive = useRef(true);
  const resumeStarted = useRef(false);
  const runStarting = useRef(false);

  useEffect(() => {
    alive.current = true;
    void (async () => {
      const loaded = await loadFrames();
      if (!alive.current || resumeStarted.current) return;
      resumeStarted.current = true;
      await resumeStoredRun(loaded);
    })();
    return () => {
      alive.current = false;
    };
    // Load the saved storyboard frames each time the project page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Bring back the last failure list after a refresh, but drop scenes that can no longer run.
    const stored = loadBulkRun("frames", projectId);
    if (!stored) return;
    const scenes = blueprint?.scenes;
    const ready = scenes
      ? new Set(scenes.filter((scene) => scene.imagePrompt.trim()).map((scene) => scene.id))
      : null;
    if (!ready) {
      setFrameResult(stored);
      return;
    }
    const failed = stored.failed
      .filter((item) => ready.has(item.sceneId))
      .map((item) => bulkFailureFor(scenes, item.sceneId, item.error));
    if (failed.length === 0) {
      clearBulkRun("frames", projectId);
      return;
    }
    setFrameResult({ ...stored, failed });
    // Load the saved failure list once for this project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function loadFrames(): Promise<SceneFrame[] | null> {
    setFramesError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/frames`);
      const data = (await res.json().catch(() => ({}))) as {
        frames?: SceneFrame[];
        imageProvider?: FrameProviderInfo;
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.frames)) {
        setFramesError(data.error || "Could not load the storyboard frames. Please try again.");
        return null;
      }
      setFrames(data.frames);
      if (data.imageProvider) setFrameProvider(data.imageProvider);
      return data.frames;
    } catch {
      setFramesError("Network error. Could not load the storyboard frames.");
      return null;
    }
  }

  async function refreshFrames(): Promise<void> {
    await loadFrames();
  }

  /**
   * Picks up a bulk frame run that a page refresh interrupted. A scene that was
   * in flight when the page reloaded may already be saved, so it is skipped.
   */
  async function resumeStoredRun(loaded: SceneFrame[] | null): Promise<void> {
    const raw = loadFrameRun(projectId);
    if (!raw) {
      clearFrameRun(projectId);
      return;
    }
    // Another tab is running this project. Leave its saved run alone.
    if (await isFrameRunLocked(projectId)) return;
    const stored = resumeFrameRunPlan(raw);
    if (!stored) {
      clearFrameRun(projectId);
      return;
    }
    if (busy !== null) return;
    const scenes = blueprint?.scenes;
    if (!scenes) return;
    const ready = new Set(scenes.filter((scene) => scene.imagePrompt.trim()).map((scene) => scene.id));
    let pending = stored.sceneIds.filter((id) => ready.has(id));
    const failing = stored.failed
      .filter((item) => ready.has(item.sceneId))
      .map((item) => bulkFailureFor(scenes, item.sceneId, item.error));
    const savedAt = new Map(
      (loaded ?? []).map((frame) => [frame.sceneId, new Date(frame.createdAt).getTime()] as const),
    );
    const startedMs = new Date(stored.startedAt).getTime();
    while (pending.length > 0) {
      const savedMs = savedAt.get(pending[0]);
      if (savedMs !== undefined && Number.isFinite(savedMs) && savedMs >= startedMs) pending = pending.slice(1);
      else break;
    }
    if (pending.length === 0 && failing.length === 0) {
      clearFrameRun(projectId);
      return;
    }
    await runFrames(pending, "resume", failing);
  }

  async function requestFrame(
    sceneId: string,
    source: MediaSource = "ai",
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      // Finish pending autosaves first so the frame uses the latest image prompt.
      await flushPendingSaves();
      const res = await fetch(`/api/projects/${projectId}/frames`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId, source }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        frame?: SceneFrame;
        frames?: SceneFrame[];
        imageProvider?: FrameProviderInfo;
        error?: string;
      };
      if (!res.ok || !data.frame) {
        return { ok: false, error: data.error || "Could not generate the frame. Please try again." };
      }
      if (Array.isArray(data.frames)) {
        setFrames(data.frames);
        setFramesError("");
      } else {
        const saved = data.frame;
        setFrames((prev) => [saved, ...(prev ?? []).filter((frame) => frame.sceneId !== sceneId)]);
      }
      if (data.imageProvider) setFrameProvider(data.imageProvider);
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error. Could not reach the server. Check your connection and try again." };
    } finally {
      notifyUsageChanged();
    }
  }

  async function generateFrame(sceneId: string, source: MediaSource = "ai"): Promise<boolean> {
    if (busy !== null) return false;
    setGenError("");
    setNotice(null);
    setBusy({ type: "frame", sceneId });
    try {
      const result = await requestFrame(sceneId, source);
      if (!result.ok) {
        setGenError(result.error);
        return false;
      }
      const sceneTitle = blueprint?.scenes.find((s) => s.id === sceneId)?.title;
      const what = source === "stock" ? "Stock photo saved" : "Key frame generated";
      setNotice({
        text: sceneTitle
          ? `${what} as the key frame for "${sceneTitle}".`
          : `${what} and saved as the key frame with this project.`,
        undo: false,
      });
      return true;
    } finally {
      setBusy(null);
    }
  }

  /** Ask the current run to stop after the frame that is already being made. */
  function stopFrames(): void {
    stopRequested.current = true;
    setFrameProgress((prev) => (prev ? { ...prev, stopping: true } : prev));
  }

  async function runFrames(
    sceneIds: string[],
    mode: FrameRunMode,
    initialFailed: BulkFailure[] = [],
  ): Promise<void> {
    if (busy !== null || runStarting.current) return;
    runStarting.current = true;
    try {
      const ran = await withFrameRunLock(projectId, async () => {
        await runFramesLocked(sceneIds, mode, initialFailed);
      });
      if (!ran) {
        setGenError("A key frame run is already running for this project in another tab. Wait for it to finish, or stop it there.");
      }
    } finally {
      runStarting.current = false;
    }
  }

  async function runFramesLocked(
    sceneIds: string[],
    mode: FrameRunMode,
    initialFailed: BulkFailure[] = [],
  ): Promise<void> {
    if (busy !== null) return;
    if (sceneIds.length === 0) {
      if (initialFailed.length > 0) {
        const outcome: BulkResult = { planned: initialFailed.length, made: 0, failed: initialFailed, stopped: false, retry: false };
        setFrameResult(outcome);
        saveBulkRun("frames", projectId, outcome);
      }
      clearFrameRun(projectId);
      return;
    }
    setGenError("");
    setNotice(null);
    setFrameResult(null);
    clearBulkRun("frames", projectId);
    stopRequested.current = false;
    const planned = sceneIds.length;
    const failed: BulkFailure[] = [...initialFailed];
    let pending = [...sceneIds];
    const startedAt = new Date().toISOString();
    const persist = () =>
      saveFrameRun(projectId, {
        sceneIds: pending,
        startedAt,
        failed: failed.map((item) => ({ sceneId: item.sceneId, error: item.error })),
      });
    // Save the run before the first request so a refresh can resume the rest.
    persist();
    let done = 0;
    let made = 0;
    let interrupted = false;
    setFrameProgress({ done: 0, total: planned, stopping: false });
    try {
      for (let i = 0; i < planned; i++) {
        if (stopRequested.current) break;
        if (!alive.current) {
          interrupted = true;
          break;
        }
        const sceneId = sceneIds[i];
        setBusy({ type: "bulk-frames", sceneId });
        setFrameProgress({ done, total: planned, stopping: stopRequested.current });
        const result = await requestFrame(sceneId);
        if (!alive.current) {
          // The page closed during this scene. Keep it pending so the next load checks it.
          interrupted = true;
          break;
        }
        done = i + 1;
        pending = pending.filter((id) => id !== sceneId);
        // One failed scene does not stop the run. Keep its error for the retry list.
        if (result.ok) made += 1;
        else failed.push(bulkFailureFor(blueprint?.scenes, sceneId, result.error));
        persist();
        setFrameProgress({ done, total: planned, stopping: stopRequested.current });
      }
      if (interrupted) return;
      const stopped = stopRequested.current && done < planned;
      const outcome: BulkResult = { planned, made, failed, stopped, retry: mode === "retry" };
      setFrameResult(outcome);
      saveBulkRun("frames", projectId, outcome);
      clearFrameRun(projectId);
      // With failed items, the failure banner shows the summary and the Retry button.
      if (failed.length === 0) {
        if (stopped) {
          setNotice({
            text:
              made === 0
                ? "Stopped before the first key frame. No key frames were generated."
                : `Stopped after ${made} of ${planned} key frames. ${made} ${made === 1 ? "was" : "were"} saved with this project.`,
            undo: false,
          });
        } else {
          const what =
            mode === "missing"
              ? `${made} missing key ${made === 1 ? "frame was" : "frames were"}`
              : mode === "resume"
                ? `Resumed the run: ${made} key ${made === 1 ? "frame was" : "frames were"}`
                : `${made} key ${made === 1 ? "frame was" : "frames were"}`;
          setNotice({ text: `${what} generated and saved with this project.`, undo: false });
        }
      }
    } finally {
      if (alive.current) {
        setBusy(null);
        setFrameProgress(null);
      }
      stopRequested.current = false;
    }
  }

  async function generateMissingFrames(): Promise<void> {
    if (busy !== null || !blueprint || frames === null) return;
    const have = new Set(frames.map((frame) => frame.sceneId));
    const missing = blueprint.scenes.filter((scene) => !have.has(scene.id) && scene.imagePrompt.trim());
    if (missing.length === 0) return;
    await runFrames(
      missing.map((scene) => scene.id),
      "missing",
    );
  }

  async function generateAllFrames(sceneIds: string[]): Promise<void> {
    if (busy !== null || sceneIds.length === 0) return;
    await runFrames(sceneIds, "all");
  }

  /** Retry only the key frames that failed during the last run. */
  async function retryFailedFrames(): Promise<void> {
    if (busy !== null || !blueprint) return;
    const stillValid = new Set(blueprint.scenes.filter((scene) => scene.imagePrompt.trim()).map((scene) => scene.id));
    const sceneIds = (frameResult?.failed ?? []).map((item) => item.sceneId).filter((id) => stillValid.has(id));
    if (sceneIds.length === 0) {
      setFrameResult(null);
      clearBulkRun("frames", projectId);
      return;
    }
    await runFrames(sceneIds, "retry");
  }

  function dismissFrameResult(): void {
    setFrameResult(null);
    clearBulkRun("frames", projectId);
  }

  return {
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
  };
}
