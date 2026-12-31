/**
 * Saves an in-progress bulk key frame run in the browser, so a page refresh
 * resumes the scenes that are still pending instead of losing the run.
 */

export type FrameRunMode = "missing" | "all" | "retry";

export interface StoredFrameFailure {
  sceneId: string;
  error: string;
}

export interface StoredFrameRun {
  /** Scenes that have not finished yet, in run order. The first one may have been in flight. */
  sceneIds: string[];
  mode: FrameRunMode;
  /** ISO time when the run or resume started. */
  startedAt: string;
  /** Scenes that already failed in this run, so a refresh keeps them for Retry. */
  failed: StoredFrameFailure[];
}

const PREFIX = "promptforge:frame-run:";
/** A run older than this is not resumed, so a stale tab does not spend units later. */
export const FRAME_RUN_RESUME_WINDOW_MS = 10 * 60 * 1000;

function key(projectId: string): string {
  return `${PREFIX}${projectId}`;
}

export function parseStoredFrameRun(raw: string | null): StoredFrameRun | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object") return null;
    const data = value as Record<string, unknown>;
    const mode: FrameRunMode =
      data.mode === "missing" || data.mode === "retry" ? data.mode : "all";
    const startedAt = typeof data.startedAt === "string" ? data.startedAt : "";
    if (!Array.isArray(data.sceneIds) || !startedAt || !Number.isFinite(new Date(startedAt).getTime())) return null;
    const sceneIds = data.sceneIds.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (sceneIds.length === 0) return null;
    const failed: StoredFrameFailure[] = Array.isArray(data.failed)
      ? data.failed.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const row = item as Record<string, unknown>;
          if (typeof row.sceneId !== "string" || !row.sceneId) return [];
          return [{ sceneId: row.sceneId, error: typeof row.error === "string" ? row.error : "" }];
        })
      : [];
    return { sceneIds, mode, startedAt, failed };
  } catch {
    return null;
  }
}

/** Returns the stored run when it is still fresh enough to resume. */
export function resumeFrameRunPlan(run: StoredFrameRun | null, nowMs: number = Date.now()): StoredFrameRun | null {
  if (!run || run.sceneIds.length === 0) return null;
  const startedMs = new Date(run.startedAt).getTime();
  if (!Number.isFinite(startedMs) || nowMs - startedMs > FRAME_RUN_RESUME_WINDOW_MS) return null;
  return run;
}

export function loadFrameRun(projectId: string): StoredFrameRun | null {
  if (typeof window === "undefined") return null;
  try {
    return parseStoredFrameRun(window.localStorage.getItem(key(projectId)));
  } catch {
    return null;
  }
}

export function saveFrameRun(projectId: string, run: StoredFrameRun): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key(projectId), JSON.stringify(run));
  } catch {
    // Browser storage is optional. The run still works without it.
  }
}

export function clearFrameRun(projectId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key(projectId));
  } catch {
    // Ignore storage errors.
  }
}
