import { NextResponse, after } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { getProject } from "@/lib/db";
import { listClips, saveClip } from "@/lib/clips";
import { createClipJob, getActiveClipJob, listActiveClipJobs, reapStaleClipJobs, runClipJob } from "@/lib/clip-jobs";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseUserClient } from "@/lib/supabase/user-client";
import { downloadFrameImage, getFrameRowForScene } from "@/lib/frames";
import { clipDurationForScene, clipPromptForScene } from "@/lib/clip-prompt";
import { videoProviderConfigured, videoProviderInfo, VIDEO_PROVIDER_NAME } from "@/lib/video";
import { isVideogenQuality, type VideoGenQuality } from "@/lib/videogen";
import { generateStockVideo, pexelsConfigured, pexelsProviderInfo, PEXELS_PROVIDER_NAME, StockProviderError, stockSearchQuery } from "@/lib/pexels";
import { uid } from "@/lib/format";
import type { SceneClip } from "@/lib/types";
import { consumeUsage, refundUsage } from "@/lib/usage";
import { usageLimitMessage } from "@/lib/plans";
import { withProviderRetry } from "@/lib/provider-retry";

function providerInfo() {
  return { ...videoProviderInfo(), stock: pexelsProviderInfo() };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const project = await getProject(user.id, id);
    if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    // Mark lost jobs failed and refund them before listing what is still active.
    await reapStaleClipJobs(user.id, id);
    const clips = await listClips(user.id, id);
    const jobs = await listActiveClipJobs(user.id, id);
    return NextResponse.json({ clips, jobs, videoProvider: providerInfo() });
  } catch (err) {
    console.error("Clip list failed", err);
    return NextResponse.json({ error: "Could not load the storyboard clips. Please try again." }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;

  let project;
  try {
    project = await getProject(user.id, id);
  } catch (err) {
    console.error("Project load failed", err);
    return NextResponse.json({ error: "Could not load the project. Please try again." }, { status: 500 });
  }
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  if (!project.blueprint) return NextResponse.json({ error: "This project has no blueprint." }, { status: 400 });

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const sceneId = stringField(body, "sceneId").trim();
  if (!sceneId) return NextResponse.json({ error: "Scene ID is required." }, { status: 400 });
  // "stock" finds a Pexels video. The default "ai" animates the key frame with VideoGen.
  const source = stringField(body, "source").trim().toLowerCase() === "stock" ? "stock" : "ai";

  const scene = project.blueprint.scenes.find((s) => s.id === sceneId);
  if (!scene) return NextResponse.json({ error: "Scene not found." }, { status: 404 });

  // The clip prompt keeps the scene prompt and adds any missing continuity lock
  // details, so characters, locations, and style stay the same as the key frame.
  const prompt = clipPromptForScene(scene, project, project.blueprint);
  if (!prompt.trim()) {
    return NextResponse.json(
      { error: "This scene has no video prompt. Write one before you generate a clip." },
      { status: 400 },
    );
  }

  const durationSec = clipDurationForScene(scene.durationSec);

  // The optional clip quality is chosen per clip. Invalid values are rejected before usage is reserved.
  const rawQuality = stringField(body, "quality").trim().toUpperCase();
  if (rawQuality && !isVideogenQuality(rawQuality)) {
    return NextResponse.json(
      { error: "Choose a clip quality: Low, Standard, High, or Max.", code: "bad_request" },
      { status: 400 },
    );
  }
  const quality: VideoGenQuality | undefined = isVideogenQuality(rawQuality) ? rawQuality : undefined;

  if (source === "stock") {
    if (!pexelsConfigured()) {
      return NextResponse.json(
        {
          error: "Stock videos are not set up yet. Add PEXELS_API_KEY to your project secrets, then try again.",
          code: "not_configured",
        },
        { status: 503 },
      );
    }
    // Stock search needs a short keyword query, not the long continuity-locked prompt.
    const searchQuery = stockSearchQuery(prompt, `${scene.title} ${scene.description}`);
    if (!searchQuery) {
      return NextResponse.json(
        { error: "This scene has no usable keywords for a stock video. Write a video prompt first." },
        { status: 400 },
      );
    }

    const used = await consumeUsage("clip", id);
    if (!used.allowed) {
      return NextResponse.json(
        { error: usageLimitMessage("clip", used.limit), code: "usage_limit" },
        { status: 403 },
      );
    }

    let stock;
    try {
      stock = await withProviderRetry(() =>
        generateStockVideo({
          query: searchQuery,
          aspectRatio: project.aspectRatio,
          targetDurationSec: durationSec,
        }),
      );
    } catch (err) {
      await refundUsage("clip", undefined, id);
      if (err instanceof StockProviderError) {
        console.warn(`Stock provider (${err.provider}) failed during clip search: ${err.code}`);
        return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
      }
      console.error("Stock clip search failed", err);
      return NextResponse.json({ error: "Could not find a stock clip. Please try again." }, { status: 500 });
    }

    let stockClip: SceneClip;
    try {
      stockClip = await saveClip(user.id, id, {
        id: uid("clp"),
        sceneId,
        frameId: "",
        bytes: stock.bytes,
        mimeType: stock.mimeType,
        prompt,
        aspectRatio: project.aspectRatio,
        durationSec: stock.durationSec,
        resolution: stock.resolution,
        model: stock.model,
        credit: stock.credit,
      });
    } catch (err) {
      console.error("Stock clip save failed", err);
      return NextResponse.json(
        { error: `${PEXELS_PROVIDER_NAME} made the clip, but it could not be saved to your project. Please try again.` },
        { status: 500 },
      );
    }

    let stockClips: SceneClip[] = [stockClip];
    try {
      stockClips = await listClips(user.id, id);
    } catch (err) {
      console.warn("Clip list after save failed", err);
    }
    return NextResponse.json({ clip: stockClip, clips: stockClips, videoProvider: providerInfo() });
  }

  if (!videoProviderConfigured()) {
    return NextResponse.json(
      {
        error: "Video clip generation is not set up yet. Add VIDEOGEN_API_KEY to your project secrets, then try again.",
        code: "not_configured",
      },
      { status: 503 },
    );
  }

  let frame;
  let image;
  try {
    frame = await getFrameRowForScene(user.id, id, sceneId);
    if (!frame) {
      return NextResponse.json(
        { error: "Generate a key frame for this scene before making a clip." },
        { status: 400 },
      );
    }
    image = await downloadFrameImage(frame.storage_path);
  } catch (err) {
    console.error("Clip key frame load failed", err);
    return NextResponse.json({ error: "Could not load the scene key frame. Please try again." }, { status: 500 });
  }
  if (!image) {
    return NextResponse.json(
      { error: "The key frame image is missing from storage. Generate the frame again." },
      { status: 404 },
    );
  }

  // One clip job runs at a time per project. A repeated request for the same
  // scene returns the active job instead of reserving usage twice.
  let activeJob: Awaited<ReturnType<typeof getActiveClipJob>> = null;
  try {
    activeJob = await getActiveClipJob(user.id, id);
  } catch (err) {
    console.warn("Active clip job check failed", err);
  }
  if (activeJob) {
    if (activeJob.sceneId === sceneId) {
      return NextResponse.json({ job: activeJob, existing: true, videoProvider: providerInfo() }, { status: 202 });
    }
    return NextResponse.json(
      {
        error: "Another clip is still being generated. Wait for it to finish, then try again.",
        code: "clip_job_active",
        job: activeJob,
      },
      { status: 409 },
    );
  }

  // The background job runs after the response, so it needs the user's access
  // token to read and write rows with the same row-level security.
  let accessToken = "";
  try {
    const supabase = await createSupabaseServerClient();
    const { data: sessionData } = await supabase.auth.getSession();
    accessToken = sessionData.session?.access_token ?? "";
  } catch (err) {
    console.warn("Clip job session read failed", err);
  }
  if (!accessToken) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const used = await consumeUsage("clip", id);
  if (!used.allowed) {
    return NextResponse.json(
      { error: usageLimitMessage("clip", used.limit), code: "usage_limit" },
      { status: 403 },
    );
  }

  let job;
  try {
    job = await createClipJob(user.id, id, sceneId);
  } catch (err) {
    // No job was saved, so the reserved video clip goes back.
    await refundUsage("clip", undefined, id);
    try {
      const existing = await getActiveClipJob(user.id, id);
      if (existing && existing.sceneId === sceneId) {
        return NextResponse.json({ job: existing, existing: true, videoProvider: providerInfo() }, { status: 202 });
      }
    } catch {
      // Fall through to the generic error.
    }
    console.error("Clip job create failed", err);
    return NextResponse.json({ error: "Could not start the clip. Please try again." }, { status: 500 });
  }

  const jobClient = createSupabaseUserClient(accessToken);
  const jobInput = {
    client: jobClient,
    jobId: job.id,
    userId: user.id,
    projectId: id,
    sceneId,
    frameId: frame.id,
    prompt,
    durationSec,
    aspectRatio: project.aspectRatio,
    imageBytes: image.bytes,
    imageMimeType: image.mimeType,
    quality,
  };
  // VideoGen can take minutes. Run the work after the response, and let the page poll the job.
  after(async () => {
    await runClipJob(jobInput);
  });

  return NextResponse.json({ job, videoProvider: providerInfo() }, { status: 202 });
}
