import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "./supabase/server";
import type { SceneClip } from "./types";

/**
 * Storyboard clips: one generated video per scene, made from that scene's key frame.
 *
 * Row data lives in public.project_clips. Video bytes live in the private
 * Supabase Storage bucket "storyboard-clips" under
 * <user id>/<project id>/<clip id>.<ext>. Row-level security and Storage
 * policies limit every call to the signed-in owner.
 *
 * The project_clips rows are the source of truth for which clips are in use.
 * Stored objects that no row points at are removed, so a replaced clip never
 * leaves an orphan video and another scene's clip is never touched.
 */

export const CLIP_BUCKET = "storyboard-clips";

const CLIP_COLUMNS =
  "id, project_id, user_id, scene_id, storage_path, prompt, aspect_ratio, duration_sec, resolution, model, mime_type, frame_id, credit, created_at";

export interface ClipRow {
  id: string;
  project_id: string;
  user_id: string;
  scene_id: string;
  storage_path: string;
  prompt: string;
  aspect_ratio: string;
  duration_sec: number;
  resolution: string;
  model: string;
  mime_type: string;
  frame_id: string;
  credit: string;
  created_at: string;
}

function fail(action: string, error: { message?: string; code?: string } | null): never {
  throw new Error(`${action} failed${error?.code ? ` (${error.code})` : ""}: ${error?.message ?? "unknown error"}`);
}

/** Same-origin URL that streams one clip video for its signed-in owner. */
export function clipVideoUrl(projectId: string, clipId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/clips/${encodeURIComponent(clipId)}/video`;
}

function rowToClip(row: ClipRow): SceneClip {
  return {
    id: row.id,
    sceneId: row.scene_id,
    url: clipVideoUrl(row.project_id, row.id),
    prompt: row.prompt,
    aspectRatio: row.aspect_ratio,
    durationSec: row.duration_sec,
    resolution: row.resolution,
    model: row.model,
    frameId: row.frame_id,
    credit: row.credit ?? "",
    createdAt: row.created_at,
  };
}

export async function listClips(userId: string, projectId: string, client?: SupabaseClient): Promise<SceneClip[]> {
  const supabase = client ?? (await createSupabaseServerClient());
  const { data, error } = await supabase
    .from("project_clips")
    .select(CLIP_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) fail("List clips", error);
  return ((data ?? []) as ClipRow[]).map(rowToClip);
}

export async function getClipRow(userId: string, projectId: string, clipId: string): Promise<ClipRow | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_clips")
    .select(CLIP_COLUMNS)
    .eq("id", clipId)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) fail("Load clip", error);
  return data ? (data as ClipRow) : null;
}

function extensionFor(mimeType: string): string {
  return mimeType === "video/webm" ? "webm" : "mp4";
}

export interface SaveClipInput {
  id: string;
  sceneId: string;
  frameId: string;
  bytes: Uint8Array;
  mimeType: string;
  prompt: string;
  aspectRatio: string;
  durationSec: number;
  resolution: string;
  model: string;
  credit?: string;
}

/**
 * Saves one clip video in Supabase Storage and points the scene at it.
 * A scene keeps one clip: a new generation replaces the old row and removes
 * the old stored video. A new clip id gives the video a fresh URL, so the
 * browser never shows a stale clip.
 */
export async function saveClip(
  userId: string,
  projectId: string,
  input: SaveClipInput,
  client?: SupabaseClient,
): Promise<SceneClip> {
  const supabase = client ?? (await createSupabaseServerClient());
  const path = `${userId}/${projectId}/${input.id}.${extensionFor(input.mimeType)}`;

  const { error: uploadError } = await supabase.storage
    .from(CLIP_BUCKET)
    .upload(path, input.bytes, { contentType: input.mimeType, upsert: false, cacheControl: "3600" });
  if (uploadError) fail("Upload clip video", uploadError);

  const { data, error } = await supabase
    .from("project_clips")
    .upsert(
      {
        id: input.id,
        project_id: projectId,
        user_id: userId,
        scene_id: input.sceneId,
        storage_path: path,
        prompt: input.prompt.slice(0, 8000),
        aspect_ratio: input.aspectRatio,
        duration_sec: input.durationSec,
        resolution: input.resolution.slice(0, 20),
        model: input.model.slice(0, 120),
        mime_type: input.mimeType,
        frame_id: input.frameId,
        credit: (input.credit ?? "").slice(0, 300),
      },
      { onConflict: "project_id,scene_id" },
    )
    .select(CLIP_COLUMNS)
    .single();
  if (error || !data) {
    const { error: removeError } = await supabase.storage.from(CLIP_BUCKET).remove([path]);
    if (removeError) console.warn("Clean up new clip video failed", removeError.message);
    fail("Save clip", error);
  }

  await removeUnreferencedClipObjects(userId, projectId, supabase);
  return rowToClip(data as ClipRow);
}

/** Downloads one clip video from Storage. Returns null when the object is missing. */
export async function downloadClipVideo(path: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.storage.from(CLIP_BUCKET).download(path);
  if (error || !data) {
    if (error) console.warn("Download clip video failed", error.message);
    return null;
  }
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.byteLength === 0) return null;
  const type = (data.type || "").toLowerCase();
  const mimeType = type === "video/webm" ? "video/webm" : "video/mp4";
  return { bytes, mimeType };
}

/** Removes stored clip videos (best effort). */
export async function removeClipObjects(paths: string[], client?: SupabaseClient): Promise<void> {
  if (paths.length === 0) return;
  const supabase = client ?? (await createSupabaseServerClient());
  const { error } = await supabase.storage.from(CLIP_BUCKET).remove(paths);
  if (error) console.warn("Remove clip videos failed", error.message);
}

/**
 * Removes stored clip videos of a project that no project_clips row points at.
 * Also used after a project is deleted: its clip rows are gone, so every stored
 * video in the project folder is removed.
 */
export async function removeUnreferencedClipObjects(
  userId: string,
  projectId: string,
  client?: SupabaseClient,
): Promise<void> {
  const supabase = client ?? (await createSupabaseServerClient());
  const { data, error } = await supabase
    .from("project_clips")
    .select("storage_path")
    .eq("project_id", projectId)
    .eq("user_id", userId);
  if (error) {
    console.warn("List referenced clip videos failed", error.message);
    return;
  }
  const referenced = new Set(
    ((data ?? []) as { storage_path: string }[]).map((row) => row.storage_path).filter(Boolean),
  );
  const prefix = `${userId}/${projectId}`;
  const { data: objects, error: listError } = await supabase.storage.from(CLIP_BUCKET).list(prefix, { limit: 1000 });
  if (listError) {
    console.warn("List clip videos failed", listError.message);
    return;
  }
  const unreferenced = ((objects ?? []) as { name: string }[])
    .map((object) => `${prefix}/${object.name}`)
    .filter((path) => !referenced.has(path));
  if (unreferenced.length > 0) await removeClipObjects(unreferenced, supabase);
}

/** Deletes clips (and their stored videos) for scenes that are no longer in the blueprint. */
export async function pruneClipsNotInScenes(userId: string, projectId: string, sceneIds: string[]): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_clips")
    .select("id, scene_id, storage_path")
    .eq("project_id", projectId)
    .eq("user_id", userId);
  if (error) throw new Error(`List clips for cleanup failed: ${error.message}`);
  const keep = new Set(sceneIds);
  const stale = ((data ?? []) as { id: string; scene_id: string; storage_path: string }[]).filter(
    (row) => !keep.has(row.scene_id),
  );
  if (stale.length === 0) return;
  const { error: deleteError } = await supabase
    .from("project_clips")
    .delete()
    .eq("user_id", userId)
    .in(
      "id",
      stale.map((row) => row.id),
    );
  if (deleteError) throw new Error(`Delete stale clips failed: ${deleteError.message}`);
  await removeClipObjects(stale.map((row) => row.storage_path).filter(Boolean));
}

/** Best-effort scene clip cleanup for routes that save a blueprint. Never fails the save. */
export async function pruneSceneClipsBestEffort(
  userId: string,
  projectId: string,
  blueprint: { scenes: { id: string }[] } | null,
): Promise<void> {
  if (!blueprint) return;
  try {
    await pruneClipsNotInScenes(
      userId,
      projectId,
      blueprint.scenes.map((scene) => scene.id),
    );
  } catch (err) {
    // The project is saved. A hidden clip is cleaned up on the next save or project delete.
    console.warn("Prune scene clips failed", err);
  }
}
