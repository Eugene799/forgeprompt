"use client";

import { useEffect, useRef, useState } from "react";
import type { Blueprint, SceneFrame } from "@/lib/types";
import { notifyUsageChanged } from "@/lib/usage-client";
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

  useEffect(() => {
    void refreshFrames();
    // Load the saved storyboard frames each time the project page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshFrames(): Promise<void> {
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
        return;
      }
      setFrames(data.frames);
      if (data.imageProvider) setFrameProvider(data.imageProvider);
    } catch {
      setFramesError("Network error. Could not load the storyboard frames.");
    }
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

  function failureFor(sceneId: string, error: string): BulkFailure {
    const index = blueprint?.scenes.findIndex((scene) => scene.id === sceneId) ?? -1;
    return {
      sceneId,
      sceneNumber: index >= 0 ? index + 1 : 0,
      title: index >= 0 ? (blueprint?.scenes[index].title ?? "") : "",
      error,
    };
  }

  async function runFrames(sceneIds: string[], mode: "missing" | "all" | "retry"): Promise<void> {
    if (busy !== null || sceneIds.length === 0) return;
    setGenError("");
    setNotice(null);
    setFrameResult(null);
    stopRequested.current = false;
    const planned = sceneIds.length;
    const failed: BulkFailure[] = [];
    let done = 0;
    let made = 0;
    setFrameProgress({ done: 0, total: planned, stopping: false });
    try {
      for (let i = 0; i < planned; i++) {
        if (stopRequested.current) break;
        const sceneId = sceneIds[i];
        setBusy({ type: "bulk-frames", sceneId });
        setFrameProgress({ done, total: planned, stopping: stopRequested.current });
        const result = await requestFrame(sceneId);
        done = i + 1;
        // One failed scene does not stop the run. Keep its error for the retry list.
        if (result.ok) made += 1;
        else failed.push(failureFor(sceneId, result.error));
        setFrameProgress({ done, total: planned, stopping: stopRequested.current });
      }
      const stopped = stopRequested.current && done < planned;
      setFrameResult({ planned, made, failed, stopped, retry: mode === "retry" });
      if (failed.length > 0) {
        // The failure banner shows the summary and the Retry button for the failed items.
      } else if (stopped) {
        setNotice({
          text:
            made === 0
              ? "Stopped before the first key frame. No key frames were generated."
              : `Stopped after ${made} of ${planned} key frames. ${made} ${made === 1 ? "was" : "were"} saved with this project.`,
          undo: false,
        });
      } else {
        setNotice({
          text: `${
            mode === "missing"
              ? `${made} missing key ${made === 1 ? "frame was" : "frames were"}`
              : `${made} key ${made === 1 ? "frame was" : "frames were"}`
          } generated and saved with this project.`,
          undo: false,
        });
      }
    } finally {
      setBusy(null);
      setFrameProgress(null);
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
      return;
    }
    await runFrames(sceneIds, "retry");
  }

  function dismissFrameResult(): void {
    setFrameResult(null);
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
