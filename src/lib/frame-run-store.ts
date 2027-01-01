/**
 * Saves an in-progress bulk key frame run in the browser, so a page refresh
 * resumes the scenes that are still pending instead of losing the run.
 */

export interface StoredFrameFailure {
  sceneId: string;
  error: string;
}

export interface StoredFrameRun {
  /** Scenes that have not finished yet, in run order. The first one may have been in flight. */
  sceneIds: string[];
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
    return { sceneIds, startedAt, failed };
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

const LOCK_PREFIX = "promptforge:frame-run-lock:";
/** How long a fallback lock claim lasts when Web Locks are not available. */
const FRAME_RUN_LEASE_MS = 30_000;

interface LockClaim {
  token: string;
  expiresAt: number;
}

function lockName(projectId: string): string {
  return `${LOCK_PREFIX}${projectId}`;
}

function parseLockClaim(raw: string | null, nowMs: number): LockClaim | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object") return null;
    const data = value as Record<string, unknown>;
    if (typeof data.token !== "string" || typeof data.expiresAt !== "number") return null;
    if (!Number.isFinite(data.expiresAt) || data.expiresAt <= nowMs) return null;
    return { token: data.token, expiresAt: data.expiresAt };
  } catch {
    return null;
  }
}

function readLockClaim(projectId: string, nowMs: number): LockClaim | null {
  if (typeof window === "undefined") return null;
  try {
    return parseLockClaim(window.localStorage.getItem(lockName(projectId)), nowMs);
  } catch {
    return null;
  }
}

function lockToken(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function writeLockClaim(projectId: string, token: string): void {
  window.localStorage.setItem(lockName(projectId), JSON.stringify({ token, expiresAt: Date.now() + FRAME_RUN_LEASE_MS }));
}

async function withLeaseLock(projectId: string, task: () => Promise<void>): Promise<boolean> {
  const token = lockToken();
  if (readLockClaim(projectId, Date.now())) return false;
  try {
    writeLockClaim(projectId, token);
  } catch {
    // Without browser storage there is no cross-tab guard, but the run still starts.
    await task();
    return true;
  }
  // Another tab may have written its claim at the same moment. The last write wins.
  if (readLockClaim(projectId, Date.now())?.token !== token) return false;
  const renew = setInterval(() => {
    if (readLockClaim(projectId, Date.now())?.token !== token) return;
    try {
      writeLockClaim(projectId, token);
    } catch {
      // Ignore storage errors.
    }
  }, Math.floor(FRAME_RUN_LEASE_MS / 3));
  try {
    await task();
  } finally {
    clearInterval(renew);
    if (readLockClaim(projectId, Date.now())?.token === token) {
      try {
        window.localStorage.removeItem(lockName(projectId));
      } catch {
        // Ignore storage errors.
      }
    }
  }
  return true;
}

/**
 * Runs a bulk key frame task only when no other tab holds the lock for this
 * project. Returns false without running the task when another tab is busy.
 * The browser releases a Web Lock when the tab closes or reloads.
 */
export async function withFrameRunLock(projectId: string, task: () => Promise<void>): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    let ran = false;
    try {
      await navigator.locks.request(lockName(projectId), { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        ran = true;
        await task();
      });
      return ran;
    } catch (error) {
      // The task already ran and failed. Raise its error.
      if (ran) throw error;
      // The lock manager failed before the task started. Try the lease lock instead.
    }
  }
  return withLeaseLock(projectId, task);
}

/** Tells whether another tab is running a bulk key frame run for this project. */
export async function isFrameRunLocked(projectId: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    try {
      const state = await navigator.locks.query();
      const locks = [...(state.held ?? []), ...(state.pending ?? [])];
      return locks.some((lock) => lock.name === lockName(projectId));
    } catch {
      return false;
    }
  }
  return readLockClaim(projectId, Date.now()) !== null;
}
