"use client";

import { useEffect, useState } from "react";
import type { Blueprint, SceneClip } from "@/lib/types";
import type { BusyState, ClipProviderInfo, MediaSource } from "./types";

export interface StoryboardClipsOptions {
  projectId: string;
  blueprint: Blueprint | null;
  busy: BusyState;
  flushPendingSaves: () => Promise<void>;
  setBusy: (next: BusyState) => void;
  setGenError: (message: string) => void;
  setNotice: (notice: { text: string; undo: boolean } | null) => void;
}

export interface StoryboardClipsState {
  clips: SceneClip[] | null;
  clipsError: string;
  clipProvider: ClipProviderInfo | null;
  refreshClips: () => Promise<void>;
  generateClip: (sceneId: string, source?: MediaSource) => Promise<boolean>;
}

/**
 * Owns storyboard video clips for one project: loading the saved clips and
 * generating one clip for a scene from its key frame and video prompt.
 */
export function useStoryboardClips({
  projectId,
  blueprint,
  busy,
  flushPendingSaves,
  setBusy,
  setGenError,
  setNotice,
}: StoryboardClipsOptions): StoryboardClipsState {
  const [clips, setClips] = useState<SceneClip[] | null>(null);
  const [clipsError, setClipsError] = useState("");
  const [clipProvider, setClipProvider] = useState<ClipProviderInfo | null>(null);

  useEffect(() => {
    void refreshClips();
    // Load the saved storyboard clips each time the project page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshClips(): Promise<void> {
    setClipsError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/clips`);
      const data = (await res.json().catch(() => ({}))) as {
        clips?: SceneClip[];
        videoProvider?: ClipProviderInfo;
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.clips)) {
        setClipsError(data.error || "Could not load the storyboard clips. Please try again.");
        return;
      }
      setClips(data.clips);
      if (data.videoProvider) setClipProvider(data.videoProvider);
    } catch {
      setClipsError("Network error. Could not load the storyboard clips.");
    }
  }

  async function requestClip(
    sceneId: string,
    source: MediaSource = "ai",
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      // Finish pending autosaves first so the clip uses the latest video prompt and continuity locks.
      await flushPendingSaves();
      const res = await fetch(`/api/projects/${projectId}/clips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId, source }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        clip?: SceneClip;
        clips?: SceneClip[];
        videoProvider?: ClipProviderInfo;
        error?: string;
      };
      if (!res.ok || !data.clip) {
        return { ok: false, error: data.error || "Could not generate the clip. Please try again." };
      }
      if (Array.isArray(data.clips)) {
        setClips(data.clips);
        setClipsError("");
      } else {
        const saved = data.clip;
        setClips((prev) => [saved, ...(prev ?? []).filter((clip) => clip.sceneId !== sceneId)]);
      }
      if (data.videoProvider) setClipProvider(data.videoProvider);
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error. Could not reach the server. Check your connection and try again." };
    }
  }

  async function generateClip(sceneId: string, source: MediaSource = "ai"): Promise<boolean> {
    if (busy !== null) return false;
    setGenError("");
    setNotice(null);
    setBusy({ type: "clip", sceneId });
    try {
      const result = await requestClip(sceneId, source);
      if (!result.ok) {
        setGenError(result.error);
        return false;
      }
      const sceneTitle = blueprint?.scenes.find((s) => s.id === sceneId)?.title;
      const what = source === "stock" ? "Stock video clip" : "Video clip generated";
      setNotice({
        text: sceneTitle
          ? `${what} for "${sceneTitle}" and saved with this project.`
          : `${what} and saved with this project.`,
        undo: false,
      });
      return true;
    } finally {
      setBusy(null);
    }
  }

  return { clips, clipsError, clipProvider, refreshClips, generateClip };
}
