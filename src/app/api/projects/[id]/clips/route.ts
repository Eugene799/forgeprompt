import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { getProject } from "@/lib/db";
import { listClips, saveClip } from "@/lib/clips";
import { downloadFrameImage, getFrameRowForScene } from "@/lib/frames";
import { clipDurationForScene, clipPromptForScene } from "@/lib/clip-prompt";
import { generateVideoClip, VideoProviderError, videoProviderInfo, VIDEO_PROVIDER_NAME } from "@/lib/video";
import { generateStockVideo, pexelsConfigured, pexelsProviderInfo, PEXELS_PROVIDER_NAME, StockProviderError, stockSearchQuery } from "@/lib/pexels";
import { uid } from "@/lib/format";
import type { SceneClip } from "@/lib/types";
import { consumeUsage, refundUsage } from "@/lib/usage";
import { usageLimitMessage } from "@/lib/plans";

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
    const clips = await listClips(user.id, id);
    return NextResponse.json({ clips, videoProvider: providerInfo() });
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

    const used = await consumeUsage("clip");
    if (!used.allowed) {
      return NextResponse.json(
        { error: usageLimitMessage("clip", used.limit), code: "usage_limit" },
        { status: 403 },
      );
    }

    let stock;
    try {
      stock = await generateStockVideo({
        query: searchQuery,
        aspectRatio: project.aspectRatio,
        targetDurationSec: durationSec,
      });
    } catch (err) {
      await refundUsage("clip");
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

  const used = await consumeUsage("clip");
  if (!used.allowed) {
    return NextResponse.json(
      { error: usageLimitMessage("clip", used.limit), code: "usage_limit" },
      { status: 403 },
    );
  }

  let generated;
  try {
    generated = await generateVideoClip({
      imageBytes: image.bytes,
      imageMimeType: image.mimeType,
      prompt,
      durationSec,
      aspectRatio: project.aspectRatio,
    });
  } catch (err) {
    // No clip was made, so the reserved video clip goes back.
    await refundUsage("clip");
    if (err instanceof VideoProviderError) {
      console.warn(`Video provider (${err.provider}) failed during clip generation: ${err.code}`);
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    console.error("Clip generation failed", err);
    return NextResponse.json({ error: "Could not generate the clip. Please try again." }, { status: 500 });
  }

  let clip: SceneClip;
  try {
    clip = await saveClip(user.id, id, {
      id: uid("clp"),
      sceneId,
      frameId: frame.id,
      bytes: generated.bytes,
      mimeType: generated.mimeType,
      prompt,
      aspectRatio: project.aspectRatio,
      durationSec: generated.durationSec,
      resolution: generated.resolution,
      model: generated.model,
    });
  } catch (err) {
    console.error("Clip save failed", err);
    return NextResponse.json(
      { error: `${VIDEO_PROVIDER_NAME} made the clip, but it could not be saved to your project. Please try again.` },
      { status: 500 },
    );
  }

  let clips: SceneClip[] = [clip];
  try {
    clips = await listClips(user.id, id);
  } catch (err) {
    console.warn("Clip list after save failed", err);
  }
  return NextResponse.json({ clip, clips, videoProvider: providerInfo() });
}
