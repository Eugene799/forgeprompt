import type { Project, Scene, SceneClip, SceneFrame } from "@/lib/types";
import { buildMediaZip, type ExportMediaFile, type ExportPackMedia } from "@/lib/export";

/** Starts a browser download of one file from content already in memory. */
export function downloadFile(filename: string, content: string | Uint8Array<ArrayBuffer>, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** File-name friendly project name. */
export function projectSlug(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "promptforge-project"
  );
}

/** Loads the bytes of one saved key frame or clip. Returns null when it is missing or cannot be read. */
async function fetchMediaFile(url: string): Promise<ExportMediaFile | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0) return null;
    const mimeType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    return { bytes, mimeType };
  } catch {
    return null;
  }
}

/**
 * Loads saved storyboard media for the given scenes, one scene at a time.
 * kind picks frames, clips, or both. A scene without that media is skipped.
 * A saved file that cannot be read is skipped and counted, so the rest still downloads.
 */
export async function loadSavedMedia(
  scenes: Scene[],
  frames: SceneFrame[] | null,
  clips: SceneClip[] | null,
  kind: "frames" | "clips" | "both" = "both",
): Promise<{ media: ExportPackMedia; missing: number }> {
  const wantFrames = kind !== "clips";
  const wantClips = kind !== "frames";
  const frameByScene = new Map((wantFrames ? (frames ?? []) : []).map((frame) => [frame.sceneId, frame]));
  const clipByScene = new Map((wantClips ? (clips ?? []) : []).map((clip) => [clip.sceneId, clip]));
  const media: ExportPackMedia = {};
  if (wantFrames) media.frames = {};
  if (wantClips) media.clips = {};
  let missing = 0;
  for (const scene of scenes) {
    const frame = frameByScene.get(scene.id);
    if (frame) {
      const file = await fetchMediaFile(frame.url);
      if (file) media.frames![scene.id] = file;
      else missing += 1;
    }
    const clip = clipByScene.get(scene.id);
    if (clip) {
      const file = await fetchMediaFile(clip.url);
      if (file) media.clips![scene.id] = file;
      else missing += 1;
    }
  }
  return { media, missing };
}

/**
 * Downloads all saved key frames or all saved clips of a project as one ZIP file.
 * Returns how many files were packed and how many saved files could not be loaded.
 */
export async function downloadMediaZip(
  project: Project,
  kind: "frames" | "clips",
  frames: SceneFrame[] | null,
  clips: SceneClip[] | null,
): Promise<{ saved: number; missing: number }> {
  const scenes = project.blueprint?.scenes ?? [];
  const { media, missing } = await loadSavedMedia(scenes, frames, clips, kind);
  const saved = Object.keys(media[kind] ?? {}).length;
  if (saved === 0) return { saved, missing };
  const base = projectSlug(project.title || project.blueprint?.title || "");
  downloadFile(`${base}-${kind}.zip`, buildMediaZip(project, kind, media), "application/zip");
  return { saved, missing };
}
