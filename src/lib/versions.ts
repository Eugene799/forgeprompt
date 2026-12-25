import type { Blueprint, ProjectSettings, ProjectSnapshot, ProjectVersion, ProjectVersionSummary } from "./types";

function stableValue(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableValue(obj[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** True when two blueprints hold the same content, even if their JSON keys are in a different order. */
export function sameBlueprint(a: Blueprint | null | undefined, b: Blueprint | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return stableValue(a) === stableValue(b);
}

/** True when two project snapshots (title, settings, blueprint) hold the same content. */
export function sameSnapshot(
  a: Pick<ProjectSnapshot, "title" | "settings" | "blueprint"> | null | undefined,
  b: Pick<ProjectSnapshot, "title" | "settings" | "blueprint"> | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return stableValue(a) === stableValue(b);
}

/** Builds a project snapshot from a stored version (legacy rows may lack title or settings). */
export function versionSnapshot(version: ProjectVersion): ProjectSnapshot {
  return {
    title: version.title || "",
    settings: (version.settings ?? ({} as ProjectSettings)) as ProjectSettings,
    blueprint: version.blueprint,
  };
}

/**
 * Picks the version that Undo should restore: the newest saved snapshot that differs
 * from the current state. Snapshots that Undo itself saved are skipped, and so is any
 * version with the same state as one of them, so repeated undo steps walk back through
 * history instead of toggling between two states.
 */
export function undoTarget(
  versions: ProjectVersion[],
  current: Pick<ProjectSnapshot, "title" | "settings" | "blueprint">,
): ProjectVersion | null {
  const leftByUndo = versions
    .filter((version) => version.kind === "before_undo")
    .map((version) => versionSnapshot(version));
  for (const version of versions) {
    if (version.kind === "before_undo") continue;
    const snapshot = versionSnapshot(version);
    if (sameSnapshot(snapshot, current)) continue;
    if (leftByUndo.some((left) => sameSnapshot(left, snapshot))) continue;
    return version;
  }
  return null;
}

/** Short list item for the History tab. */
export function summarizeVersion(version: ProjectVersion): ProjectVersionSummary {
  const bp = version.blueprint;
  return {
    id: version.id,
    kind: version.kind,
    label: version.label,
    title: version.title || bp.title || "Untitled",
    logline: (bp.logline || "").slice(0, 180),
    sceneCount: Array.isArray(bp.scenes) ? bp.scenes.length : 0,
    createdAt: version.createdAt,
  };
}
