"use client";

import { useEffect, useRef, useState } from "react";
import type { Blueprint, ClipJob, SceneClip } from "@/lib/types";
import { notifyUsageChanged } from "@/lib/usage-client";
import { DEFAULT_CLIP_QUALITY, type ClipQuality } from "@/lib/clip-quality";
import { bulkFailureFor } from "@/lib/bulk-plan";
import { clearBulkRun, loadBulkRun, saveBulkRun } from "@/lib/bulk-failure-store";
import type { BulkFailure, BulkProgress, BulkResult, BusyState, ClipProviderInfo, MediaSource } from "./types";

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
  clipProgress: BulkProgress | null;
  clipResult: BulkResult | null;
  refreshClips: () => Promise<void>;
  generateClip: (sceneId: string, source?: MediaSource, quality?: ClipQuality) => Promise<boolean>;
  generateAllClips: (sceneIds: string[], quality?: ClipQuality) => Promise<void>;
  retryFailedClips: () => Promise<void>;
  dismissClipResult: () => void;
  stopClips: () => void;
}

/** How often the page asks the server for clip job status. */
const CLIP_JOB_POLL_MS = 1500;
const MAX_POLL_NETWORK_FAILURES = 8;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isActiveJob(job: ClipJob): boolean {
  return job.status === "queued" || job.status === "running";
}

type ClipRequestResult =
  | { ok: true; clip?: SceneClip; job?: ClipJob; clips?: SceneClip[] }
  | { ok: false; error: string };

type ClipJobWait = { ok: true } | { ok: false; error: string };

/**
 * Owns storyboard video clips for one project: loading the saved clips,
 * starting background clip jobs, and polling their status. An active job is
 * saved on the server, so a page refresh picks up polling where it left off.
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
  const [clipProgress, setClipProgress] = useState<BulkProgress | null>(null);
  const [clipResult, setClipResult] = useState<BulkResult | null>(null);
  const pollingJobs = useRef<Set<string>>(new Set());
  const stopRequested = useRef(false);
  const retryQuality = useRef<ClipQuality>(DEFAULT_CLIP_QUALITY);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void refreshClips();
    // Load the saved storyboard clips each time the project page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Bring back the last failure list after a refresh, but drop scenes that are gone.
    const stored = loadBulkRun("clips", projectId);
    if (!stored) return;
    retryQuality.current = stored.quality ?? DEFAULT_CLIP_QUALITY;
    const scenes = blueprint?.scenes;
    if (!scenes) {
      setClipResult(stored);
      return;
    }
    const inProject = new Set(scenes.map((scene) => scene.id));
    const failed = stored.failed
      .filter((item) => inProject.has(item.sceneId))
      .map((item) => bulkFailureFor(scenes, item.sceneId, item.error));
    if (failed.length === 0) {
      clearBulkRun("clips", projectId);
      return;
    }
    setClipResult({ ...stored, failed });
    // Load the saved failure list once for this project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  function sceneLabel(sceneId: string): string {
    return blueprint?.scenes.find((s) => s.id === sceneId)?.title ?? "";
  }

  function announceClip(sceneId: string, source: MediaSource): void {
    const title = sceneLabel(sceneId);
    const what = source === "stock" ? "Stock video clip" : "Video clip generated";
    setNotice({
      text: title
        ? `${what} for "${title}" and saved with this project.`
        : `${what} and saved with this project.`,
      undo: false,
    });
  }

  async function refreshClips(): Promise<void> {
    setClipsError("");
    try {
      const res = await fetch(`/api/projects/${projectId}/clips`);
      const data = (await res.json().catch(() => ({}))) as {
        clips?: SceneClip[];
        jobs?: ClipJob[];
        videoProvider?: ClipProviderInfo;
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.clips)) {
        setClipsError(data.error || "Could not load the storyboard clips. Please try again.");
        return;
      }
      if (alive.current) setClips(data.clips);
      if (data.videoProvider) setClipProvider(data.videoProvider);
      // After a refresh, keep polling any clip job that is still running.
      for (const job of data.jobs ?? []) {
        if (job && isActiveJob(job)) void resumeJob(job);
      }
    } catch {
      setClipsError("Network error. Could not load the storyboard clips.");
    }
  }

  async function waitForJob(jobId: string): Promise<ClipJobWait> {
    let failures = 0;
    for (;;) {
      await sleep(CLIP_JOB_POLL_MS);
      if (!alive.current) return { ok: false, error: "" };
      let res: Response;
      try {
        res = await fetch(`/api/projects/${projectId}/clips/jobs/${encodeURIComponent(jobId)}`);
      } catch {
        failures += 1;
        if (failures >= MAX_POLL_NETWORK_FAILURES) {
          return { ok: false, error: "Network error. Could not check the clip. Reload the page to check it again." };
        }
        continue;
      }
      failures = 0;
      const data = (await res.json().catch(() => ({}))) as {
        job?: ClipJob;
        clips?: SceneClip[];
        videoProvider?: ClipProviderInfo;
        error?: string;
      };
      if (data.videoProvider) setClipProvider(data.videoProvider);
      if (!res.ok || !data.job) {
        return { ok: false, error: data.error || "Could not check the clip. Please try again." };
      }
      const job = data.job;
      if (job.status === "succeeded") {
        if (Array.isArray(data.clips)) {
          if (alive.current) {
            setClips(data.clips);
            setClipsError("");
          }
        } else {
          await refreshClips();
        }
        notifyUsageChanged();
        return { ok: true };
      }
      if (job.status === "failed") {
        // A failed job gives its reserved clip usage back.
        notifyUsageChanged();
        return { ok: false, error: job.error || "Could not generate the clip. Please try again." };
      }
    }
  }

  async function resumeJob(job: ClipJob): Promise<void> {
    if (pollingJobs.current.has(job.id)) return;
    pollingJobs.current.add(job.id);
    setBusy({ type: "clip", sceneId: job.sceneId });
    try {
      const result = await waitForJob(job.id);
      if (!alive.current) return;
      if (result.ok) announceClip(job.sceneId, "ai");
      else if (result.error) setGenError(result.error);
    } finally {
      pollingJobs.current.delete(job.id);
      if (pollingJobs.current.size === 0) setBusy(null);
    }
  }

  /**
   * Starts a clip on the server. A stock clip comes back with the clip, and an
   * AI clip comes back with a job to poll. Returns the error text on failure.
   */
  async function requestClip(
    sceneId: string,
    source: MediaSource,
    quality: ClipQuality,
  ): Promise<ClipRequestResult> {
    try {
      const res = await fetch(`/api/projects/${projectId}/clips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId, source, quality: source === "ai" ? quality : undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        clip?: SceneClip;
        clips?: SceneClip[];
        job?: ClipJob;
        videoProvider?: ClipProviderInfo;
        error?: string;
      };
      // A clip job or stock clip reserves usage as soon as the server accepts it.
      notifyUsageChanged();
      if (data.videoProvider) setClipProvider(data.videoProvider);
      if (Array.isArray(data.clips)) {
        setClips(data.clips);
        setClipsError("");
      }
      if (res.ok && data.clip) return { ok: true, clip: data.clip, clips: data.clips };
      if (res.ok && data.job) return { ok: true, job: data.job, clips: data.clips };
      return { ok: false, error: data.error || "Could not generate the clip. Please try again." };
    } catch {
      return { ok: false, error: "Network error. Could not reach the server. Check your connection and try again." };
    }
  }

  async function generateClip(
    sceneId: string,
    source: MediaSource = "ai",
    quality: ClipQuality = DEFAULT_CLIP_QUALITY,
  ): Promise<boolean> {
    if (busy !== null) return false;
    setGenError("");
    setNotice(null);
    setBusy({ type: "clip", sceneId });
    try {
      // Finish pending autosaves first so the clip uses the latest video prompt and continuity locks.
      await flushPendingSaves();
      const result = await requestClip(sceneId, source, quality);
      if (!result.ok) {
        setGenError(result.error);
        return false;
      }
      if (result.clip) {
        // Stock videos are found synchronously and come back with the clip.
        if (!Array.isArray(result.clips)) {
          const saved = result.clip;
          setClips((prev) => [saved, ...(prev ?? []).filter((clip) => clip.sceneId !== sceneId)]);
        }
        announceClip(sceneId, source);
        return true;
      }
      const job = result.job;
      if (!job) {
        setGenError("Could not generate the clip. Please try again.");
        return false;
      }
      if (pollingJobs.current.has(job.id)) return false;
      pollingJobs.current.add(job.id);
      try {
        const result = await waitForJob(job.id);
        if (result.ok) {
          announceClip(sceneId, source);
          return true;
        }
        if (alive.current && result.error) setGenError(result.error);
        return false;
      } finally {
        pollingJobs.current.delete(job.id);
      }
    } finally {
      if (pollingJobs.current.size === 0) setBusy(null);
    }
  }

  /** Ask the current run to stop after the clip job that is already running. */
  function stopClips(): void {
    stopRequested.current = true;
    setClipProgress((prev) => (prev ? { ...prev, stopping: true } : prev));
  }

  async function runClips(sceneIds: string[], quality: ClipQuality, retry: boolean): Promise<void> {
    if (busy !== null || sceneIds.length === 0) return;
    setGenError("");
    setNotice(null);
    setClipResult(null);
    clearBulkRun("clips", projectId);
    stopRequested.current = false;
    retryQuality.current = quality;
    const planned = sceneIds.length;
    const failed: BulkFailure[] = [];
    let done = 0;
    let made = 0;
    // Mark the run as busy before the save flush so no other action can start.
    setBusy({ type: "bulk-clips", sceneId: sceneIds[0] });
    setClipProgress({ done: 0, total: planned, stopping: false });
    try {
      // Finish pending autosaves first so each clip uses the latest video prompt and continuity locks.
      await flushPendingSaves();
      for (let i = 0; i < planned; i++) {
        if (stopRequested.current) break;
        const sceneId = sceneIds[i];
        setBusy({ type: "bulk-clips", sceneId });
        setClipProgress({ done, total: planned, stopping: stopRequested.current });

        // One failed clip does not stop the run. Keep its error for the retry list.
        const result = await requestClip(sceneId, "ai", quality);
        const job = result.ok ? result.job : undefined;
        let error = "";
        if (!result.ok) {
          error = result.error;
        } else if (!job) {
          error = "Could not generate the clip. Please try again.";
        } else if (pollingJobs.current.has(job.id)) {
          error = "Another clip is still being generated. Wait for it to finish, then try again.";
        } else {
          pollingJobs.current.add(job.id);
          let waited: ClipJobWait;
          try {
            waited = await waitForJob(job.id);
          } finally {
            pollingJobs.current.delete(job.id);
          }
          if (!alive.current) return;
          if (waited.ok) made += 1;
          else error = waited.error || "Could not generate the clip. Please try again.";
        }
        if (error) failed.push(bulkFailureFor(blueprint?.scenes, sceneId, error));
        done = i + 1;
        setClipProgress({ done, total: planned, stopping: stopRequested.current });
      }
      const stopped = stopRequested.current && done < planned;
      const outcome: BulkResult = { planned, made, failed, stopped, retry };
      setClipResult(outcome);
      saveBulkRun("clips", projectId, outcome, quality);
      // With failed items, the failure banner shows the summary and the Retry button.
      if (failed.length === 0) {
        if (stopped) {
          setNotice({
            text:
              made === 0
                ? "Stopped before the first clip. No clips were generated."
                : `Stopped after ${made} of ${planned} video clips. ${made} ${made === 1 ? "was" : "were"} saved with this project.`,
            undo: false,
          });
        } else {
          setNotice({
            text: `${made} video ${made === 1 ? "clip was" : "clips were"} generated and saved with this project.`,
            undo: false,
          });
        }
      }
    } finally {
      if (pollingJobs.current.size === 0) setBusy(null);
      setClipProgress(null);
      stopRequested.current = false;
    }
  }

  async function generateAllClips(sceneIds: string[], quality: ClipQuality = DEFAULT_CLIP_QUALITY): Promise<void> {
    if (busy !== null || sceneIds.length === 0) return;
    await runClips(sceneIds, quality, false);
  }

  /** Retry only the clips that failed during the last run, at the same quality. */
  async function retryFailedClips(): Promise<void> {
    if (busy !== null || !blueprint) return;
    const inProject = new Set(blueprint.scenes.map((scene) => scene.id));
    const sceneIds = (clipResult?.failed ?? []).map((item) => item.sceneId).filter((id) => inProject.has(id));
    if (sceneIds.length === 0) {
      setClipResult(null);
      clearBulkRun("clips", projectId);
      return;
    }
    await runClips(sceneIds, retryQuality.current, true);
  }

  function dismissClipResult(): void {
    setClipResult(null);
    clearBulkRun("clips", projectId);
  }

  return {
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
  };
}
