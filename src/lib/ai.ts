import type { Blueprint, ProjectSettings, Scene, VideoDirection } from "./types";
import {
  applyContinuityToPrompts,
  continuityBlock,
  withContinuityImagePrompt,
  withContinuityVideoPrompt,
} from "./continuity.ts";
import {
  guidedLocalBlueprint,
  guidedScenePrompts,
  localBlueprint,
  normalizeBlueprint,
  regenerateScenePrompts,
} from "./local";
import {
  enforceImagePromptFormat,
  enforceVideoPromptFormat,
  imageFormatNote,
  videoFormatNote,
} from "./prompting";
import { contentType, optionLabel, IMAGE_MODELS, VIDEO_MODELS } from "./options";
import { OLLAMA_DEFAULT_MODEL, OLLAMA_HOST, ollamaChat, ollamaConfigured } from "./ollama";

export type WriterProvider = "ollama" | "openai" | "local";
export type RemoteProvider = "ollama" | "openai";
export type ScenePromptKind = "image" | "video" | "both";

export type AiErrorCode =
  | "not_configured"
  | "auth"
  | "plan"
  | "model_not_found"
  | "rate_limit"
  | "timeout"
  | "network"
  | "bad_reply"
  | "server";

/**
 * A failure from the configured AI writer. The message is safe to show to the
 * user: it never includes API keys or request headers.
 */
export class AiWriterError extends Error {
  readonly provider: RemoteProvider;
  readonly code: AiErrorCode;
  readonly httpStatus: number;

  constructor(message: string, provider: RemoteProvider, code: AiErrorCode, httpStatus = 502) {
    super(message);
    this.name = "AiWriterError";
    this.provider = provider;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function openAiKey(): string | undefined {
  return (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || "").trim() || undefined;
}

function providerModel(provider: RemoteProvider): string {
  return provider === "ollama"
    ? process.env.OLLAMA_MODEL?.trim() || OLLAMA_DEFAULT_MODEL
    : process.env.LLM_MODEL || "gpt-4o-mini";
}

function providerName(provider: RemoteProvider): string {
  return provider === "ollama" ? "Ollama" : "The AI writer";
}

/**
 * Picks the provider for the AI writer.
 * - LLM_PROVIDER=ollama|openai|local forces one provider. If its key is missing,
 *   the call fails with a clear error instead of using a different provider.
 * - Any other value for LLM_PROVIDER is ignored, so it never silently disables the AI writer.
 * - Otherwise Ollama Cloud is used when OLLAMA_API_KEY is set.
 * - The existing OpenAI-compatible path stays available through OPENAI_API_KEY or LLM_API_KEY.
 * - The template engine is used only when no AI writer is configured, or LLM_PROVIDER=local.
 */
export function writerProvider(): WriterProvider {
  const forced = (process.env.LLM_PROVIDER || "").trim().toLowerCase();
  if (forced === "local") return "local";
  if (forced === "ollama") return "ollama";
  if (forced === "openai") return "openai";
  if (ollamaConfigured()) return "ollama";
  if (openAiKey()) return "openai";
  return "local";
}

function httpStatusOf(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    const e = err as { status?: unknown; status_code?: unknown };
    const raw = e.status ?? e.status_code;
    const n = typeof raw === "number" ? raw : Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Turns any provider failure into a clear, user-facing error. */
function mapProviderError(provider: RemoteProvider, err: unknown): AiWriterError {
  if (err instanceof AiWriterError) return err;

  const name = providerName(provider);
  const detail = messageOf(err).trim();
  const model = providerModel(provider);

  if (/timed?\s*out|timeout/i.test(detail)) {
    return new AiWriterError(`${name} did not reply in time. Try again.`, provider, "timeout");
  }

  const status = httpStatusOf(err);
  if (status === 401 || status === 403) {
    return new AiWriterError(
      provider === "ollama"
        ? "Ollama rejected the API key. Check OLLAMA_API_KEY in your project secrets."
        : "The AI writer rejected the API key. Check OPENAI_API_KEY or LLM_API_KEY.",
      provider,
      "auth",
    );
  }
  if (status === 402) {
    return new AiWriterError(
      provider === "ollama"
        ? `Ollama says the model "${model}" is not included in your plan. Choose another model or update your Ollama plan.`
        : `The AI writer says the model "${model}" is not included in your plan.`,
      provider,
      "plan",
    );
  }
  if (status === 404) {
    return new AiWriterError(
      provider === "ollama"
        ? `Ollama could not find the model "${model}". Check OLLAMA_MODEL in your project secrets.`
        : `The AI writer could not find the model "${model}". Check LLM_MODEL.`,
      provider,
      "model_not_found",
    );
  }
  if (status === 429) {
    return new AiWriterError(`${name} usage limit reached. Wait a moment, then try again.`, provider, "rate_limit");
  }
  if (status) {
    return new AiWriterError(
      `${name} request failed (HTTP ${status})${detail ? `: ${detail}` : "."}`,
      provider,
      status >= 500 ? "server" : "bad_reply",
    );
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|socket/i.test(detail) || err instanceof TypeError) {
    return new AiWriterError(
      provider === "ollama"
        ? `Could not reach Ollama at ${OLLAMA_HOST}. Check your network connection and try again.`
        : "Could not reach the AI writer. Check your network connection and try again.",
      provider,
      "network",
    );
  }
  return new AiWriterError(`${name} request failed: ${detail || "unknown error"}`, provider, "server");
}

const SYSTEM_PROMPT = `You are PromptForge, a professional film director and screenwriter.
Turn the user's idea into a complete production blueprint as strict JSON.
Return ONLY valid JSON with this exact shape:
{
  "title": string,
  "logline": string,
  "concept": string (2-4 sentences),
  "hook": string (how the piece opens),
  "plot": string[] (one short line per story beat, in order),
  "characters": [{ "name": string, "role": string, "description": string, "appearance": string, "wardrobe": string, "voice": string }],
  "continuity": {
    "style": string (locked visual style: palette, lens, lighting, and finish),
    "locations": [{ "name": string, "description": string (locked visual details of the place) }]
  },
  "scenes": [{
    "title": string,
    "description": string (one vivid visual sentence describing exactly what the camera sees),
    "characters": [string] (names of the characters on screen in this scene, copied exactly from the characters list),
    "durationSec": number,
    "dialogue": [{ "speaker": string, "line": string }],
    "narration": string (one or two spoken sentences),
    "sfx": string,
    "music": string,
    "cameraMovement": string,
    "videoDirection": {
      "subject": string,
      "action": string,
      "camera": string,
      "environment": string,
      "lighting": string,
      "timing": string,
      "transition": string,
      "sound": string
    }
  }]
}
Rules:
- The number of scenes MUST equal the requested scene count.
- The sum of durationSec MUST be close to the requested total duration.
- Keep characters and locations consistent across all scenes (same names, same wardrobe, same world).
- Give every on-screen character a clear appearance and wardrobe, and list only the characters who appear on screen in each scene's "characters" array.
- Lock the look in "continuity": one visual style phrase and one entry per location with concrete visual details.
- Write all text in the requested language.
- Do NOT include imagePrompt or videoPrompt fields; the app builds those separately.
- No markdown, no code fences, no commentary.`;

function buildUserPrompt(settings: ProjectSettings): string {
  const ct = contentType(settings.contentType);
  return [
    `Content type: ${ct.label}`,
    `Format: ${settings.format} (about ${settings.durationSec} seconds total)`,
    `Number of scenes: ${settings.sceneCount}`,
    `Narration style: ${settings.narrationStyle}`,
    `Visual style: ${settings.style}`,
    `Mood: ${settings.mood}`,
    `Aspect ratio: ${settings.aspectRatio}`,
    `Language: ${settings.language}`,
    `Idea: ${settings.idea}`,
  ].join("\n");
}

/** Parses a JSON object from a model reply, tolerating code fences or extra text. */
function parseJsonObject(raw: string): Record<string, unknown> {
  const text = (raw || "").trim();
  const candidates: string[] = [text];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error("The model reply was not valid JSON.");
}

function parseModelJson(content: string, provider: RemoteProvider): Record<string, unknown> {
  try {
    return parseJsonObject(content);
  } catch {
    throw new AiWriterError(
      `${providerName(provider)} returned a reply that could not be read as JSON. Try again.`,
      provider,
      "bad_reply",
    );
  }
}

/** Sends one chat request to the selected provider and returns the parsed JSON object. */
async function chatJson(provider: RemoteProvider, system: string, user: string, temperature: number): Promise<Record<string, unknown>> {
  if (provider === "ollama") {
    if (!ollamaConfigured()) {
      throw new AiWriterError(
        "Ollama is selected as the AI writer, but OLLAMA_API_KEY is not set. Add it to your project secrets.",
        "ollama",
        "not_configured",
        503,
      );
    }
    try {
      const { content } = await ollamaChat({
        model: providerModel("ollama"),
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        format: "json",
        temperature,
        think: false,
      });
      return parseModelJson(content, "ollama");
    } catch (err) {
      throw mapProviderError("ollama", err);
    }
  }

  const key = openAiKey();
  if (!key) {
    throw new AiWriterError(
      "The OpenAI-compatible writer is selected, but no key is set. Set OPENAI_API_KEY or LLM_API_KEY, or use LLM_PROVIDER=ollama.",
      "openai",
      "not_configured",
      503,
    );
  }
  const base = (process.env.LLM_BASE_URL || "https://api.openai.com/v1").trim().replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: providerModel("openai"),
        temperature,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(90000),
    });
  } catch (err) {
    throw mapProviderError("openai", err);
  }
  if (!res.ok) {
    throw mapProviderError("openai", Object.assign(new Error(res.statusText || "Request failed"), { status: res.status }));
  }
  try {
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return parseModelJson(data.choices?.[0]?.message?.content ?? "", "openai");
  } catch (err) {
    throw mapProviderError("openai", err);
  }
}

/** Retries once when the model returns an unusable or unreadable reply. Other errors are shown at once. */
async function retryBadReply<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AiWriterError && err.code === "bad_reply") return await fn();
    throw err;
  }
}

export async function generateBlueprint(settings: ProjectSettings): Promise<Blueprint> {
  const provider = writerProvider();
  if (provider === "local") return localBlueprint(settings);

  return retryBadReply(async () => {
    const reply = await chatJson(provider, SYSTEM_PROMPT, buildUserPrompt(settings), 0.8);
    try {
      return normalizeBlueprint(reply as Partial<Blueprint>, settings, "llm");
    } catch (err) {
      const detail = err instanceof Error ? err.message : "";
      throw new AiWriterError(
        `${providerName(provider)} returned a blueprint that could not be used${detail ? ` (${detail})` : ""}. Try again.`,
        provider,
        "bad_reply",
      );
    }
  });
}

const REVISION_SYSTEM_PROMPT = `You are PromptForge, a professional film director and screenwriter.
Revise the current production blueprint following one guidance note from the user.
Return ONLY valid JSON with this exact shape:
{
  "title": string,
  "logline": string,
  "concept": string (2-4 sentences),
  "hook": string,
  "plot": string[],
  "characters": [{ "id": string, "name": string, "role": string, "description": string, "appearance": string, "wardrobe": string, "voice": string }],
  "continuity": {
    "style": string,
    "locations": [{ "name": string, "description": string }]
  },
  "scenes": [{
    "id": string,
    "title": string,
    "description": string,
    "characters": [string] (names of the characters on screen in this scene),
    "durationSec": number,
    "dialogue": [{ "speaker": string, "line": string }],
    "narration": string,
    "sfx": string,
    "music": string,
    "cameraMovement": string,
    "videoDirection": {
      "subject": string,
      "action": string,
      "camera": string,
      "environment": string,
      "lighting": string,
      "timing": string,
      "transition": string,
      "sound": string
    }
  }]
}
Rules:
- Follow the user's rewrite guidance closely. It has priority over the other rules except the JSON shape.
- Keep every part of the current blueprint that the guidance does not ask to change: story, characters, scene order, timings, ids, and wording.
- Keep exactly the same number of scenes, keep each scene id, and keep the total duration close to the current total.
- Keep characters and locations consistent across all scenes. Keep the continuity block unless the guidance asks to change it.
- Keep each scene's "characters" list accurate for the characters on screen.
- Write all text in the requested language.
- Do NOT include imagePrompt or videoPrompt fields; the app rebuilds those separately.
- No markdown, no code fences, no commentary.`;

function compactBlueprintForRevision(bp: Blueprint): unknown {
  return {
    title: bp.title,
    logline: bp.logline,
    concept: bp.concept,
    hook: bp.hook,
    plot: bp.plot,
    characters: bp.characters,
    continuity: bp.continuity,
    scenes: bp.scenes.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.description,
      characters: (s.characterIds ?? [])
        .map((id) => bp.characters.find((c) => c.id === id)?.name)
        .filter((name): name is string => Boolean(name)),
      durationSec: s.durationSec,
      dialogue: s.dialogue,
      narration: s.narration,
      sfx: s.sfx,
      music: s.music,
      cameraMovement: s.cameraMovement,
      videoDirection: s.videoDirection,
    })),
  };
}

function buildRevisionPrompt(settings: ProjectSettings, current: Blueprint, guidance: string): string {
  const totalSec = current.scenes.reduce((sum, s) => sum + s.durationSec, 0);
  return [
    buildUserPrompt(settings),
    `Current total duration: ${totalSec} seconds`,
    "",
    "Current blueprint:",
    JSON.stringify(compactBlueprintForRevision(current)),
    "",
    "Rewrite guidance from the user (follow it closely):",
    `"""${guidance}"""`,
    "",
    "Return the complete revised blueprint as JSON. Keep the same scene count and keep each scene id.",
  ].join("\n");
}

/**
 * Rewrites the current blueprint with guidance from the user. With an AI writer the
 * current blueprint (without prompt fields) is sent with the guidance, and prompts are
 * rebuilt for the target models. With LLM_PROVIDER=local, the built-in engine applies
 * the guidance to the current blueprint and keeps existing scene prompts unless the
 * guidance changes the visuals. The full current snapshot is saved in History first.
 */
export async function generateGuidedBlueprint(
  settings: ProjectSettings,
  current: Blueprint,
  guidance: string,
): Promise<Blueprint> {
  const text = guidance.replace(/\s+/g, " ").trim();
  if (!text) return generateBlueprint(settings);
  const provider = writerProvider();
  if (provider === "local") {
    let last = guidedLocalBlueprint(current, settings, text, 0);
    for (let attempt = 0; attempt < 8; attempt++) {
      const next = guidedLocalBlueprint(current, settings, text, attempt);
      last = next;
      if (JSON.stringify(next) !== JSON.stringify(current)) return next;
    }
    return last;
  }

  return retryBadReply(async () => {
    const reply = await chatJson(provider, REVISION_SYSTEM_PROMPT, buildRevisionPrompt(settings, current, text), 0.7);
    try {
      const next = normalizeBlueprint(reply as Partial<Blueprint>, settings, "llm");
      const rawScenes = Array.isArray(reply.scenes) ? (reply.scenes as { id?: unknown; characters?: unknown }[]) : [];
      let promptsNeedRebuild = false;

      // Keep the saved scene map when an edited scene comes back without a character list.
      for (const scene of next.scenes) {
        const prev = current.scenes.find((s) => s.id === scene.id);
        const rawScene = rawScenes.find((s) => typeof s?.id === "string" && s.id === scene.id);
        if (prev?.characterIds && rawScene && !Array.isArray(rawScene.characters)) {
          scene.characterIds = prev.characterIds;
          promptsNeedRebuild = true;
        }
      }

      // A reply that leaves out part of the lock keeps the saved part instead of resetting it.
      if (current.continuity) {
        const rawContinuity =
          reply.continuity && typeof reply.continuity === "object"
            ? (reply.continuity as { style?: unknown; locations?: unknown })
            : null;
        const keepStyle = !rawContinuity || typeof rawContinuity.style !== "string" || !rawContinuity.style.trim();
        const keepLocations = !rawContinuity || !Array.isArray(rawContinuity.locations);
        if (keepStyle || keepLocations) {
          next.continuity = {
            style: keepStyle ? current.continuity.style : next.continuity?.style ?? current.continuity.style,
            locations: keepLocations
              ? current.continuity.locations
              : next.continuity?.locations ?? current.continuity.locations,
          };
          promptsNeedRebuild = true;
        }
      }
      if (promptsNeedRebuild) applyContinuityToPrompts(next, settings);
      return next;
    } catch (err) {
      const detail = err instanceof Error ? err.message : "";
      throw new AiWriterError(
        `${providerName(provider)} returned a blueprint that could not be used${detail ? ` (${detail})` : ""}. Try again.`,
        provider,
        "bad_reply",
      );
    }
  });
}

const VARIATION_SYSTEM_PROMPT = `You are PromptForge, a professional cinematographer, prompt engineer, and AI video director.
You write production-ready prompts for AI image and video generators.
Return ONLY valid JSON. No markdown, no code fences, no commentary.`;

const DIRECTION_KEYS: (keyof VideoDirection)[] = [
  "subject",
  "action",
  "camera",
  "environment",
  "lighting",
  "timing",
  "transition",
  "sound",
];

function projectContextBlock(settings: ProjectSettings, projectTitle?: string): string {
  return [
    `Project title: ${projectTitle || "Untitled"}`,
    `Original idea: ${settings.idea}`,
    `Visual style: ${settings.style}`,
    `Mood: ${settings.mood}`,
    `Aspect ratio: ${settings.aspectRatio}`,
    `Story language: ${settings.language}`,
  ].join("\n");
}

function buildImageVariationPrompt(
  scene: Scene,
  settings: ProjectSettings,
  projectTitle?: string,
  guidance?: string,
  blueprint?: Blueprint,
): string {
  const modelKey = settings.targetImageModel;
  const modelLabel = optionLabel(IMAGE_MODELS, modelKey);
  const formatNote = imageFormatNote(modelKey, settings.aspectRatio);
  const continuity = continuityBlock(scene, blueprint);
  return [
    "Write a fresh variation of the image-generation prompt for one scene of this production.",
    "",
    projectContextBlock(settings, projectTitle),
    `Target image generator: ${modelLabel}`,
    "",
    "Scene:",
    `- Title: ${scene.title}`,
    `- Description: ${scene.description}`,
    `- Camera movement: ${scene.cameraMovement || "not set"}`,
    "- Current image prompt:",
    '"""',
    scene.imagePrompt,
    '"""',
    ...(continuity ? ["", continuity] : []),
    ...(guidance
      ? [
          "",
          "User guidance for this rewrite (follow it closely):",
          `"""${guidance}"""`,
          "The guidance has priority over the variation rules, while keeping the generator format.",
        ]
      : []),
    "",
    "Rules:",
    "- Give a genuinely different take. Change the camera angle, framing, composition, depth, or lighting intent, while keeping the same subject, story beat, characters, and location.",
    "- Include every locked character look, location, and style detail above exactly as written.",
    "- Do not copy the current prompt's wording or opening. Write one ready-to-paste prompt.",
    `- Format for this generator: ${formatNote}`,
    "- Write the prompt in English (image generators work best in English).",
    '- Return ONLY JSON: { "prompt": "..." }',
  ].join("\n");
}

function buildVideoVariationPrompt(
  scene: Scene,
  settings: ProjectSettings,
  projectTitle?: string,
  guidance?: string,
  blueprint?: Blueprint,
): string {
  const modelKey = settings.targetVideoModel;
  const modelLabel = optionLabel(VIDEO_MODELS, modelKey);
  const formatNote = videoFormatNote(modelKey);
  const continuity = continuityBlock(scene, blueprint);
  return [
    "Write a fresh image-to-video variation for one scene of this production.",
    "",
    projectContextBlock(settings, projectTitle),
    `Scene duration: ${scene.durationSec} seconds`,
    `Target video generator: ${modelLabel}`,
    "",
    "Scene:",
    `- Title: ${scene.title}`,
    `- Description: ${scene.description}`,
    `- Camera movement: ${scene.cameraMovement || "not set"}`,
    "- Current video direction:",
    JSON.stringify(scene.videoDirection, null, 2),
    "- Current image-to-video prompt:",
    '"""',
    scene.videoPrompt,
    '"""',
    ...(continuity ? ["", continuity] : []),
    ...(guidance
      ? [
          "",
          "User guidance for this rewrite (follow it closely):",
          `"""${guidance}"""`,
          "The guidance has priority over the variation rules, while keeping the generator format.",
        ]
      : []),
    "",
    "Rules:",
    "- Give a genuinely different take. Choose a different camera movement and/or subject action while keeping the same story beat, characters, location, and look.",
    "- Include every locked character look, location, and style detail above exactly as written.",
    "- Do not copy the current prompt's wording or opening. Write one ready-to-paste prompt.",
    `- Format for this generator: ${formatNote}`,
    "- Write the prompt in English (video generators work best in English).",
    `- Keep the timing consistent with the ${scene.durationSec}-second scene duration.`,
    '- Every direction field below is required and must be a non-empty string. Return ONLY JSON with this shape: { "prompt": string, "subject": string, "action": string, "camera": string, "environment": string, "lighting": string, "timing": string, "transition": string, "sound": string }',
  ].join("\n");
}

function readPrompt(reply: Record<string, unknown>, provider: RemoteProvider, kind: "image" | "video"): string {
  const candidates = [reply.prompt, kind === "image" ? reply.imagePrompt : reply.videoPrompt];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  throw new AiWriterError(
    `${providerName(provider)} returned a reply without a ${kind} prompt. Try again.`,
    provider,
    "bad_reply",
  );
}

/** Reads all eight direction fields from the reply. Missing fields are an error, never silently kept. */
function readDirection(reply: Record<string, unknown>, provider: RemoteProvider): VideoDirection {
  const missing: string[] = [];
  const next = {} as Record<keyof VideoDirection, string>;
  for (const key of DIRECTION_KEYS) {
    const value = typeof reply[key] === "string" ? (reply[key] as string).trim() : "";
    if (!value) missing.push(key);
    else next[key] = value;
  }
  if (missing.length > 0) {
    throw new AiWriterError(
      `${providerName(provider)} returned a video reply without all direction fields (missing: ${missing.join(", ")}). Try again.`,
      provider,
      "bad_reply",
    );
  }
  return next;
}

export interface ScenePromptVariationInput {
  kind: ScenePromptKind;
  scene: Scene;
  settings: ProjectSettings;
  projectTitle?: string;
  variation?: number;
  guidance?: string;
  blueprint?: Blueprint;
}

export interface ScenePromptVariationResult {
  imagePrompt?: string;
  videoPrompt?: string;
  videoDirection?: VideoDirection;
  usedAi: boolean;
}

/**
 * Regenerates a single scene's image prompt, video prompt, or both.
 * - With an AI writer configured, the model writes a fresh variation.
 *   Failures throw AiWriterError; there is no silent template fallback.
 * - Image prompts are checked against the target generator's format rules.
 * - Video prompts refresh all eight direction fields from the AI reply.
 * - With LLM_PROVIDER=local or no writer configured, the template engine is used and
 *   the next variation is picked so the regenerated prompt always differs from the current one.
 */
export async function generateScenePromptVariation(input: ScenePromptVariationInput): Promise<ScenePromptVariationResult> {
  const { kind, scene, settings } = input;
  const source = input.blueprint;
  const provider = writerProvider();
  const guidance = (input.guidance || "").replace(/\s+/g, " ").trim();
  const wantsImage = kind === "image" || kind === "both";
  const wantsVideo = kind === "video" || kind === "both";

  if (provider === "local") {
    if (guidance) {
      const start = Number.isFinite(Number(input.variation)) ? Math.max(0, Math.floor(Number(input.variation))) : 0;
      let last: ReturnType<typeof guidedScenePrompts> | null = null;
      // Guided template variations can repeat, so walk forward until the result differs.
      for (let attempt = 0; attempt < 8; attempt++) {
        const fresh = guidedScenePrompts(scene, settings, kind, guidance, start + attempt, source);
        last = fresh;
        const imageSame = !wantsImage || fresh.imagePrompt === scene.imagePrompt;
        const videoSame = !wantsVideo || fresh.videoPrompt === scene.videoPrompt;
        if (!imageSame && !videoSame) {
          return {
            imagePrompt: wantsImage ? fresh.imagePrompt : undefined,
            videoPrompt: wantsVideo ? fresh.videoPrompt : undefined,
            videoDirection: wantsVideo ? fresh.videoDirection : undefined,
            usedAi: false,
          };
        }
      }
      return {
        imagePrompt: wantsImage ? last?.imagePrompt : undefined,
        videoPrompt: wantsVideo ? last?.videoPrompt : undefined,
        videoDirection: wantsVideo ? last?.videoDirection : undefined,
        usedAi: false,
      };
    }

    const start = Number.isFinite(Number(input.variation)) ? Number(input.variation) : Math.floor(Math.random() * 8) + 1;
    // Template variations repeat after a few steps, so walk forward until the result differs.
    for (let attempt = 0; attempt < 8; attempt++) {
      const fresh = regenerateScenePrompts(scene, settings, start + attempt, source);
      const imagePrompt = wantsImage ? fresh.imagePrompt : undefined;
      const videoPrompt = wantsVideo ? fresh.videoPrompt : undefined;
      const imageSame = imagePrompt !== undefined && imagePrompt === scene.imagePrompt;
      const videoSame = videoPrompt !== undefined && videoPrompt === scene.videoPrompt;
      if (!imageSame && !videoSame) return { imagePrompt, videoPrompt, usedAi: false };
    }
    // Safety tail: the template set always produces a different prompt within 8 steps.
    const fresh = regenerateScenePrompts(scene, settings, start, source);
    return {
      imagePrompt: wantsImage ? fresh.imagePrompt : undefined,
      videoPrompt: wantsVideo ? fresh.videoPrompt : undefined,
      usedAi: false,
    };
  }

  const result: ScenePromptVariationResult = { usedAi: true };

  if (wantsImage) {
    const prompt = await retryBadReply(async () => {
      const reply = await chatJson(
        provider,
        VARIATION_SYSTEM_PROMPT,
        buildImageVariationPrompt(scene, settings, input.projectTitle, guidance, source),
        0.9,
      );
      return readPrompt(reply, provider, "image");
    });
    result.imagePrompt = withContinuityImagePrompt(enforceImagePromptFormat(prompt, settings), scene, settings, source);
  }

  if (wantsVideo) {
    const fresh = await retryBadReply(async () => {
      const reply = await chatJson(
        provider,
        VARIATION_SYSTEM_PROMPT,
        buildVideoVariationPrompt(scene, settings, input.projectTitle, guidance, source),
        0.9,
      );
      const videoPrompt = readPrompt(reply, provider, "video");
      const videoDirection = readDirection(reply, provider);
      return { videoPrompt, videoDirection };
    });
    result.videoPrompt = withContinuityVideoPrompt(
      enforceVideoPromptFormat(fresh.videoPrompt, fresh.videoDirection, settings),
      scene,
      settings,
      source,
    );
    result.videoDirection = fresh.videoDirection;
  }

  return result;
}
