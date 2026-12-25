import type {
  Blueprint,
  Character,
  ContinuityLocation,
  ContinuityLock,
  ProjectSettings,
  Scene,
} from "./types";
import { buildImagePrompt, buildVideoPrompt, emptyDirection, styleFor } from "./prompting.ts";
import { uid } from "./format.ts";

/** The parts of a blueprint the Continuity Director reads. */
export type ContinuitySource = Pick<Blueprint, "characters" | "continuity">;

export interface ContinuityIssue {
  message: string;
  sceneId?: string;
  sceneIndex?: number;
}

interface ContinuityPart {
  /** Short name for warnings, for example "look for Mara". */
  label: string;
  /** Text that must appear in the prompt. */
  match: string;
  /** Text added to the prompt sentence. */
  text: string;
}

/** Default style lock for a project: the same visual style phrase the image prompt uses. */
export function styleLockFor(settings: ProjectSettings): string {
  return styleFor(settings);
}

/** True only for characters explicitly marked as not on camera, such as a narrator. */
function isOffCameraCharacter(character: Character): boolean {
  const look = `${character.appearance} ${character.wardrobe}`.toLowerCase();
  return look.includes("not shown on camera") || look.includes("off-camera");
}

/** Characters that can appear on screen. A missing look is not the same as an off-camera character. */
export function isVisualCharacter(character: Character): boolean {
  return !isOffCameraCharacter(character);
}

/** Style lock follows project style changes while it still holds the automatic default. */
export function syncStyleLock(
  continuity: ContinuityLock | undefined,
  previous: ProjectSettings,
  next: ProjectSettings,
): ContinuityLock | undefined {
  if (!continuity || previous.style === next.style) return continuity;
  if (continuity.style.trim() !== styleLockFor(previous).trim()) return continuity;
  return { ...continuity, style: styleLockFor(next) };
}

/** Matches a name as a whole word for ASCII names and as plain text for other scripts. */
function containsName(text: string, name: string): boolean {
  const needle = name.trim().toLowerCase();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const asciiStart = /^[a-z0-9]/.test(needle);
  const asciiEnd = /[a-z0-9]$/.test(needle);
  if (!asciiStart && !asciiEnd) return text.includes(needle);
  return new RegExp(`${asciiStart ? "\\b" : ""}${escaped}${asciiEnd ? "\\b" : ""}`).test(text);
}

function locationLockText(location: ContinuityLocation): string {
  const name = location.name.trim();
  if (!name) return "";
  const description = location.description.trim();
  return description ? `Location — ${name}: ${description}` : `Location — ${name}`;
}

function sceneText(scene: Scene): string {
  return [
    scene.title,
    scene.description,
    scene.narration,
    scene.videoDirection?.subject,
    scene.videoDirection?.action,
    ...scene.dialogue.map((d) => d.speaker),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** Finds characters whose names appear in the scene text. Used for a first scene map. */
export function inferCharacterIds(scene: Scene, characters: Character[]): string[] {
  const text = sceneText(scene);
  return characters.filter((c) => isVisualCharacter(c) && containsName(text, c.name)).map((c) => c.id);
}

/** The locked characters on screen in this scene. Missing maps fall back to name matching. */
export function sceneCharacters(scene: Scene, source: ContinuitySource): Character[] {
  if (Array.isArray(scene.characterIds)) {
    const ids = new Set(scene.characterIds);
    return source.characters.filter((c) => ids.has(c.id));
  }
  return source.characters.filter((c) => inferCharacterIds(scene, [c]).length > 0);
}

function matchingLocations(scene: Scene, locations: ContinuityLocation[]): ContinuityLocation[] {
  const text = [
    scene.title,
    scene.description,
    scene.narration,
    scene.videoDirection?.subject,
    scene.videoDirection?.action,
    scene.videoDirection?.environment,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const named = locations.filter((loc) => containsName(text, loc.name));
  if (named.length > 0) return named;
  // With one setting, every scene belongs to it.
  return locations.length === 1 ? locations : [];
}

function continuityParts(scene: Scene, source: ContinuitySource): ContinuityPart[] {
  const continuity = source.continuity;
  if (!continuity) return [];
  const parts: ContinuityPart[] = [];

  for (const character of sceneCharacters(scene, source)) {
    if (!isVisualCharacter(character)) continue;
    const details = [character.appearance.trim(), character.wardrobe.trim()].filter(Boolean).join("; ");
    if (!details) continue;
    const text = `${character.name.trim()}: ${details}`;
    parts.push({
      label: `look for ${character.name.trim() || "character"}`,
      match: text.toLowerCase(),
      text,
    });
  }

  for (const location of matchingLocations(scene, continuity.locations)) {
    const text = locationLockText(location);
    if (!text) continue;
    parts.push({
      label: `location — ${location.name.trim()}`,
      match: text.toLowerCase(),
      text,
    });
  }

  const style = continuity.style.trim();
  if (style) {
    parts.push({
      label: "style lock",
      match: style.toLowerCase(),
      text: `Style: ${style}`,
    });
  }
  return parts;
}

/** A short list of locked details used in AI variation instructions. */
export function continuityBlock(scene: Scene, source: ContinuitySource | undefined): string {
  if (!source) return "";
  const parts = continuityParts(scene, source);
  if (parts.length === 0) return "";
  return ["Continuity lock (keep these details the same):", ...parts.map((p) => `- ${p.text}`)].join("\n");
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Returns the locked details that the prompt does not already include. */
function missingContinuityParts(prompt: string, scene: Scene, source: ContinuitySource): ContinuityPart[] {
  const body = normalizeText(prompt);
  if (!body) return [];
  return continuityParts(scene, source).filter((part) => !body.includes(normalizeText(part.match)));
}

function addSentence(base: string, sentence: string): string {
  return `${base.replace(/[.\s]+$/, "")}. ${sentence}`;
}

function insertImageSentence(prompt: string, sentence: string, settings: ProjectSettings): string {
  switch (settings.targetImageModel) {
    case "midjourney": {
      const idx = prompt.lastIndexOf(" --ar ");
      if (idx !== -1) return `${prompt.slice(0, idx)} ${sentence}${prompt.slice(idx)}`;
      return addSentence(prompt, sentence);
    }
    case "stable-diffusion": {
      const idx = prompt.indexOf("\n\nNegative prompt:");
      const core = idx !== -1 ? prompt.slice(0, idx) : prompt;
      const rest = idx !== -1 ? prompt.slice(idx) : "";
      return `${addSentence(core, sentence)}${rest}`;
    }
    case "gpt-image": {
      const marker = " Keep the frame free of text, captions, and watermarks.";
      if (prompt.endsWith(marker)) return `${prompt.slice(0, -marker.length)} ${sentence}${marker}`;
      return addSentence(prompt, sentence);
    }
    case "flux":
    case "universal":
    default: {
      const suffix = ` Aspect ratio ${settings.aspectRatio}.`;
      if (prompt.endsWith(suffix)) return `${prompt.slice(0, -suffix.length)} ${sentence}${suffix}`;
      return addSentence(prompt, sentence);
    }
  }
}

function insertVideoSentence(prompt: string, sentence: string, settings: ProjectSettings): string {
  const base = prompt.trim();
  if (!base) return sentence;
  if (settings.targetVideoModel === "ltx") {
    const idx = base.lastIndexOf(" Style: ");
    if (idx !== -1) {
      const head = base.slice(0, idx).trim();
      const joiner = /[.!?…]$/.test(head) ? " " : ". ";
      return `${head}${joiner}${sentence}${base.slice(idx)}`;
    }
  }
  const joiner = /[.!?…]$/.test(base) ? " " : ". ";
  return `${base}${joiner}${sentence}`;
}

function continuitySentence(parts: ContinuityPart[]): string {
  return `Continuity lock: ${parts.map((p) => p.text).join("; ")}.`;
}

/** Adds the locked character looks, location, and style to a formatted image prompt. Idempotent. */
export function withContinuityImagePrompt(
  prompt: string,
  scene: Scene,
  settings: ProjectSettings,
  source: ContinuitySource | undefined,
): string {
  if (!source || !prompt.trim()) return prompt;
  const missing = missingContinuityParts(prompt, scene, source);
  if (missing.length === 0) return prompt;
  return insertImageSentence(prompt, continuitySentence(missing), settings);
}

/** Adds the locked character looks, location, and style to a video prompt. Idempotent. */
export function withContinuityVideoPrompt(
  prompt: string,
  scene: Scene,
  settings: ProjectSettings,
  source: ContinuitySource | undefined,
): string {
  if (!source || !prompt.trim()) return prompt;
  const missing = missingContinuityParts(prompt, scene, source);
  if (missing.length === 0) return prompt;
  return insertVideoSentence(prompt, continuitySentence(missing), settings);
}

/** Rebuilds both prompts for every scene from its content and the current continuity lock. */
export function applyContinuityToPrompts(source: ContinuitySource & Pick<Blueprint, "scenes">, settings: ProjectSettings): void {
  for (let i = 0; i < source.scenes.length; i++) {
    const scene = source.scenes[i];
    scene.imagePrompt = withContinuityImagePrompt(buildImagePrompt(scene, settings, i), scene, settings, source);
    scene.videoPrompt = withContinuityVideoPrompt(
      buildVideoPrompt(scene.videoDirection ?? emptyDirection(), settings, i),
      scene,
      settings,
      source,
    );
  }
}

interface RawContinuity {
  style?: unknown;
  locations?: unknown;
}

/** Normalizes the continuity block from an AI reply or a blank start. */
export function normalizeContinuity(raw: unknown, settings: ProjectSettings): ContinuityLock {
  const input = (raw && typeof raw === "object" ? raw : {}) as RawContinuity;
  const style =
    typeof input.style === "string" && input.style.trim()
      ? input.style.trim().slice(0, 400)
      : styleLockFor(settings);
  const locations: ContinuityLocation[] = [];
  if (Array.isArray(input.locations)) {
    for (const item of input.locations) {
      const obj = (item && typeof item === "object" ? item : {}) as { name?: unknown; description?: unknown };
      const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 120) : "";
      if (!name) continue;
      locations.push({
        id: uid("loc"),
        name,
        description: typeof obj.description === "string" ? obj.description.trim().slice(0, 400) : "",
      });
    }
  }
  return { style, locations };
}

/** Adds a blank continuity lock and scene character map to an older blueprint without changing prompts. */
export function ensureContinuity(blueprint: Blueprint, settings: ProjectSettings): Blueprint {
  return {
    ...blueprint,
    continuity: blueprint.continuity ?? { style: styleLockFor(settings), locations: [] },
    scenes: blueprint.scenes.map((scene) => ({
      ...scene,
      characterIds: scene.characterIds ?? inferCharacterIds(scene, blueprint.characters),
    })),
  };
}

/**
 * Lists continuity problems: missing look locks, scenes that mention a character not mapped
 * to the scene, and prompts that do not include a locked detail yet.
 */
export function continuityIssues(blueprint: Blueprint): ContinuityIssue[] {
  const issues: ContinuityIssue[] = [];
  const continuity = blueprint.continuity;

  if (!continuity) {
    issues.push({
      message: "No continuity lock is set. Create one to lock characters, locations, and style.",
    });
    return issues;
  }

  if (!continuity.style.trim()) {
    issues.push({ message: "Style lock is empty. Add one so every prompt keeps the same look." });
  }

  const seenNames = new Set<string>();
  for (const character of blueprint.characters) {
    const name = character.name.trim() || "Unnamed character";
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      issues.push({ message: `Character name "${name}" appears more than once. Use one locked character instead.` });
    }
    seenNames.add(key);
    if (!isVisualCharacter(character)) continue;
    if (!character.appearance.trim() && !character.wardrobe.trim()) {
      issues.push({ message: `${name} has no locked look yet. Add appearance or wardrobe.` });
    } else if (!character.appearance.trim() || !character.wardrobe.trim()) {
      issues.push({
        message: `${name} is missing ${character.appearance.trim() ? "wardrobe" : "appearance"} in the lock.`,
      });
    }
  }

  const characterIds = new Set(blueprint.characters.map((c) => c.id));
  blueprint.scenes.forEach((scene, index) => {
    const label = `Scene ${index + 1}`;
    const selected = Array.isArray(scene.characterIds) ? scene.characterIds : [];

    if (!scene.imagePrompt.trim()) {
      issues.push({ sceneId: scene.id, sceneIndex: index, message: `${label} has no image prompt.` });
    }

    for (const id of selected) {
      if (!characterIds.has(id)) {
        issues.push({
          sceneId: scene.id,
          sceneIndex: index,
          message: `${label} is mapped to a character that was removed. Select a character again.`,
        });
      }
    }

    const mentioned = inferCharacterIds(scene, blueprint.characters);
    for (const id of mentioned) {
      if (selected.includes(id)) continue;
      const character = blueprint.characters.find((c) => c.id === id);
      const name = character?.name.trim() || "a character";
      issues.push({
        sceneId: scene.id,
        sceneIndex: index,
        message: `${label} mentions ${name}, but ${name} is not mapped to the scene.`,
      });
    }

    const imageMissing = missingContinuityParts(scene.imagePrompt, scene, blueprint);
    const imageLabels = imageMissing.map((p) => p.label);
    if (imageLabels.length > 0) {
      issues.push({
        sceneId: scene.id,
        sceneIndex: index,
        message: `${label} image prompt is missing locked details: ${imageLabels.join(", ")}.`,
      });
    }

    const videoMissing = missingContinuityParts(scene.videoPrompt, scene, blueprint);
    const videoLabels = videoMissing.map((p) => p.label);
    if (videoLabels.length > 0) {
      issues.push({
        sceneId: scene.id,
        sceneIndex: index,
        message: `${label} video prompt is missing locked details: ${videoLabels.join(", ")}.`,
      });
    }
  });

  return issues;
}
