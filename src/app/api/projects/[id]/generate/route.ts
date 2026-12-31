import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readGuidance, readJsonObject } from "@/lib/request";
import { getProject, recordVersion, updateProject } from "@/lib/db";
import { pruneSceneFramesBestEffort } from "@/lib/frames";
import { pruneSceneClipsBestEffort } from "@/lib/clips";
import {
  AiWriterError,
  generateBlueprint,
  generateGuidedBlueprint,
  generateScenePromptVariation,
  type ScenePromptKind,
} from "@/lib/ai";
import { sanitizeSettings, settingsFrom } from "@/lib/project-input";
import type { ProjectSettings } from "@/lib/types";
import { consumeUsage, refundUsage } from "@/lib/usage";
import { usageLimitMessage } from "@/lib/plans";

function quotedGuidance(guidance: string): string {
  const short = guidance.length > 80 ? `${guidance.slice(0, 79)}…` : guidance;
  return `"${short}"`;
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
  const guidanceResult = readGuidance(body);
  if (!guidanceResult.ok) return NextResponse.json({ error: guidanceResult.error }, { status: 400 });
  const guidance = guidanceResult.guidance;
  const guided = guidance.length > 0;

  try {
    if (body.action === "scene-prompts") {
      const sceneId = body.sceneId;
      if (typeof sceneId !== "string" || !sceneId) {
        return NextResponse.json({ error: "Scene ID is required." }, { status: 400 });
      }
      const sceneIndex = project.blueprint.scenes.findIndex((s) => s.id === sceneId);
      const scene = sceneIndex === -1 ? undefined : project.blueprint.scenes[sceneIndex];
      if (!scene) return NextResponse.json({ error: "Scene not found." }, { status: 404 });

      const kindValue = body.kind;
      if (kindValue !== undefined && kindValue !== "image" && kindValue !== "video" && kindValue !== "both") {
        return NextResponse.json({ error: "Invalid prompt kind. Use image, video, or both." }, { status: 400 });
      }
      const kind: ScenePromptKind = kindValue ?? "both";
      const variation = Number.isFinite(Number(body.variation)) ? Number(body.variation) : undefined;

      const blueprint = structuredClone(project.blueprint);
      const target = blueprint.scenes[sceneIndex];
      const fresh = await generateScenePromptVariation({
        kind,
        scene: target,
        settings: project,
        blueprint: blueprint,
        projectTitle: project.title,
        variation,
        guidance: guided ? guidance : undefined,
      });

      if (fresh.imagePrompt !== undefined) target.imagePrompt = fresh.imagePrompt;
      if (fresh.videoPrompt !== undefined) target.videoPrompt = fresh.videoPrompt;
      if (fresh.videoDirection !== undefined) {
        target.videoDirection = fresh.videoDirection;
        // Keep the storyboard/script camera movement in step with the new direction.
        if (fresh.videoDirection.camera) target.cameraMovement = fresh.videoDirection.camera;
      }

      // Save the current blueprint (with any manual edits) before the rewrite replaces it.
      const label = `${
        guided ? "Before guided scene prompt rewrite" : "Before scene prompt regeneration"
      } — Scene ${sceneIndex + 1} (${kind})${guided ? `: ${quotedGuidance(guidance)}` : ""}`;
      await recordVersion(
        user.id,
        id,
        { title: project.title, settings: settingsFrom(project), blueprint: project.blueprint },
        { kind: "before_rewrite", label },
      );
      const updated = await updateProject(user.id, id, { blueprint });
      if (!updated) return NextResponse.json({ error: "Project not found." }, { status: 404 });
      await pruneSceneFramesBestEffort(user.id, id, updated.blueprint);
      await pruneSceneClipsBestEffort(user.id, id, updated.blueprint);
      return NextResponse.json({ project: updated, usedAi: fresh.usedAi, guided });
    }

    if (body.action === "full") {
      const used = await consumeUsage("blueprint", id);
      if (!used.allowed) {
        return NextResponse.json(
          { error: usageLimitMessage("blueprint", used.limit), code: "usage_limit" },
          { status: 403 },
        );
      }
      const nextSettings = sanitizeSettings(body.settings as Partial<ProjectSettings> | undefined, project);
      let blueprint;
      try {
        blueprint = guided
          ? await generateGuidedBlueprint(nextSettings, project.blueprint, guidance)
          : await generateBlueprint(nextSettings);
      } catch (err) {
        // Nothing was saved, so the reserved blueprint generation goes back.
        await refundUsage("blueprint", undefined, id);
        throw err;
      }
      const label = guided ? `Before guided blueprint rewrite: ${quotedGuidance(guidance)}` : "Before blueprint regeneration";
      await recordVersion(
        user.id,
        id,
        { title: project.title, settings: settingsFrom(project), blueprint: project.blueprint },
        { kind: "before_rewrite", label },
      );
      const updated = await updateProject(user.id, id, { settings: nextSettings, blueprint });
      if (!updated) return NextResponse.json({ error: "Project not found." }, { status: 404 });
      await pruneSceneFramesBestEffort(user.id, id, updated.blueprint);
      await pruneSceneClipsBestEffort(user.id, id, updated.blueprint);
      return NextResponse.json({ project: updated, guided });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    if (err instanceof AiWriterError) {
      console.warn(`AI writer (${err.provider}) failed during generation: ${err.code}`);
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    console.error("Generation failed", err);
    return NextResponse.json({ error: "Generation failed. Please try again." }, { status: 500 });
  }
}
