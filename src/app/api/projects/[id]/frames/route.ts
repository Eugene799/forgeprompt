import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { getProject } from "@/lib/db";
import { listFrames, saveFrame } from "@/lib/frames";
import { generateFrameImage, imageProviderInfo, ImageProviderError, IMAGE_PROVIDER_NAME, CLOUDFLARE_IMAGE_PROVIDER_NAME } from "@/lib/image";
import { generateStockImage, pexelsConfigured, pexelsProviderInfo, PEXELS_PROVIDER_NAME, StockProviderError } from "@/lib/pexels";
import { uid } from "@/lib/format";
import type { SceneFrame } from "@/lib/types";
import { consumeUsage, refundUsage } from "@/lib/usage";
import { usageLimitMessage } from "@/lib/plans";
import { withProviderRetry } from "@/lib/provider-retry";

function providerInfo() {
  return { ...imageProviderInfo(), stock: pexelsProviderInfo() };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const project = await getProject(user.id, id);
    if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const frames = await listFrames(user.id, id);
    return NextResponse.json({ frames, imageProvider: providerInfo() });
  } catch (err) {
    console.error("Frame list failed", err);
    return NextResponse.json({ error: "Could not load the storyboard frames. Please try again." }, { status: 500 });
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
  // "stock" finds a Pexels photo. The default "ai" makes an image with VideoGen.
  const source = stringField(body, "source").trim().toLowerCase() === "stock" ? "stock" : "ai";

  const scene = project.blueprint.scenes.find((s) => s.id === sceneId);
  if (!scene) return NextResponse.json({ error: "Scene not found." }, { status: 404 });
  const imagePrompt = scene.imagePrompt.trim();
  if (!imagePrompt) {
    return NextResponse.json(
      { error: "This scene has no image prompt. Write one before you generate a frame." },
      { status: 400 },
    );
  }

  if (source === "stock" && !pexelsConfigured()) {
    return NextResponse.json(
      {
        error: "Stock photos are not set up yet. Add PEXELS_API_KEY to your project secrets, then try again.",
        code: "not_configured",
      },
      { status: 503 },
    );
  }

  const used = await consumeUsage("frame", id);
  if (!used.allowed) {
    return NextResponse.json(
      { error: usageLimitMessage("frame", used.limit), code: "usage_limit" },
      { status: 403 },
    );
  }

  let generated: {
    bytes: Uint8Array;
    mimeType: string;
    model: string;
    provider: string;
    credit?: string;
  };
  try {
    generated =
      source === "stock"
        ? await withProviderRetry(() => generateStockImage({ query: imagePrompt, aspectRatio: project.aspectRatio }))
        : await withProviderRetry(() => generateFrameImage({ prompt: imagePrompt, aspectRatio: project.aspectRatio }));
  } catch (err) {
    // No image was made, so the reserved key frame goes back.
    await refundUsage("frame", undefined, id);
    if (err instanceof StockProviderError) {
      console.warn(`Stock provider (${err.provider}) failed during frame generation: ${err.code}`);
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    if (err instanceof ImageProviderError) {
      console.warn(`Image provider (${err.provider}) failed during frame generation: ${err.code}`);
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    console.error("Frame generation failed", err);
    return NextResponse.json({ error: "Could not generate the frame. Please try again." }, { status: 500 });
  }

  let frame: SceneFrame;
  try {
    frame = await saveFrame(user.id, id, {
      id: uid("frm"),
      sceneId,
      bytes: generated.bytes,
      mimeType: generated.mimeType,
      prompt: imagePrompt,
      aspectRatio: project.aspectRatio,
      model: generated.model,
      credit: generated.credit ?? "",
    });
  } catch (err) {
    console.error("Frame save failed", err);
    const madeBy =
      generated.provider === "cloudflare"
        ? CLOUDFLARE_IMAGE_PROVIDER_NAME
        : generated.provider === "pexels"
          ? PEXELS_PROVIDER_NAME
          : IMAGE_PROVIDER_NAME;
    return NextResponse.json(
      { error: `${madeBy} made the image, but it could not be saved to your project. Please try again.` },
      { status: 500 },
    );
  }

  let frames: SceneFrame[] = [frame];
  try {
    frames = await listFrames(user.id, id);
  } catch (err) {
    console.warn("Frame list after save failed", err);
  }
  return NextResponse.json({ frame, frames, imageProvider: providerInfo() });
}
