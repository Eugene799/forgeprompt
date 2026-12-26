"use client";

import { useEffect, useState } from "react";
import type { Blueprint, SceneFrame } from "@/lib/types";
import type { BusyState, FrameProviderInfo, MediaSource } from "./types";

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
  frameProgress: { done: number; total: number } | null;
  refreshFrames: () => Promise<void>;
  generateFrame: (sceneId: string, source?: MediaSource) => Promise<boolean>;
  generateMissingFrames: () => Promise<void>;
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
  const [frameProgress, setFrameProgress] = useState<{ done: number; total: number } | null>(null);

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

  async function generateMissingFrames(): Promise<void> {
    if (busy !== null || !blueprint || frames === null) return;
    const have = new Set(frames.map((frame) => frame.sceneId));
    const missing = blueprint.scenes.filter((scene) => !have.has(scene.id) && scene.imagePrompt.trim());
    if (missing.length === 0) return;
    setGenError("");
    setNotice(null);
    setFrameProgress({ done: 0, total: missing.length });
    try {
      for (let i = 0; i < missing.length; i++) {
        setBusy({ type: "frame", sceneId: missing[i].id });
        setFrameProgress({ done: i, total: missing.length });
        const result = await requestFrame(missing[i].id);
        if (!result.ok) {
          setGenError(result.error);
          return;
        }
        setFrameProgress({ done: i + 1, total: missing.length });
      }
      setNotice({
        text: `${missing.length} key ${missing.length === 1 ? "frame was" : "frames were"} generated and saved with this project.`,
        undo: false,
      });
    } finally {
      setBusy(null);
      setFrameProgress(null);
    }
  }

  return { frames, framesError, frameProvider, frameProgress, refreshFrames, generateFrame, generateMissingFrames };
}
