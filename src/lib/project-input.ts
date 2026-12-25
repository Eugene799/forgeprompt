import type { AspectRatio, Blueprint, NarrationStyle, ProjectSettings, VideoDirection } from "./types";
import {
  ASPECT_RATIOS,
  CONTENT_TYPES,
  IMAGE_MODELS,
  LANGUAGES,
  MOODS,
  NARRATION_STYLES,
  STYLES,
  VIDEO_MODELS,
  contentType,
} from "./options.ts";
import { clamp } from "./format.ts";

const DIRECTION_FIELDS: (keyof VideoDirection)[] = [
  "subject",
  "action",
  "camera",
  "environment",
  "lighting",
  "timing",
  "transition",
  "sound",
];

/** Copies the 12 settings fields out of a project object. */
export function settingsFrom(project: ProjectSettings): ProjectSettings {
  const {
    contentType,
    format,
    idea,
    style,
    mood,
    aspectRatio,
    language,
    narrationStyle,
    targetImageModel,
    targetVideoModel,
    sceneCount,
    durationSec,
  } = project;
  return {
    contentType,
    format,
    idea,
    style,
    mood,
    aspectRatio,
    language,
    narrationStyle,
    targetImageModel,
    targetVideoModel,
    sceneCount,
    durationSec,
  };
}

/** Default settings for a content type, used as the base when a project is created. */
export function defaultSettings(contentTypeValue: string): ProjectSettings {
  const ct = contentType(contentTypeValue);
  const fmt = ct.formats[0];
  return {
    contentType: ct.value,
    format: fmt.value,
    idea: "",
    style: "Cinematic",
    mood: "Dramatic",
    aspectRatio: "16:9",
    language: "English",
    narrationStyle: "cinematic",
    targetImageModel: "universal",
    targetVideoModel: "universal",
    sceneCount: ct.defaultScenes,
    durationSec: fmt.durationSec,
  };
}

function pick(value: unknown, allowed: string[], fallback: string): string {
  return typeof value === "string" && allowed.includes(value) ? value : fallback;
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Validates a partial settings patch against the current settings.
 * Unknown values fall back to the current value; counts are clamped, and the scene
 * count never exceeds the total duration (each scene needs at least one second).
 */
export function sanitizeSettings(patch: Partial<ProjectSettings> | undefined, existing: ProjectSettings): ProjectSettings {
  const p = patch ?? {};
  const ct = contentType(pick(p.contentType, CONTENT_TYPES.map((c) => c.value), existing.contentType));
  const formatValues = ct.formats.map((f) => f.value);
  const format = pick(p.format, formatValues, formatValues.includes(existing.format) ? existing.format : formatValues[0]);
  const formatChanged = ct.value !== existing.contentType || format !== existing.format;
  const formatSeconds = ct.formats.find((f) => f.value === format)?.durationSec ?? existing.durationSec;
  const durationSec = clamp(positiveInt(p.durationSec, formatChanged ? formatSeconds : existing.durationSec), 5, 7200);

  return {
    contentType: ct.value,
    format,
    idea: typeof p.idea === "string" && p.idea.trim() ? p.idea.trim() : existing.idea,
    style: pick(p.style, STYLES, existing.style),
    mood: pick(p.mood, MOODS, existing.mood),
    aspectRatio: pick(p.aspectRatio, ASPECT_RATIOS, existing.aspectRatio) as AspectRatio,
    language: pick(p.language, LANGUAGES, existing.language),
    narrationStyle: pick(p.narrationStyle, NARRATION_STYLES.map((n) => n.value), existing.narrationStyle) as NarrationStyle,
    targetImageModel: pick(p.targetImageModel, IMAGE_MODELS.map((m) => m.value), existing.targetImageModel),
    targetVideoModel: pick(p.targetVideoModel, VIDEO_MODELS.map((m) => m.value), existing.targetVideoModel),
    sceneCount: clamp(positiveInt(p.sceneCount, existing.sceneCount), 1, Math.min(24, durationSec)),
    durationSec,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStringRecord(value: unknown, keys: string[]): boolean {
  return isRecord(value) && keys.every((k) => typeof value[k] === "string");
}

/** Checks that a client-sent blueprint has the shape the project workspace renders. */
export function isValidBlueprint(value: unknown): value is Blueprint {
  if (!isRecord(value)) return false;
  if (value.generatedBy !== "llm" && value.generatedBy !== "local") return false;
  if (!["title", "logline", "concept", "hook"].every((k) => typeof value[k] === "string")) return false;
  if (!Array.isArray(value.plot) || !value.plot.every((p) => typeof p === "string")) return false;
  if (
    !Array.isArray(value.characters) ||
    !value.characters.every((c) => isStringRecord(c, ["id", "name", "role", "description", "appearance", "wardrobe", "voice"]))
  ) {
    return false;
  }
  if (value.continuity !== undefined) {
    const c = value.continuity;
    if (!isRecord(c) || typeof c.style !== "string" || !Array.isArray(c.locations)) return false;
    if (!c.locations.every((loc: unknown) => isStringRecord(loc, ["id", "name", "description"]))) return false;
  }
  if (!Array.isArray(value.scenes) || value.scenes.length === 0) return false;
  return value.scenes.every((s) => {
    if (
      !isStringRecord(s, [
        "id",
        "title",
        "description",
        "narration",
        "sfx",
        "music",
        "cameraMovement",
        "imagePrompt",
        "videoPrompt",
      ])
    ) {
      return false;
    }
    if (typeof s.durationSec !== "number" || !Number.isFinite(s.durationSec) || s.durationSec < 1) return false;
    if (s.characterIds !== undefined && (!Array.isArray(s.characterIds) || !s.characterIds.every((id: unknown) => typeof id === "string"))) return false;
    if (!Array.isArray(s.dialogue) || !s.dialogue.every((d: unknown) => isStringRecord(d, ["speaker", "line"]))) return false;
    return isStringRecord(s.videoDirection, DIRECTION_FIELDS);
  });
}
