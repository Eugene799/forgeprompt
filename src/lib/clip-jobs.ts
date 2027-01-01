import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "./supabase/server";
import { saveClip } from "./clips";
import { generateVideoClip, VIDEO_PROVIDER_NAME, VideoProviderError } from "./video";
import type { VideoGenQuality } from "./videogen";
import { uid } from "./format";
import { refundUsage } from "./usage";
import { withProviderRetry } from "./provider-retry";
import type { ClipJob, ClipJobStatus } from "./types";

/**
 * Background clip generation jobs.
 *
 * Row data lives in public.clip_jobs and has the same owner-only row-level
 * security as project_clips. A job is created when the user asks for a clip,
 * then VideoGen runs after the HTTP response. The page polls the job row, so a
 * refresh or a slow provider never loses progress. When generation fails, the
 * job is marked failed and the reserved clip usage is refunded once.
 */

const JOB_COLUMNS = "id, project_id, user_id, scene_id, status, error, clip_id, created_at, updated_at";
const ACTIVE_STATUSES: ClipJobStatus[] = ["queued", "running"];

function envNumber(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : fallback;
}

/**
 * A job that has no update for this long is treated as lost (for example, a
 * server restart). It is marked failed and its usage is refunded.
 */
export const CLIP_JOB_STALE_MS = envNumber("CLIP_JOB_STALE_MS", 10 * 60 * 1000);

interface ClipJobRow {
  id: string;
  project_id: string;
  user_id: string;
  scene_id: string;
  status: ClipJobStatus;
  error: string;
  clip_id: string;
  created_at: string;
  updated_at: string;
}

function fail(action: string, error: { message?: string; code?: string } | null): never {
  throw new Error(`${action} failed${error?.code ? ` (${error.code})` : ""}: ${error?.message ?? "unknown error"}`);
}

function rowToJob(row: ClipJobRow): ClipJob {
  return {
    id: row.id,
    sceneId: row.scene_id,
    status: row.status,
    error: row.error ?? "",
    clipId: row.clip_id ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function isClipJobActive(status: ClipJobStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

async function clientFor(client?: SupabaseClient): Promise<SupabaseClient> {
  return client ?? (await createSupabaseServerClient());
}

/** The active (queued or running) job of a project, if there is one. */
export async function getActiveClipJob(
  userId: string,
  projectId: string,
  client?: SupabaseClient,
): Promise<ClipJob | null> {
  const supabase = await clientFor(client);
  const { data, error } = await supabase
    .from("clip_jobs")
    .select(JOB_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .in("status", ACTIVE_STATUSES)
    .maybeSingle();
  if (error) fail("Load active clip job", error);
  return data ? rowToJob(data as ClipJobRow) : null;
}

/** Active jobs of a project, newest first. The page polls active jobs after a refresh. */
export async function listActiveClipJobs(
  userId: string,
  projectId: string,
  client?: SupabaseClient,
): Promise<ClipJob[]> {
  const supabase = await clientFor(client);
  const { data, error } = await supabase
    .from("clip_jobs")
    .select(JOB_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .in("status", ACTIVE_STATUSES)
    .order("created_at", { ascending: false });
  if (error) fail("List active clip jobs", error);
  return ((data ?? []) as ClipJobRow[]).map(rowToJob);
}

export async function getClipJob(
  userId: string,
  projectId: string,
  jobId: string,
  client?: SupabaseClient,
): Promise<ClipJob | null> {
  const supabase = await clientFor(client);
  const { data, error } = await supabase
    .from("clip_jobs")
    .select(JOB_COLUMNS)
    .eq("id", jobId)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) fail("Load clip job", error);
  return data ? rowToJob(data as ClipJobRow) : null;
}

/** Creates a queued clip job row for a scene. */
export async function createClipJob(
  userId: string,
  projectId: string,
  sceneId: string,
  client?: SupabaseClient,
): Promise<ClipJob> {
  const supabase = await clientFor(client);
  const { data, error } = await supabase
    .from("clip_jobs")
    .insert({ id: uid("job"), project_id: projectId, user_id: userId, scene_id: sceneId, status: "queued" })
    .select(JOB_COLUMNS)
    .single();
  if (error || !data) fail("Create clip job", error);
  return rowToJob(data as ClipJobRow);
}

async function markJobRunning(client: SupabaseClient, userId: string, jobId: string): Promise<boolean> {
  const { data, error } = await client
    .from("clip_jobs")
    .update({ status: "running" })
    .eq("id", jobId)
    .eq("user_id", userId)
    .eq("status", "queued")
    .select("id")
    .maybeSingle();
  if (error) fail("Start clip job", error);
  return Boolean(data);
}

async function markJobSucceeded(
  client: SupabaseClient,
  userId: string,
  jobId: string,
  clipId: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await client
    .from("clip_jobs")
    .update({ status: "succeeded", clip_id: clipId, error: "", updated_at: now, finished_at: now })
    .eq("id", jobId)
    .eq("user_id", userId)
    .in("status", ACTIVE_STATUSES)
    .select("id")
    .maybeSingle();
  if (error) fail("Finish clip job", error);
  return Boolean(data);
}

/**
 * Marks an active job failed. Returns true only for the caller that changed the
 * row, so the reserved clip usage is refunded once even when several requests
 * notice the same failure.
 */
async function markJobFailed(
  client: SupabaseClient,
  userId: string,
  jobId: string,
  message: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await client
    .from("clip_jobs")
    .update({ status: "failed", error: message.slice(0, 500), updated_at: now, finished_at: now })
    .eq("id", jobId)
    .eq("user_id", userId)
    .in("status", ACTIVE_STATUSES)
    .select("id")
    .maybeSingle();
  if (error) fail("Fail clip job", error);
  return Boolean(data);
}

/** Fails active jobs with no update for too long and refunds their clip usage. */
export async function reapStaleClipJobs(userId: string, projectId: string, client?: SupabaseClient): Promise<void> {
  const supabase = await clientFor(client);
  const cutoff = new Date(Date.now() - CLIP_JOB_STALE_MS).toISOString();
  const { data, error } = await supabase
    .from("clip_jobs")
    .select("id")
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .in("status", ACTIVE_STATUSES)
    .lt("updated_at", cutoff);
  if (error) {
    console.warn("List stale clip jobs failed", error.message);
    return;
  }
  for (const row of (data ?? []) as { id: string }[]) {
    try {
      const failed = await markJobFailed(
        supabase,
        userId,
        row.id,
        "Clip generation stopped before it finished. The reserved clip was given back. Try again.",
      );
      if (failed) await refundUsage("clip", supabase, projectId);
    } catch (err) {
      console.warn("Reap stale clip job failed", err);
    }
  }
}

export interface RunClipJobInput {
  client: SupabaseClient;
  jobId: string;
  userId: string;
  projectId: string;
  sceneId: string;
  frameId: string;
  prompt: string;
  durationSec: number;
  aspectRatio: string;
  imageBytes: Uint8Array;
  imageMimeType: string;
  /** Chosen clip quality. Omitted means the server default. */
  quality?: VideoGenQuality;
}

/**
 * Runs one reserved clip job to the end. The job's usage was already consumed
 * by the caller. On failure the job is marked failed and the usage is refunded.
 */
export async function runClipJob(input: RunClipJobInput): Promise<void> {
  const { client, jobId, userId, projectId, sceneId } = input;
  try {
    if (!(await markJobRunning(client, userId, jobId))) {
      // The job was already marked failed (for example, as stale). Do not make a clip.
      return;
    }

    let generated;
    try {
      // Short provider failures (rate limits, server errors) get a few quick retries first.
      generated = await withProviderRetry(() =>
        generateVideoClip({
          imageBytes: input.imageBytes,
          imageMimeType: input.imageMimeType,
          prompt: input.prompt,
          durationSec: input.durationSec,
          aspectRatio: input.aspectRatio,
          quality: input.quality,
        }),
      );
    } catch (err) {
      if (err instanceof VideoProviderError) {
        console.warn(`Video provider (${err.provider}) failed during clip job: ${err.code}`);
      } else {
        console.error("Clip job generation failed", err);
      }
      const message =
        err instanceof VideoProviderError
          ? err.message
          : "Could not generate the clip. Please try again.";
      if (await markJobFailed(client, userId, jobId, message)) {
        await refundUsage("clip", client, projectId);
      }
      return;
    }

    // A stale reaper may have failed this job while VideoGen was still working.
    // In that case the usage was already refunded, so do not save a free clip.
    const current = await getClipJob(userId, projectId, jobId, client);
    if (!current || !isClipJobActive(current.status)) return;

    let clip;
    try {
      clip = await saveClip(
        userId,
        projectId,
        {
          id: uid("clp"),
          sceneId,
          frameId: input.frameId,
          bytes: generated.bytes,
          mimeType: generated.mimeType,
          prompt: input.prompt,
          aspectRatio: input.aspectRatio,
          durationSec: generated.durationSec,
          resolution: generated.resolution,
          model: generated.model,
        },
        client,
      );
    } catch (err) {
      console.error("Clip save failed", err);
      await markJobFailed(
        client,
        userId,
        jobId,
        `${VIDEO_PROVIDER_NAME} made the clip, but it could not be saved to your project. Please try again.`,
      );
      return;
    }

    const finished = await markJobSucceeded(client, userId, jobId, clip.id);
    if (!finished) console.warn(`Clip job ${jobId} finished after it was no longer active.`);
  } catch (err) {
    console.error("Clip job failed", err);
    try {
      if (
        await markJobFailed(client, userId, jobId, "Could not generate the clip. Please try again.")
      ) {
        await refundUsage("clip", client, projectId);
      }
    } catch (inner) {
      console.error("Clip job cleanup failed", inner);
    }
  }
}
