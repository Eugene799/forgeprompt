import { createSupabaseServerClient } from "./supabase/server";
import type { Blueprint, SceneFrame } from "./types";

/**
 * Storyboard frames: one key image per scene.
 *
 * Row data lives in public.project_frames. Image bytes live in the private
 * Supabase Storage bucket "storyboard-frames" under
 * <user id>/<project id>/<frame id>.<ext>. Row-level security and Storage
 * policies limit every call to the signed-in owner.
 *
 * The project_frames rows are the source of truth for which images are in use.
 * Stored objects that no row points at are removed, so a replaced frame never
 * leaves an orphan image and another scene's image is never touched.
 */

export const FRAME_BUCKET = "storyboard-frames";

const FRAME_COLUMNS =
  "id, project_id, user_id, scene_id, storage_path, prompt, aspect_ratio, model, mime_type, credit, created_at";

export interface FrameRow {
  id: string;
  project_id: string;
  user_id: string;
  scene_id: string;
  storage_path: string;
  prompt: string;
  aspect_ratio: string;
  model: string;
  mime_type: string;
  credit: string;
  created_at: string;
}

function fail(action: string, error: { message?: string; code?: string } | null): never {
  throw new Error(`${action} failed${error?.code ? ` (${error.code})` : ""}: ${error?.message ?? "unknown error"}`);
}

/** Same-origin URL that streams one frame image for its signed-in owner. */
export function frameImageUrl(projectId: string, frameId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/frames/${encodeURIComponent(frameId)}/image`;
}

function rowToFrame(row: FrameRow): SceneFrame {
  return {
    id: row.id,
    sceneId: row.scene_id,
    url: frameImageUrl(row.project_id, row.id),
    prompt: row.prompt,
    aspectRatio: row.aspect_ratio,
    model: row.model,
    credit: row.credit ?? "",
    createdAt: row.created_at,
  };
}

export async function listFrames(userId: string, projectId: string): Promise<SceneFrame[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_frames")
    .select(FRAME_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) fail("List frames", error);
  return ((data ?? []) as FrameRow[]).map(rowToFrame);
}

export async function getFrameRow(userId: string, projectId: string, frameId: string): Promise<FrameRow | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_frames")
    .select(FRAME_COLUMNS)
    .eq("id", frameId)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) fail("Load frame", error);
  return data ? (data as FrameRow) : null;
}

/** Loads the current key frame of one scene, if it has one. */
export async function getFrameRowForScene(
  userId: string,
  projectId: string,
  sceneId: string,
): Promise<FrameRow | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_frames")
    .select(FRAME_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .eq("scene_id", sceneId)
    .maybeSingle();
  if (error) fail("Load scene frame", error);
  return data ? (data as FrameRow) : null;
}

function extensionFor(mimeType: string): string {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpg";
}

export interface SaveFrameInput {
  id: string;
  sceneId: string;
  bytes: Uint8Array;
  mimeType: string;
  prompt: string;
  aspectRatio: string;
  model: string;
  credit?: string;
}

/**
 * Saves one frame image in Supabase Storage and points the scene at it.
 * A scene keeps one frame: a new generation replaces the old row and removes
 * the old stored image. A new frame id gives the image a fresh URL, so the
 * browser never shows a stale picture.
 */
export async function saveFrame(userId: string, projectId: string, input: SaveFrameInput): Promise<SceneFrame> {
  const supabase = await createSupabaseServerClient();
  const path = `${userId}/${projectId}/${input.id}.${extensionFor(input.mimeType)}`;

  const { error: uploadError } = await supabase.storage
    .from(FRAME_BUCKET)
    .upload(path, input.bytes, { contentType: input.mimeType, upsert: false, cacheControl: "3600" });
  if (uploadError) fail("Upload frame image", uploadError);

  const { data, error } = await supabase
    .from("project_frames")
    .upsert(
      {
        id: input.id,
        project_id: projectId,
        user_id: userId,
        scene_id: input.sceneId,
        storage_path: path,
        prompt: input.prompt.slice(0, 8000),
        aspect_ratio: input.aspectRatio,
        model: input.model.slice(0, 120),
        mime_type: input.mimeType,
        credit: (input.credit ?? "").slice(0, 300),
      },
      { onConflict: "project_id,scene_id" },
    )
    .select(FRAME_COLUMNS)
    .single();
  if (error || !data) {
    const { error: removeError } = await supabase.storage.from(FRAME_BUCKET).remove([path]);
    if (removeError) console.warn("Clean up new frame image failed", removeError.message);
    fail("Save frame", error);
  }

  // The row now points at the new image. Remove this scene's old image and any other
  // stored object that no frame row references; images of other scenes stay in place.
  await removeUnreferencedFrameObjects(userId, projectId);
  return rowToFrame(data as FrameRow);
}

/** Downloads one frame image from Storage. Returns null when the object is missing. */
export async function downloadFrameImage(path: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.storage.from(FRAME_BUCKET).download(path);
  if (error || !data) {
    if (error) console.warn("Download frame image failed", error.message);
    return null;
  }
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.byteLength === 0) return null;
  const type = (data.type || "").toLowerCase();
  const mimeType = type === "image/png" || type === "image/webp" || type === "image/jpeg" ? type : "image/jpeg";
  return { bytes, mimeType };
}

/** Removes stored frame images (best effort). */
export async function removeFrameObjects(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.storage.from(FRAME_BUCKET).remove(paths);
  if (error) console.warn("Remove frame images failed", error.message);
}

/**
 * Removes stored frame images of a project that no project_frames row points at.
 * Also used after a project is deleted: its frame rows are gone, so every stored
 * image in the project folder is removed.
 */
export async function removeUnreferencedFrameObjects(userId: string, projectId: string): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_frames")
    .select("storage_path")
    .eq("project_id", projectId)
    .eq("user_id", userId);
  if (error) {
    console.warn("List referenced frame images failed", error.message);
    return;
  }
  const referenced = new Set(
    ((data ?? []) as { storage_path: string }[]).map((row) => row.storage_path).filter(Boolean),
  );
  const prefix = `${userId}/${projectId}`;
  const { data: objects, error: listError } = await supabase.storage.from(FRAME_BUCKET).list(prefix, { limit: 1000 });
  if (listError) {
    console.warn("List frame images failed", listError.message);
    return;
  }
  const unreferenced = ((objects ?? []) as { name: string }[])
    .map((object) => `${prefix}/${object.name}`)
    .filter((path) => !referenced.has(path));
  if (unreferenced.length > 0) await removeFrameObjects(unreferenced);
}

/** Deletes frames (and their stored images) for scenes that are no longer in the blueprint. */
export async function pruneFramesNotInScenes(userId: string, projectId: string, sceneIds: string[]): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_frames")
    .select("id, scene_id, storage_path")
    .eq("project_id", projectId)
    .eq("user_id", userId);
  if (error) throw new Error(`List frames for cleanup failed: ${error.message}`);
  const keep = new Set(sceneIds);
  const stale = ((data ?? []) as { id: string; scene_id: string; storage_path: string }[]).filter(
    (row) => !keep.has(row.scene_id),
  );
  if (stale.length === 0) return;
  const { error: deleteError } = await supabase
    .from("project_frames")
    .delete()
    .eq("user_id", userId)
    .in(
      "id",
      stale.map((row) => row.id),
    );
  if (deleteError) throw new Error(`Delete stale frames failed: ${deleteError.message}`);
  await removeFrameObjects(stale.map((row) => row.storage_path).filter(Boolean));
}

/** Best-effort scene frame cleanup for routes that save a blueprint. Never fails the save. */
export async function pruneSceneFramesBestEffort(
  userId: string,
  projectId: string,
  blueprint: Blueprint | null,
): Promise<void> {
  if (!blueprint) return;
  try {
    await pruneFramesNotInScenes(
      userId,
      projectId,
      blueprint.scenes.map((scene) => scene.id),
    );
  } catch (err) {
    // The project is saved. A hidden frame is cleaned up on the next save or project delete.
    console.warn("Prune scene frames failed", err);
  }
}
