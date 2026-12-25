"use client";

import { useEffect } from "react";
import { formatVersionTime } from "@/lib/format";
import type { VersionKind } from "@/lib/types";
import type { HistoryPanelProps } from "./types";

const KIND_LABEL: Record<VersionKind, string> = {
  initial: "Initial version",
  manual: "Checkpoint",
  before_rewrite: "Before rewrite",
  before_restore: "Before restore",
  before_undo: "Before undo",
};

export default function HistoryPanel({
  versions,
  versionsError,
  canUndo,
  refreshVersions,
  restoreVersion,
  undoVersion,
  busy,
}: HistoryPanelProps) {
  useEffect(() => {
    void refreshVersions();
    // Load the list each time this tab opens. The project id does not change on this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const restoring = busy?.type === "restore" ? busy : null;
  const undoBusy = restoring !== null && restoring.versionId === null;
  const loading = versions === null && !versionsError;

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Version history</h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
              PromptForge saves a version before every rewrite and at checkpoints while you edit. A version holds the
              title, settings, and blueprint. Restore puts an old version back. The current state is saved first, so you
              can undo a restore, and Undo last change walks back through your history.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void undoVersion()}
              disabled={busy !== null || !canUndo}
              className="btn btn-ghost btn-sm"
              title="Restore the newest saved version that differs from the current project"
            >
              {undoBusy ? "Undoing…" : "↶ Undo last change"}
            </button>
            <button
              type="button"
              onClick={() => void refreshVersions()}
              disabled={busy !== null}
              className="btn btn-ghost btn-sm"
            >
              ↻ Refresh
            </button>
          </div>
        </div>
      </div>

      {versionsError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          <span>{versionsError}</span>
          <button
            type="button"
            onClick={() => void refreshVersions()}
            disabled={busy !== null}
            className="btn btn-ghost btn-sm"
          >
            Try again
          </button>
        </div>
      )}

      {loading && <p className="text-sm text-slate-400">Loading version history…</p>}

      {!loading && versions && versions.length === 0 && !versionsError && (
        <div className="card px-5 py-10 text-center text-sm text-slate-400">
          No saved versions yet. A version is saved before each rewrite and at checkpoints while you edit.
        </div>
      )}

      {versions && versions.length > 0 && (
        <div className="card divide-y divide-line">
          {versions.map((v) => {
            const isRestoring = restoring !== null && restoring.versionId === v.id;
            return (
              <div
                key={v.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="chip">{KIND_LABEL[v.kind] ?? "Version"}</span>
                    <span className="font-mono text-[11px] text-slate-500">{formatVersionTime(v.createdAt)}</span>
                  </div>
                  <div className="mt-1.5 text-sm font-semibold break-words text-white">{v.title}</div>
                  {v.label && <div className="mt-0.5 text-xs break-words text-slate-400">{v.label}</div>}
                  {v.logline && (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-500 italic">
                      &ldquo;{v.logline}&rdquo;
                    </p>
                  )}
                  <div className="mt-1.5 text-[11px] text-slate-500">
                    {v.sceneCount} {v.sceneCount === 1 ? "scene" : "scenes"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void restoreVersion(v.id)}
                  disabled={busy !== null}
                  className="btn btn-ghost btn-sm shrink-0 self-start"
                  title="Put this version (title, settings, and blueprint) back into the project"
                >
                  {isRestoring ? "Restoring…" : "↺ Restore this version"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
