export interface FormatOption {
  value: string;
  label: string;
  durationSec: number;
}

export interface ContentTypeOption {
  value: string;
  label: string;
  blurb: string;
  kind: "short" | "long";
  formats: FormatOption[];
  defaultScenes: number;
}

export const CONTENT_TYPES: ContentTypeOption[] = [
  {
    value: "short-form",
    label: "Short-form video",
    blurb: "TikTok, Reels, Shorts, 15–60 second videos",
    kind: "short",
    formats: [
      { value: "15s", label: "15-second video", durationSec: 15 },
      { value: "30s", label: "30-second video", durationSec: 30 },
      { value: "60s", label: "60-second video", durationSec: 60 },
    ],
    defaultScenes: 4,
  },
  {
    value: "advertisement",
    label: "Advertisement",
    blurb: "Product ads and promos",
    kind: "short",
    formats: [
      { value: "15s", label: "15-second ad", durationSec: 15 },
      { value: "30s", label: "30-second ad", durationSec: 30 },
      { value: "60s", label: "60-second ad", durationSec: 60 },
    ],
    defaultScenes: 4,
  },
  {
    value: "music-video",
    label: "Music video",
    blurb: "Visual story for a song",
    kind: "short",
    formats: [{ value: "3min", label: "3-minute music video", durationSec: 180 }],
    defaultScenes: 6,
  },
  {
    value: "long-form",
    label: "Long-form video",
    blurb: "YouTube episodes and 5–30 minute videos",
    kind: "long",
    formats: [
      { value: "5min", label: "5-minute video", durationSec: 300 },
      { value: "10min", label: "10-minute video", durationSec: 600 },
      { value: "30min", label: "30-minute video", durationSec: 1800 },
    ],
    defaultScenes: 7,
  },
  {
    value: "documentary",
    label: "Documentary",
    blurb: "Narrated, factual storytelling",
    kind: "long",
    formats: [
      { value: "5min", label: "5-minute documentary", durationSec: 300 },
      { value: "10min", label: "10-minute documentary", durationSec: 600 },
      { value: "30min", label: "30-minute documentary", durationSec: 1800 },
    ],
    defaultScenes: 8,
  },
  {
    value: "educational",
    label: "Educational content",
    blurb: "Explainers and lessons",
    kind: "long",
    formats: [
      { value: "3min", label: "3-minute lesson", durationSec: 180 },
      { value: "5min", label: "5-minute lesson", durationSec: 300 },
      { value: "10min", label: "10-minute lesson", durationSec: 600 },
    ],
    defaultScenes: 6,
  },
  {
    value: "film",
    label: "Film",
    blurb: "Short films and feature screenplays",
    kind: "long",
    formats: [
      { value: "short-film", label: "Short film (10 minutes)", durationSec: 600 },
      { value: "feature", label: "Feature-length screenplay (90 minutes)", durationSec: 5400 },
    ],
    defaultScenes: 10,
  },
];

export const STYLES = [
  "Cinematic",
  "Photorealistic",
  "Animated",
  "Documentary",
  "Science fiction",
  "Commercial",
  "Illustrated",
  "3D",
];

export const MOODS = ["Mysterious", "Uplifting", "Dramatic", "Tense", "Hopeful", "Epic", "Playful"];

export const NARRATION_STYLES: { value: string; label: string; blurb: string }[] = [
  { value: "cinematic", label: "Cinematic", blurb: "Emotional, film-trailer delivery" },
  { value: "documentary", label: "Documentary", blurb: "Calm, factual, measured" },
  { value: "social", label: "Social media", blurb: "Fast, direct, hook-first" },
];

export const LANGUAGES = [
  "English",
  "Spanish",
  "French",
  "German",
  "Portuguese",
  "Italian",
  "Japanese",
  "Korean",
  "Hindi",
  "Arabic",
  "Chinese",
];

export const ASPECT_RATIOS = ["16:9", "9:16", "1:1"];

export const IMAGE_MODELS = [
  { value: "universal", label: "Universal prompt" },
  { value: "flux", label: "FLUX" },
  { value: "midjourney", label: "Midjourney" },
  { value: "stable-diffusion", label: "Stable Diffusion" },
  { value: "gpt-image", label: "GPT Image" },
];

export const VIDEO_MODELS = [
  { value: "universal", label: "Universal prompt" },
  { value: "runway", label: "Runway" },
  { value: "wan", label: "Wan" },
  { value: "ltx", label: "LTX" },
];

export function contentType(value: string): ContentTypeOption {
  return CONTENT_TYPES.find((c) => c.value === value) ?? CONTENT_TYPES[0];
}

export function formatOption(contentTypeValue: string, formatValue: string): FormatOption {
  const ct = contentType(contentTypeValue);
  return ct.formats.find((f) => f.value === formatValue) ?? ct.formats[0];
}

export function optionLabel(options: { value: string; label: string }[], value: string): string {
  return options.find((o) => o.value === value)?.label ?? value;
}
