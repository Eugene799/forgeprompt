import type { BulkFailure, BulkResult } from "./bulk-plan.ts";
import { isClipQuality, type ClipQuality } from "./clip-quality.ts";

/**
 * Keeps the failed-items list of the last Generate all run in the browser,
 * so a page refresh shows the same failure banner and Retry button.
 * This module is client-safe, so the parser is shared with the unit tests.
 */

export type BulkKind = "frames" | "clips";

export interface StoredBulkRun extends BulkResult {
  /** Clip quality of the run, so Retry keeps it after a refresh. */
  quality?: ClipQuality;
}

function storageKey(kind: BulkKind, projectId: string): string {
  return `promptforge:bulk-failures:${kind}:${projectId}`;
}

function safeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function parseFailure(value: unknown): BulkFailure | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.sceneId !== "string" || !item.sceneId) return null;
  if (typeof item.error !== "string" || !item.error) return null;
  return {
    sceneId: item.sceneId,
    sceneNumber: safeCount(item.sceneNumber),
    title: typeof item.title === "string" ? item.title : "",
    error: item.error,
  };
}

/** Reads a saved run. Returns null when the data is missing, broken, or has no failures. */
export function parseStoredBulkRun(raw: string | null): StoredBulkRun | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.failed)) return null;
  const failed = obj.failed.map(parseFailure).filter((item): item is BulkFailure => item !== null);
  if (failed.length === 0) return null;
  const planned = safeCount(obj.planned);
  const made = Math.min(planned, safeCount(obj.made));
  return {
    planned,
    made,
    failed,
    stopped: obj.stopped === true,
    retry: obj.retry === true,
    quality: isClipQuality(obj.quality) ? obj.quality : undefined,
  };
}

export function loadBulkRun(kind: BulkKind, projectId: string): StoredBulkRun | null {
  if (typeof window === "undefined") return null;
  try {
    return parseStoredBulkRun(window.localStorage.getItem(storageKey(kind, projectId)));
  } catch {
    return null;
  }
}

/** Saves the run when it has failed items. A run with no failures clears the saved list. */
export function saveBulkRun(
  kind: BulkKind,
  projectId: string,
  result: BulkResult,
  quality?: ClipQuality,
): void {
  if (result.failed.length === 0) {
    clearBulkRun(kind, projectId);
    return;
  }
  if (typeof window === "undefined") return;
  const stored: StoredBulkRun = quality ? { ...result, quality } : result;
  try {
    window.localStorage.setItem(storageKey(kind, projectId), JSON.stringify(stored));
  } catch {
    // Storage may be full or blocked. The banner still shows for this page load.
  }
}

export function clearBulkRun(kind: BulkKind, projectId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(storageKey(kind, projectId));
  } catch {
    // Storage may be blocked. Nothing else to clear.
  }
}
