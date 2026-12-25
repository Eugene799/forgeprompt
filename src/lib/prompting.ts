import type { ProjectSettings, Scene, VideoDirection } from "./types";
import { cap } from "./format.ts";

const VARIATION_ANGLES = [
  "low-angle hero framing with strong foreground depth",
  "over-the-shoulder perspective with a shallow depth of field",
  "wide establishing view with layered foreground, midground, and background",
  "symmetrical centered composition with leading lines toward the subject",
  "tight framing with negative space that isolates the subject",
];

function shotFor(cameraMovement: string): string {
  const m = cameraMovement.toLowerCase();
  if (m.includes("aerial") || m.includes("crane")) return "high wide aerial framing";
  if (m.includes("close") || m.includes("zoom")) return "medium close-up framing";
  if (m.includes("over-the-shoulder")) return "over-the-shoulder medium framing";
  if (m.includes("pull-back") || m.includes("wide") || m.includes("establishing")) return "wide establishing framing";
  return "cinematic medium framing";
}

function lightingFor(settings: ProjectSettings): string {
  const style = settings.style.toLowerCase();
  const mood = settings.mood.toLowerCase();
  if (mood === "mysterious" || mood === "tense") return "low-key dramatic lighting with deep shadows and a cool rim light";
  if (mood === "uplifting" || mood === "hopeful") return "warm golden-hour light with soft highlights";
  if (mood === "epic") return "volumetric beams of light cutting through atmosphere";
  if (mood === "playful") return "bright even light with clean saturated color";
  if (style === "documentary") return "natural available light, realistic exposure";
  if (style === "commercial") return "polished studio-grade key and fill lighting";
  return "cinematic lighting with strong contrast and soft volumetric haze";
}

export function styleFor(settings: ProjectSettings): string {
  switch (settings.style.toLowerCase()) {
    case "cinematic":
      return "cinematic film still, anamorphic lens flare, rich color grading, fine film grain";
    case "photorealistic":
      return "photorealistic, 35mm photography, natural textures, sharp fine detail";
    case "animated":
    case "illustrated":
      return "detailed digital illustration, expressive linework, painterly layered backgrounds";
    case "documentary":
      return "documentary photography, candid real-world detail, natural color";
    case "science fiction":
      return "science-fiction concept art, futuristic detail, atmospheric haze, scale cues";
    case "commercial":
      return "high-end commercial photography, clean polish, premium product finish";
    case "3d":
      return "3D render, soft global illumination, detailed materials, clean anti-aliased edges";
    default:
      return "cinematic film still, rich color grading, fine film grain";
  }
}

const IMAGE_FORMAT_NOTES: Record<string, string> = {
  universal: "Write a detailed descriptive prompt and end with 'Aspect ratio {ratio}.'",
  flux: "Write a natural-language descriptive prompt for FLUX (no parameters) and end with 'Aspect ratio {ratio}.'",
  midjourney: "Write a descriptive prompt for Midjourney and end with ' --ar {ratio} --style raw'.",
  "stable-diffusion":
    "Write a positive prompt for Stable Diffusion, then a blank line, a 'Negative prompt: ...' line, then a 'Settings: steps 30, CFG scale 7, aspect ratio {ratio}' line.",
  "gpt-image":
    "Write a plain-language instruction for GPT Image that starts with 'Create a {ratio} image.' and asks for no text or watermarks in the frame.",
};

const VIDEO_FORMAT_NOTES: Record<string, string> = {
  universal:
    "Write one paragraph that starts with the camera movement, then subject and action, then 'Environment: ...', 'Lighting: ...', 'Timing: ...', 'Transition: ...', and 'Sound: ...'.",
  runway:
    "Write one concise paragraph for Runway: camera movement first, then subject and action, then environment and lighting. No sound or transition lines.",
  wan: "Write one paragraph for Wan: camera movement, subject and action, environment, lighting, then 'Timing: ...' and a short motion note. No sound line.",
  ltx: "Write one paragraph for LTX: start with the environment, then the camera movement, the subject focus, lighting, timing, and end with 'Style: ...'.",
};

/** Format instruction for an AI-written image prompt for the selected generator. */
export function imageFormatNote(model: string, ratio: string): string {
  return (IMAGE_FORMAT_NOTES[model] ?? IMAGE_FORMAT_NOTES.universal).replaceAll("{ratio}", ratio);
}

/** Format instruction for an AI-written video prompt for the selected generator. */
export function videoFormatNote(model: string): string {
  return VIDEO_FORMAT_NOTES[model] ?? VIDEO_FORMAT_NOTES.universal;
}

/** Builds an image prompt for the scene, adapted to the selected image model. */
export function buildImagePrompt(scene: Scene, settings: ProjectSettings, variation = 0): string {
  const ratio = settings.aspectRatio;
  const angle = VARIATION_ANGLES[Math.abs(variation) % VARIATION_ANGLES.length];
  const description = (scene.description || scene.title || settings.idea)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");
  const core = `${cap(description)}. Shot: ${shotFor(scene.cameraMovement)}. Composition: ${angle}. Lighting: ${lightingFor(settings)}. Mood: ${settings.mood.toLowerCase()}. Style: ${styleFor(settings)}.`;

  switch (settings.targetImageModel) {
    case "midjourney":
      return `${core} --ar ${ratio} --style raw`;
    case "stable-diffusion":
      return `${core}, masterpiece, best quality, ultra-detailed, sharp focus\n\nNegative prompt: cartoon, blurry, low quality, deformed hands, extra limbs, watermark, text, logo\n\nSettings: steps 30, CFG scale 7, aspect ratio ${ratio}`;
    case "gpt-image":
      return `Create a ${ratio} image. ${core} Keep the frame free of text, captions, and watermarks.`;
    case "flux":
      return `${core} Aspect ratio ${ratio}.`;
    default:
      return `${core} Aspect ratio ${ratio}.`;
  }
}

const SD_NEGATIVE_PROMPT = "cartoon, blurry, low quality, deformed hands, extra limbs, watermark, text, logo";

/**
 * Makes an AI-written image prompt match the formatting rules of the selected target
 * generator. Use this on model-written variations; template prompts are already formatted.
 */
export function enforceImagePromptFormat(prompt: string, settings: ProjectSettings): string {
  const ratio = settings.aspectRatio;
  const text = (prompt || "").trim();
  if (!text) return text;

  switch (settings.targetImageModel) {
    case "midjourney": {
      const base = text.replace(/\s*--(?:ar|aspect|style)\s+\S+/gi, "").trim();
      return `${base} --ar ${ratio} --style raw`;
    }
    case "stable-diffusion": {
      let positive = text;
      let negative = SD_NEGATIVE_PROMPT;
      const negIdx = text.search(/\bnegative\s+prompt\s*:/i);
      if (negIdx !== -1) {
        positive = text.slice(0, negIdx).trim();
        const rest = text.slice(negIdx).replace(/^negative\s+prompt\s*:\s*/i, "");
        const custom = rest.split(/\bnegative\s+prompt\s*:|\bsettings\s*:|\n\s*\n/i)[0].trim().replace(/\s+/g, " ");
        if (custom) negative = custom;
      } else {
        const settingsIdx = text.search(/\bsettings\s*:/i);
        if (settingsIdx !== -1) positive = text.slice(0, settingsIdx).trim();
      }
      positive = positive.replace(/[\s,]+$/, "");
      if (!positive) positive = text;
      return `${positive}\n\nNegative prompt: ${negative}\n\nSettings: steps 30, CFG scale 7, aspect ratio ${ratio}`;
    }
    case "gpt-image": {
      if (/^create\b/i.test(text) && text.includes(ratio)) return text;
      const body = text.replace(/^create\b[^.\n]*\.\s*/i, "").trim();
      return `Create a ${ratio} image. ${body}`;
    }
    case "flux":
    case "universal":
    default: {
      if (/aspect ratio/i.test(text)) return text;
      return `${text.replace(/[.\s]+$/, "")}. Aspect ratio ${ratio}.`;
    }
  }
}

/**
 * Light safety net for AI-written video prompts: adds only the labeled parts that the
 * selected target video generator expects and that are missing from the reply.
 * Existing wording is never removed.
 */
export function enforceVideoPromptFormat(prompt: string, direction: VideoDirection, settings: ProjectSettings): string {
  const text = (prompt || "").trim();
  if (!text) return text;
  const add = (base: string, extra: string) => `${base.replace(/[.\s]+$/, "")}. ${extra}`;

  switch (settings.targetVideoModel) {
    case "runway":
      return text;
    case "wan": {
      let out = text;
      if (!/\btiming\s*:/i.test(out)) {
        const timing = sentence(direction.timing);
        if (timing) out = add(out, `Timing: ${timing}`);
      }
      if (!/\bmotion notes?\s*:/i.test(out)) {
        out = add(out, "Motion notes: keep character and background motion smooth and physically believable.");
      }
      return out;
    }
    case "ltx": {
      if (/\bstyle\s*:/i.test(text)) return text;
      return add(text, `Style: ${settings.style.toLowerCase()}, ${settings.aspectRatio} frame.`);
    }
    case "universal":
    default: {
      let out = text;
      const parts: [RegExp, string, string][] = [
        [/\benvironment\s*:/i, "Environment", direction.environment],
        [/\blighting\s*:/i, "Lighting", direction.lighting],
        [/\btiming\s*:/i, "Timing", direction.timing],
        [/\btransition\s*:/i, "Transition", direction.transition],
        [/\bsound\s*:/i, "Sound", direction.sound],
      ];
      for (const [pattern, label, value] of parts) {
        const part = sentence(value);
        if (part && !pattern.test(out)) out = add(out, `${label}: ${part}`);
      }
      return out;
    }
  }
}

function sentence(s: string): string {
  const t = s.trim();
  if (!t) return "";
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Builds an image-to-video prompt from the structured direction, adapted to the selected video model. */
export function buildVideoPrompt(dir: VideoDirection, settings: ProjectSettings, variation = 0): string {
  const camera = sentence(dir.camera);
  const subject = sentence(`${cap(dir.subject)} ${dir.action}`.trim());
  const environment = sentence(dir.environment);
  const lighting = sentence(dir.lighting);
  const timing = sentence(dir.timing);
  const transition = sentence(dir.transition);
  const sound = sentence(dir.sound);
  const alt = variation % 2 === 1 ? " Add subtle parallax and a slight handheld drift for a more organic feel." : "";

  switch (settings.targetVideoModel) {
    case "runway":
      return `${camera} ${subject} ${environment} ${lighting}${alt}`.replace(/\s+/g, " ").trim();
    case "wan":
      return `${camera} ${subject} ${environment} ${lighting} Timing: ${timing} Motion notes: keep character and background motion smooth and physically believable.${alt}`.replace(/\s+/g, " ").trim();
    case "ltx":
      return `${environment} ${camera} The shot focuses on ${subject.replace(/^The shot focuses on /i, "")} ${lighting} ${timing} Style: ${settings.style.toLowerCase()}, ${settings.aspectRatio} frame.${alt}`.replace(/\s+/g, " ").trim();
    default:
      return `${camera} ${subject} Environment: ${environment} Lighting: ${lighting} Timing: ${timing} Transition: ${transition} Sound: ${sound}${alt}`.replace(/\s+/g, " ").trim();
  }
}

export function videoDirectionBlock(dir: VideoDirection): string {
  return [
    `Subject: ${dir.subject}`,
    `Action: ${dir.action}`,
    `Camera: ${dir.camera}`,
    `Environment: ${dir.environment}`,
    `Lighting: ${dir.lighting}`,
    `Timing: ${dir.timing}`,
    `Transition: ${dir.transition}`,
    `Sound: ${dir.sound}`,
  ].join("\n");
}

export function emptyDirection(): VideoDirection {
  return {
    subject: "",
    action: "",
    camera: "",
    environment: "",
    lighting: "",
    timing: "",
    transition: "",
    sound: "",
  };
}
