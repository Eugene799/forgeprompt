"use client";

import { useEffect, useRef, useState } from "react";
import type { Blueprint, SceneFrame } from "@/lib/types";
import { notifyUsageChanged } from "@/lib/usage-client";
import type { BulkProgress, BusyState, FrameProviderInfo, MediaSource } from "./types";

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
  refreshFrames: () => Promise<void>;
  generateFrame: (sceneId: string, source?: MediaSource) => Promise<boolean>;
  generateMissingFrames: () => Promise<void>;
  generateAllFrames: (sceneIds: string[]) => Promise<void>;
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

  async function runFrames(sceneIds: string[], mode: "missing" | "all"): Promise<void> {
    if (busy !== null || sceneIds.length === 0) return;
    setGenError("");
    setNotice(null);
    stopRequested.current = false;
    let done = 0;
    setFrameProgress({ done: 0, total: sceneIds.length, stopping: false });
    try {
      for (let i = 0; i < sceneIds.length; i++) {
        if (stopRequested.current) break;
        setBusy({ type: "bulk-frames", sceneId: sceneIds[i] });
        setFrameProgress({ done, total: sceneIds.length, stopping: stopRequested.current });
        const result = await requestFrame(sceneIds[i]);
        if (!result.ok) {
          setGenError(result.error);
          return;
        }
        done = i + 1;
        setFrameProgress({ done, total: sceneIds.length, stopping: stopRequested.current });
      }
      if (stopRequested.current && done < sceneIds.length) {
        setNotice({
          text:
            done === 0
              ? "Stopped before the first key frame. No key frames were generated."
              : `Stopped after ${done} of ${sceneIds.length} key frames. ${done} ${done === 1 ? "was" : "were"} saved with this project.`,
          undo: false,
        });
      } else {
        setNotice({
          text: `${
            mode === "missing"
              ? `${done} missing key ${done === 1 ? "frame was" : "frames were"}`
              : `${done} key ${done === 1 ? "frame was" : "frames were"}`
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

  return {
    frames,
    framesError,
    frameProvider,
    frameProgress,
    refreshFrames,
    generateFrame,
    generateMissingFrames,
    generateAllFrames,
    stopFrames,
  };
}
