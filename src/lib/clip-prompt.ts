import type { Blueprint, ProjectSettings, Scene } from "./types";
import { buildVideoPrompt } from "./prompting.ts";
import { withContinuityVideoPrompt } from "./continuity.ts";

/** Duration bounds for one image-to-video clip on the clip provider. */
export const CLIP_MIN_DURATION_SEC = 2;
export const CLIP_MAX_DURATION_SEC = 15;
export const CLIP_DEFAULT_DURATION_SEC = 5;

/** Picks a clip length near the scene length, kept inside the provider limits. */
export function clipDurationForScene(sceneDurationSec: number): number {
  if (!Number.isFinite(sceneDurationSec) || sceneDurationSec <= 0) return CLIP_DEFAULT_DURATION_SEC;
  return Math.min(CLIP_MAX_DURATION_SEC, Math.max(CLIP_MIN_DURATION_SEC, Math.round(sceneDurationSec)));
}

/**
 * The video prompt sent with the key frame for a clip. It starts from the scene's
 * video prompt and adds any missing continuity lock details for characters,
 * locations, and style, so the clip keeps the same look as the rest of the storyboard.
 */
export function clipPromptForScene(
  scene: Scene,
  settings: ProjectSettings,
  source?: Pick<Blueprint, "characters" | "continuity">,
): string {
  const base = scene.videoPrompt.trim() || buildVideoPrompt(scene.videoDirection, settings, 0);
  if (!base.trim()) return "";
  return withContinuityVideoPrompt(base, scene, settings, source);
}
