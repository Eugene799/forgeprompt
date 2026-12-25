import type { Blueprint, Character, ContinuityLocation, DialogueLine, ProjectSettings, Scene, VideoDirection } from "./types";
import { buildImagePrompt, buildVideoPrompt, emptyDirection } from "./prompting.ts";
import {
  applyContinuityToPrompts,
  inferCharacterIds,
  normalizeContinuity,
  styleLockFor,
  withContinuityImagePrompt,
  withContinuityVideoPrompt,
  type ContinuitySource,
} from "./continuity.ts";
import { cap, titleCase, uid } from "./format.ts";
import { contentType, formatOption } from "./options.ts";

interface GenreProfile {
  protagonist: string;
  ally: string;
  entity: string;
  place: string;
  sfx: string;
  music: string;
  protagonistLook: string;
  protagonistWardrobe: string;
  allyLook: string;
  allyWardrobe: string;
  entityLook: string;
  entityWardrobe: string;
  placeLook: string;
}

const GENRES: Record<string, GenreProfile> = {
  scifi: {
    protagonist: "Dr. Mara Voss",
    ally: "Commander Idris Kane",
    entity: "The Custodian",
    place: "the abandoned orbital station",
    sfx: "low electrical hum, distant metallic echoes, soft data pulses",
    music: "slow synth pulse with a rising string swell",
    protagonistLook: "late 30s, sharp eyes, dark hair tied back, a calm and watchful face",
    protagonistWardrobe: "worn silver field jacket with a high collar and a glowing wrist unit",
    allyLook: "40s, broad build, short grey hair, a steady scar above one eyebrow",
    allyWardrobe: "matte navy utility suit with reinforced shoulders and a tool harness",
    entityLook: "a tall figure of pale blue light with a smooth, featureless face",
    entityWardrobe: "flowing robes of woven light and drifting particles",
    placeLook: "derelict station corridors, drifting dust, cold practical lights, and a pale blue glow",
  },
  fantasy: {
    protagonist: "Aria Vale",
    ally: "Bram Ironhand",
    entity: "The Voice Beneath",
    place: "the ancient forest citadel",
    sfx: "wind through stone arches, distant bells, crackling embers",
    music: "low strings with a lone horn theme",
    protagonistLook: "20s, braided copper hair, freckles, a determined stare",
    protagonistWardrobe: "weathered green travel cloak with leather bracers and a brass compass",
    allyLook: "50s, thick beard, heavy brow, a kind but tired smile",
    allyWardrobe: "iron-plated vest over a wool tunic, a hammer across his back",
    entityLook: "a towering shape of mist and gold light with two bright eyes",
    entityWardrobe: "a crown of floating runes and a cloak of drifting smoke",
    placeLook: "weathered stone arches, mossy steps, hanging banners, and warm torchlight",
  },
  thriller: {
    protagonist: "Detective Lena Cross",
    ally: "Officer Marcus Vale",
    entity: "The Informant",
    place: "a rain-soaked night street",
    sfx: "distant sirens, rain on asphalt, tense room tone",
    music: "pulsing bass ostinato with muted percussion",
    protagonistLook: "30s, sharp jawline, dark coat collar turned up, eyes that miss nothing",
    protagonistWardrobe: "charcoal trench coat, dark jeans, a simple silver watch",
    allyLook: "40s, stocky, close-cropped hair, a worn leather jacket",
    allyWardrobe: "navy police jacket with a badge clipped to the chest",
    entityLook: "a hooded figure with a half-lit face and gloved hands",
    entityWardrobe: "a dark hooded raincoat and a plain grey scarf",
    placeLook: "wet asphalt, neon signs, glowing shop windows, and steady rain",
  },
  romance: {
    protagonist: "Elise Harper",
    ally: "Noah Bennett",
    entity: "The Old Friend",
    place: "a quiet coastal town at sunset",
    sfx: "waves on the shore, soft cafe murmur, birds at dusk",
    music: "warm acoustic guitar with soft piano",
    protagonistLook: "late 20s, loose wavy hair, bright eyes, an easy smile",
    protagonistWardrobe: "cream knit sweater, light denim jacket, a thin gold necklace",
    allyLook: "30s, tousled dark hair, open expression, paint-stained fingers",
    allyWardrobe: "rolled-up white shirt and worn canvas apron",
    entityLook: "40s, tidy suit, patient eyes, a practiced smile",
    entityWardrobe: "tailored grey blazer over a plain white shirt",
    placeLook: "a narrow coastal street, pastel storefronts, and warm sunset light over the water",
  },
  documentary: {
    protagonist: "The Narrator",
    ally: "Dr. Amara Osei",
    entity: "The Eyewitness",
    place: "the real locations at the heart of the story",
    sfx: "natural room tone, field recordings of the location, soft wind",
    music: "restrained piano and ambient textures",
    protagonistLook: "off-camera presence with a warm, measured voice",
    protagonistWardrobe: "not shown on camera",
    allyLook: "40s, short natural hair, round glasses, an open face",
    allyWardrobe: "simple field jacket and a press badge on a lanyard",
    entityLook: "60s, weathered face, steady hands, careful eyes",
    entityWardrobe: "plain work shirt and a faded cap",
    placeLook: "real locations with natural textures, honest details, and available light",
  },
  general: {
    protagonist: "Alex Mercer",
    ally: "Jordan Reyes",
    entity: "The Stranger",
    place: "a quiet city at dusk",
    sfx: "soft city ambience, distant traffic, gentle wind",
    music: "cinematic ambient pads with a steady pulse",
    protagonistLook: "30s, dark curly hair, calm eyes, an open face",
    protagonistWardrobe: "olive field jacket over a black tee",
    allyLook: "30s, tall, short hair, a quick grin",
    allyWardrobe: "grey hoodie and a canvas messenger bag",
    entityLook: "40s, sharp features, watchful eyes, a still posture",
    entityWardrobe: "long dark coat and a plain scarf",
    placeLook: "quiet city streets at dusk, soft window light, and long shadows",
  },
};

const GENRE_KEYWORDS: Record<string, string[]> = {
  scifi: ["future", "futuristic", "space", "robot", "robots", "ai", "artificial", "civilization", "2085", "cyber", "cyberpunk", "alien", "planet", "technology", "android", "machine", "quantum", "starship", "astronaut", "sci-fi", "science fiction"],
  fantasy: ["dragon", "magic", "kingdom", "wizard", "myth", "spell", "sword", "elf", "fairy", "quest", "castle", "sorcerer"],
  thriller: ["detective", "murder", "crime", "chase", "heist", "spy", "mystery", "missing", "killer", "suspect", "investigation"],
  romance: ["love", "romance", "wedding", "heart", "dating", "relationship", "breakup", "valentine"],
  documentary: ["documentary", "history", "nature", "ocean", "wildlife", "climate", "real story", "true story", "science", "economy", "revolution"],
};

const ROLE_BEATS: { role: string; weight: number }[] = [
  { role: "Opening Hook", weight: 1.0 },
  { role: "Ordinary World", weight: 1.2 },
  { role: "First Signal", weight: 1.2 },
  { role: "Rising Action", weight: 1.3 },
  { role: "Midpoint Reveal", weight: 1.3 },
  { role: "Complication", weight: 1.2 },
  { role: "Crisis", weight: 1.2 },
  { role: "Climax", weight: 1.3 },
  { role: "Falling Action", weight: 1.0 },
  { role: "Resolution", weight: 1.0 },
];

const SHORT_BEATS: { role: string; weight: number }[] = [
  { role: "Hook", weight: 1.2 },
  { role: "Setup", weight: 1.6 },
  { role: "Turn", weight: 1.6 },
  { role: "Payoff", weight: 1.4 },
  { role: "Close", weight: 1.0 },
];

const CAMERA_CYCLE = [
  "Slow push-in on a medium shot",
  "Handheld tracking shot following from behind",
  "Wide aerial reveal drifting forward",
  "Dolly left in a slow arc around the subject",
  "Static wide shot with subtle parallax in the foreground",
  "Over-the-shoulder slow zoom toward the subject",
  "Low-angle crane up to reveal the full scale of the space",
  "Slow pull-back to reveal the wider world",
];

const STOPWORDS = new Set([
  "create", "write", "make", "build", "generate", "design", "produce", "develop", "a", "an", "the", "about", "of", "for", "that", "this", "with", "on", "in", "to", "and", "or", "story", "video", "film", "script", "screenplay", "content", "advertisement", "ad", "is", "are", "my", "our", "their", "its", "it", "as", "at", "by", "from", "into",
]);

// Match whole words so short keywords such as "ai" do not fire inside "rain" or "waits".
const GENRE_MATCHERS = Object.entries(GENRE_KEYWORDS).map(
  ([genre, words]) =>
    [genre, words.map((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"))] as const,
);

function detectGenre(idea: string): GenreProfile {
  let best = "general";
  let bestScore = 0;
  for (const [genre, patterns] of GENRE_MATCHERS) {
    const score = patterns.reduce((sum, re) => (re.test(idea) ? sum + 1 : sum), 0);
    if (score > bestScore) {
      best = genre;
      bestScore = score;
    }
  }
  return GENRES[best];
}

/** Removes filler words from the start of the idea and returns the subject clause. */
function subjectPhrase(idea: string): string {
  let s = idea.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  s = s.replace(/^(please\s+)?(create|write|make|build|generate|design|produce|develop)\s+(me\s+)?/i, "");
  s = s.replace(/^(a|an|the)\s+/i, "");
  s = s.replace(/^[^:]{0,80}?\b(about|where|of|for)\b\s*:?\s*/i, "");
  const words = s.split(" ");
  if (words.length > 18) s = words.slice(0, 18).join(" ");
  return s || idea.trim();
}

function deriveTitle(subject: string): string {
  const words = subject
    .replace(/[^\w\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w.toLowerCase()));
  const picked = words.slice(0, 5);
  if (picked.length === 0) return "Untitled Story";
  return titleCase(picked.join(" "));
}

function selectBeats(shortForm: boolean, count: number): { role: string; weight: number }[] {
  const pool = shortForm ? SHORT_BEATS : ROLE_BEATS;
  const n = Math.max(1, count);
  if (n === pool.length) return pool;
  if (n < pool.length) {
    const out: { role: string; weight: number }[] = [];
    for (let i = 0; i < n; i++) {
      const idx = Math.round((i * (pool.length - 1)) / Math.max(1, n - 1));
      out.push(pool[idx]);
    }
    return out;
  }
  const extra = n - pool.length;
  const base = [...pool];
  for (let i = 0; i < extra; i++) base.splice(2 + i, 0, { role: "Development", weight: 1.0 });
  return base;
}

function distributeDurations(weights: number[], totalSec: number): number[] {
  const safeTotal = Math.max(1, Math.round(totalSec));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (w / sum) * safeTotal);
  const floors = raw.map((v) => Math.floor(v));
  let remainder = safeTotal - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; remainder > 0 && order.length > 0; k++, remainder--) {
    floors[order[k % order.length].i] += 1;
  }
  return floors.map((v) => Math.max(1, v));
}

interface Ctx {
  subject: string;
  lead: string;
  ally: string;
  entity: string;
  place: string;
  genre: GenreProfile;
  settings: ProjectSettings;
  shortForm: boolean;
}

function narrationFor(role: string, ctx: Ctx): string {
  const { subject, settings } = ctx;
  const social = settings.narrationStyle === "social";
  const doc = settings.narrationStyle === "documentary" || settings.contentType === "documentary";
  const map: Record<string, string> = {
    "Opening Hook": doc ? `This is a story about ${subject}.` : `This is a story about ${subject}. It starts where no one expected.`,
    Hook: social ? `${cap(subject)}. Wait for the twist.` : `This is a story about ${subject}. It starts where no one expected.`,
    "Ordinary World": `The world is calm, but something is shifting beneath the surface.`,
    Setup: `At first, everything looks normal. Then one detail changes everything.`,
    "First Signal": `Then a clue appears — small, strange, and impossible to ignore.`,
    "Rising Action": `Each step forward reveals more than the last. The stakes grow with every choice.`,
    Development: `The path widens. New details connect, and the picture becomes clearer.`,
    "Midpoint Reveal": `Everything changes when the truth finally comes into view.`,
    Turn: `And then the story turns. What looked simple is not simple at all.`,
    Complication: `The path ahead splits. Trust is tested, and time runs short.`,
    Crisis: `At the darkest moment, the cost of the journey becomes clear.`,
    Climax: `This is where it all lands. One decision decides everything.`,
    Payoff: `The answer finally arrives — and it changes how you see the whole story.`,
    "Falling Action": `The dust settles. What remains is smaller, quieter, and changed forever.`,
    Resolution: `In the end, the journey returns to where it began — but nothing is the same.`,
    Close: social ? `Follow for more stories like this.` : `One idea. One story. Every scene, ready to make.`,
  };
  return map[role] ?? `The story of ${subject} moves forward.`;
}

function dialogueFor(role: string, ctx: Ctx): DialogueLine[] {
  if (ctx.settings.contentType === "music-video") return [];
  if (ctx.settings.contentType === "documentary" || ctx.settings.contentType === "educational") return [];
  if (ctx.settings.contentType === "advertisement") {
    const ads: Record<string, string[]> = {
      Setup: ["Every day, you ask for more."],
      Turn: ["This is what more feels like."],
      Payoff: ["Built for the way you live."],
      Close: ["Start today."],
      "First Signal": ["Meet the next chapter."],
    };
    return (ads[role] ?? []).map((line) => ({ speaker: "Voice-over", line }));
  }
  const map: Record<string, DialogueLine[]> = {
    "Ordinary World": [
      { speaker: ctx.lead, line: "Something feels different tonight." },
      { speaker: ctx.ally, line: "You're overthinking it. Nothing ever changes here." },
    ],
    Setup: [{ speaker: ctx.lead, line: "Something feels different tonight." }],
    "First Signal": [
      { speaker: ctx.lead, line: "Look at this. It shouldn't be possible." },
      { speaker: ctx.ally, line: "Then we need to be careful." },
    ],
    "Rising Action": [
      { speaker: ctx.lead, line: "We're close. I can feel it." },
      { speaker: ctx.ally, line: "Close to what? Say it plainly." },
    ],
    "Midpoint Reveal": [
      { speaker: ctx.entity, line: "You were never meant to find this place." },
      { speaker: ctx.lead, line: "Then why did you leave a trail?" },
    ],
    Complication: [
      { speaker: ctx.ally, line: "If we go further, there is no way back." },
      { speaker: ctx.lead, line: "There was never a way back." },
    ],
    Crisis: [
      { speaker: ctx.entity, line: "Turn around. While you still can." },
      { speaker: ctx.lead, line: "No. Not this time." },
    ],
    Climax: [
      { speaker: ctx.lead, line: "It ends here." },
      { speaker: ctx.entity, line: "It began here." },
    ],
    Turn: [{ speaker: ctx.lead, line: "So that's what it was all along." }],
    Resolution: [
      { speaker: ctx.lead, line: "It's over." },
      { speaker: ctx.ally, line: "No. It's just beginning." },
    ],
    Payoff: [{ speaker: ctx.lead, line: "So that's what it was all along." }],
  };
  return map[role] ?? [];
}

function descriptionFor(role: string, ctx: Ctx): string {
  const { subject, lead, ally, entity, place, settings, shortForm } = ctx;
  const map: Record<string, string> = {
    "Opening Hook": `A striking opening image in ${place}: the first hint of ${subject} breaks the stillness.`,
    Hook: `A striking opening image in ${place}, with a bold visual tied to ${subject} that stops the scroll.`,
    "Ordinary World": `${lead} moves through ${place}, unaware that everything is about to change.`,
    Setup: `${lead} is in ${place}, and the day looks ordinary — until one small detail raises a question.`,
    "First Signal": `A strange detail catches ${lead}'s eye: the first real clue tied to ${subject}.`,
    "Rising Action": `${lead} follows the trail deeper, and each step raises the stakes around ${subject}.`,
    Development: `${lead} and ${ally} piece together the next part of the puzzle in ${place}.`,
    "Midpoint Reveal": `The truth comes into focus in a single powerful reveal: ${subject} is far bigger than anyone believed.`,
    Turn: `The story flips as ${lead} sees the real meaning behind ${subject} for the first time.`,
    Complication: `${lead} faces a hard choice as ${ally} pushes back and time runs short.`,
    Crisis: `At the lowest point, ${lead} stands alone against ${entity}, and the cost becomes clear.`,
    Climax: `The confrontation peaks as ${lead} makes the one decision that changes everything.`,
    Payoff: `The build-up lands in a clear, satisfying visual that answers the opening question about ${subject}.`,
    "Falling Action": `Silence returns to ${place}. ${lead} looks back at what was lost and what was saved.`,
    Resolution: `A final wide shot closes the story of ${subject}, leaving one clear, lasting image.`,
    Close: shortForm
      ? `A clean closing frame of ${lead} in ${place}, with space for a final line or call to action.`
      : `A final wide frame of ${place}, calm and resolved, under a ${settings.mood.toLowerCase()} sky.`,
  };
  return map[role] ?? `${lead} continues the journey through ${place}, driven by ${subject}.`;
}

function actionFor(role: string, ctx: Ctx): { subject: string; action: string } {
  const map: Record<string, { action: string }> = {
    "Opening Hook": { action: "stands still as the light shifts around them" },
    Hook: { action: "turns toward the first sign of movement" },
    "Ordinary World": { action: "walks slowly through the space, looking around" },
    Setup: { action: "pauses mid-step as a small detail catches their eye" },
    "First Signal": { action: "leans in toward the clue and reaches out carefully" },
    "Rising Action": { action: "moves forward with purpose as the environment reacts" },
    Development: { action: "studies the new evidence and gestures to the others" },
    "Midpoint Reveal": { action: "steps back as the full scale of the reveal is shown" },
    Turn: { action: "turns toward the camera as the realization lands" },
    Complication: { action: "hesitates, then presses on against the warning" },
    Crisis: { action: "stands alone, breathing hard, facing the obstacle" },
    Climax: { action: "makes a decisive move as everything converges" },
    Payoff: { action: "looks up as the answer becomes clear" },
    "Falling Action": { action: "stands in the quiet aftermath, looking back" },
    Resolution: { action: "walks away as the camera slowly pulls back" },
    Close: { action: "holds a final steady pose for the closing frame" },
  };
  return { subject: ctx.lead, action: (map[role] ?? { action: "moves through the scene with purpose" }).action };
}

function buildScene(role: string, durationSec: number, index: number, ctx: Ctx): Scene {
  const { settings, genre } = ctx;
  const cameraMovement = CAMERA_CYCLE[index % CAMERA_CYCLE.length];
  const description = descriptionFor(role, ctx);
  const { subject, action } = actionFor(role, ctx);
  const lead = ctx.lead;

  const direction: VideoDirection = {
    subject: settings.contentType === "documentary" ? `the location and its details in ${genre.place}` : `${subject} (${ctx.genre.protagonist === ctx.lead ? "the protagonist" : lead}) in ${ctx.place}`,
    action,
    camera: `${cameraMovement} toward the subject`,
    environment: `Subtle natural motion in ${ctx.place}: drifting dust or mist, shifting light, gentle background movement`,
    lighting: `Lighting shifts gradually across the shot with a ${settings.mood.toLowerCase()} feel, keeping the ${settings.style.toLowerCase()} look`,
    timing: `${durationSec} seconds, ${durationSec <= 8 ? "quick and punchy" : "steady build with a short hold on the final beat"}`,
    transition: index === 0 ? "Open from black with a soft fade-in" : index % 2 === 0 ? "Smooth cross dissolve into the next scene" : "Cut on motion into the next scene",
    sound: `${genre.sfx}; ${settings.contentType === "documentary" ? "clear narration over the top" : "dialogue and narration sit above the ambience"}`,
  };

  const scene: Scene = {
    id: uid("scn"),
    title: role,
    description,
    durationSec,
    dialogue: dialogueFor(role, ctx),
    narration: narrationFor(role, ctx),
    sfx: cap(genre.sfx),
    music: cap(genre.music),
    cameraMovement,
    imagePrompt: "",
    videoPrompt: "",
    videoDirection: direction,
  };
  scene.imagePrompt = buildImagePrompt(scene, settings, index);
  scene.videoPrompt = buildVideoPrompt(direction, settings, index);
  return scene;
}

export function localBlueprint(settings: ProjectSettings): Blueprint {
  const idea = settings.idea.trim();
  const subject = subjectPhrase(idea);
  const ct = contentType(settings.contentType);
  const shortForm = ct.kind === "short";
  const fmt = formatOption(settings.contentType, settings.format);
  const totalSec = settings.durationSec || fmt.durationSec;
  const genre = detectGenre(idea);
  const lead = settings.contentType === "documentary" || settings.contentType === "educational" ? "The Narrator" : genre.protagonist;
  const ctx: Ctx = {
    subject,
    lead,
    ally: genre.ally,
    entity: genre.entity,
    place: genre.place,
    genre,
    settings,
    shortForm,
  };

  const beats = selectBeats(shortForm, settings.sceneCount || ct.defaultScenes);
  const durations = distributeDurations(beats.map((b) => b.weight), totalSec);
  const scenes = beats.map((b, i) => buildScene(b.role, durations[i], i, ctx));
  const title = deriveTitle(subject);

  const characters: Character[] = [
    {
      id: uid("chr"),
      name: genre.protagonist,
      role: "Protagonist",
      description: `The center of the story. ${cap(genre.protagonist)} carries the journey tied to ${subject}.`,
      appearance: genre.protagonistLook,
      wardrobe: genre.protagonistWardrobe,
      voice: settings.narrationStyle === "social" ? "Direct, quick, conversational" : "Clear, grounded, quietly determined",
    },
    {
      id: uid("chr"),
      name: genre.ally,
      role: "Ally",
      description: "The trusted partner who questions the plan and keeps the protagonist honest.",
      appearance: genre.allyLook,
      wardrobe: genre.allyWardrobe,
      voice: "Warm, steady, a little dry",
    },
  ];
  if (!shortForm || genresWithEntity(settings.contentType)) {
    characters.push({
      id: uid("chr"),
      name: genre.entity,
      role: "Antagonist / Force",
      description: "The opposing presence that raises the pressure and defines the stakes.",
      appearance: genre.entityLook,
      wardrobe: genre.entityWardrobe,
      voice: "Calm, low, measured",
    });
  }

  const location: ContinuityLocation = {
    id: uid("loc"),
    name: genre.place,
    description: genre.placeLook,
  };
  const blueprint: Blueprint = {
    title,
    logline: `A ${settings.style.toLowerCase()} ${ct.label.toLowerCase()} about ${subject}.`,
    concept: `This ${ct.label.toLowerCase()} explores ${subject}. It opens with a strong visual hook, builds through clear story beats, and closes on a memorable final image. The tone is ${settings.mood.toLowerCase()} and the look is ${settings.style.toLowerCase()}.`,
    hook: `Open on a striking image tied to ${subject}, then cut to black on the line that sets up the question the story will answer.`,
    plot: beats.map((b) => `${b.role}: ${descriptionFor(b.role, ctx)}`),
    characters,
    scenes,
    generatedBy: "local",
    continuity: { style: styleLockFor(settings), locations: [location] },
  };
  for (const scene of blueprint.scenes) {
    scene.characterIds = inferCharacterIds(scene, blueprint.characters);
  }
  applyContinuityToPrompts(blueprint, settings);
  return blueprint;
}

function genresWithEntity(contentTypeValue: string): boolean {
  return contentTypeValue === "film" || contentTypeValue === "long-form" || contentTypeValue === "music-video";
}

function str(v: unknown, fallback = ""): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return fallback;
}

function num(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Normalizes a blueprint returned by an AI writer into a safe shape.
 * Missing optional text fields become empty, never template-engine content.
 * A reply without usable scenes is rejected so the caller can show a clear error.
 * Image and video prompts are rebuilt from the scene content for the selected models.
 */
export function normalizeBlueprint(
  raw: unknown,
  settings: ProjectSettings,
  generatedBy: Blueprint["generatedBy"],
): Blueprint {
  const fmt = formatOption(settings.contentType, settings.format);
  const totalSec = settings.durationSec || fmt.durationSec;
  const subject = subjectPhrase(settings.idea);
  const rawObj = (raw && typeof raw === "object" ? raw : {}) as {
    title?: unknown;
    logline?: unknown;
    concept?: unknown;
    hook?: unknown;
    plot?: unknown;
    characters?: unknown;
    scenes?: unknown;
    continuity?: unknown;
  };

  const rawScenes: Partial<Scene>[] = Array.isArray(rawObj.scenes) ? (rawObj.scenes as Partial<Scene>[]) : [];
  if (rawScenes.length === 0) {
    throw new Error("the reply did not include any scenes");
  }
  const sceneCount = rawScenes.length;

  // Use the model's relative pacing when its total is close, otherwise split evenly.
  const rawDurations = rawScenes.map((s) => num(s?.durationSec, 0));
  const sumRaw = rawDurations.reduce((a, b) => a + b, 0);
  let durations: number[];
  if (sumRaw > 0 && Math.abs(sumRaw - totalSec) / totalSec < 0.35) {
    const valid = rawDurations.filter((d) => d > 0);
    const mean = sumRaw / valid.length;
    durations = distributeDurations(
      rawDurations.map((d) => (d > 0 ? d : mean)),
      totalSec,
    );
  } else {
    durations = distributeDurations(new Array(sceneCount).fill(1), totalSec);
  }

  const scenes: Scene[] = rawScenes.map((s, i) => {
    if (!s || typeof s !== "object") throw new Error(`scene ${i + 1} is not valid`);
    const description = str(s.description);
    if (!description) throw new Error(`scene ${i + 1} has no description`);

    const title = str(s.title) || `Scene ${i + 1}`;
    const durationSec = Math.max(1, durations[i] ?? Math.round(totalSec / sceneCount));
    const cameraMovement = str(s.cameraMovement) || "Slow cinematic push-in";
    const dirIn = (s.videoDirection ?? {}) as Partial<VideoDirection>;
    const direction: VideoDirection = {
      subject: str(dirIn.subject) || `the main subject of "${title}"`,
      action: str(dirIn.action) || "moves through the scene",
      camera: str(dirIn.camera) || `${cameraMovement} toward the subject`,
      environment: str(dirIn.environment) || "Gentle ambient motion in the background",
      lighting: str(dirIn.lighting) || `${settings.style} lighting with a ${settings.mood.toLowerCase()} feel`,
      timing: str(dirIn.timing) || `${durationSec} seconds`,
      transition: str(dirIn.transition) || "Cut to the next scene",
      sound: str(dirIn.sound) || "Ambient sound that fits the location",
    };
    const dialogueIn: unknown[] = Array.isArray(s.dialogue) ? (s.dialogue as unknown[]) : [];
    const dialogue: DialogueLine[] = dialogueIn
      .map((d): DialogueLine => {
        if (typeof d === "string") {
          const m = d.match(/^([^:]{1,40}):\s*(.+)$/);
          return m ? { speaker: m[1].trim(), line: m[2].trim() } : { speaker: "Voice", line: d.trim() };
        }
        const obj = (d ?? {}) as Partial<DialogueLine>;
        return { speaker: str(obj.speaker, "Voice"), line: str(obj.line) };
      })
      .filter((d) => d.line);

    const scene: Scene = {
      id: str(s.id) || uid("scn"),
      title,
      description,
      durationSec,
      dialogue,
      narration: str(s.narration),
      sfx: str(s.sfx),
      music: str(s.music),
      cameraMovement,
      imagePrompt: "",
      videoPrompt: "",
      videoDirection: direction,
    };
    scene.imagePrompt = buildImagePrompt(scene, settings, i);
    scene.videoPrompt = buildVideoPrompt(direction, settings, i);
    return scene;
  });

  const charsIn: unknown[] = Array.isArray(rawObj.characters) ? rawObj.characters : [];
  const characters: Character[] = charsIn
    .map((c, i): Character => {
      const obj = (c ?? {}) as Partial<Character>;
      return {
        id: str(obj.id) || uid("chr"),
        name: str(obj.name) || `Character ${i + 1}`,
        role: str(obj.role) || "Supporting",
        description: str(obj.description),
        appearance: str(obj.appearance),
        wardrobe: str(obj.wardrobe),
        voice: str(obj.voice),
      };
    })
    .filter((c) => c.name);

  const rawPlot = rawObj.plot;
  const plot: string[] = Array.isArray(rawPlot)
    ? rawPlot.map((p) => str(p)).filter(Boolean)
    : typeof rawPlot === "string"
      ? rawPlot.split(/\n+/).map((p) => p.replace(/^[-*\d.\s]+/, "").trim()).filter(Boolean)
      : [];

  // Keep unique scene ids
  const seen = new Set<string>();
  for (const sc of scenes) {
    while (seen.has(sc.id)) sc.id = uid("scn");
    seen.add(sc.id);
  }

  const continuity = normalizeContinuity(rawObj.continuity, settings);
  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const rawScene = rawScenes[i] as { characters?: unknown } | undefined;
    if (!Array.isArray(rawScene?.characters)) {
      scene.characterIds = inferCharacterIds(scene, characters);
      continue;
    }
    const matched = rawScene.characters
      .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
      .map((name) => characters.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())?.id)
      .filter((id): id is string => Boolean(id));
    // An explicit empty list means no character is on screen in this scene.
    scene.characterIds = Array.from(new Set(matched));
  }
  const blueprint: Blueprint = {
    title: str(rawObj.title) || deriveTitle(subject),
    logline: str(rawObj.logline),
    concept: str(rawObj.concept),
    hook: str(rawObj.hook),
    plot,
    characters,
    scenes,
    generatedBy,
    continuity,
  };
  applyContinuityToPrompts(blueprint, settings);
  return blueprint;
}

/** Rebuilds one or both prompts for a scene with a variation. */
export function regenerateScenePrompts(
  scene: Scene,
  settings: ProjectSettings,
  variation: number,
  source?: ContinuitySource,
): Pick<Scene, "imagePrompt" | "videoPrompt"> {
  return {
    imagePrompt: withContinuityImagePrompt(buildImagePrompt(scene, settings, variation), scene, settings, source),
    videoPrompt: withContinuityVideoPrompt(
      buildVideoPrompt(scene.videoDirection ?? emptyDirection(), settings, variation),
      scene,
      settings,
      source,
    ),
  };
}

// ---------------------------------------------------------------------------
// Guided rewrites (built-in template engine)
// ---------------------------------------------------------------------------

type GuidanceTone = "dark" | "warm" | "epic" | "playful";
type GuidanceFraming = "close" | "wide" | "aerial" | "symmetrical" | "over-shoulder";
type GuidanceCamera = "close" | "wide" | "aerial" | "orbit" | "handheld" | "static" | "pull-back";

interface GuidanceTraits {
  tone: GuidanceTone | null;
  framing: GuidanceFraming | null;
  camera: GuidanceCamera | null;
  pace: "faster" | "slower" | null;
  environment: string | null;
  quiet: boolean;
  shorten: boolean;
  twist: boolean;
  hook: boolean;
}

const TONE_PATTERNS: [RegExp, GuidanceTone][] = [
  [/\b(dark(er)?|moodier|moody|tense|grittier|gritty|ominous|sinister|scarier|scary|horror|noir|suspense|suspenseful|dramatic)\b/i, "dark"],
  [/\b(brighter|bright|warmer|warm|hopeful|uplifting|lighter|cheerful|joyful)\b/i, "warm"],
  [/\b(epic|grand|massive|huge)\b/i, "epic"],
  [/\b(playful|fun|funny|comedy|comedic|whimsical|quirky)\b/i, "playful"],
];

const FRAMING_PATTERNS: [RegExp, GuidanceFraming][] = [
  [/\b(close-?up|closer|tight(er)?|intimate|zoom in|zoom-in)\b/i, "close"],
  [/\b(aerial|drone|birds?-eye|bird'?s?-eye|overhead)\b/i, "aerial"],
  [/\b(symmetrical|centered|centred|symmetry)\b/i, "symmetrical"],
  [/\b(over[- ]the[- ]shoulder)\b/i, "over-shoulder"],
  [/\b(wide|wider|wide shot|establishing|zoom out|pull back|pull-back)\b/i, "wide"],
];

const CAMERA_PATTERNS: [RegExp, GuidanceCamera][] = [
  [/\b(close-?up|closer|tight(er)?|zoom in|zoom-in|push[- ]?in)\b/i, "close"],
  [/\b(aerial|drone|bird'?s?-eye|overhead)\b/i, "aerial"],
  [/\b(orbit|arc|rotate|circle)\b/i, "orbit"],
  [/\b(handheld|shaky|shaky-cam)\b/i, "handheld"],
  [/\b(static|locked[- ]off|tripod|still camera)\b/i, "static"],
  [/\b(pull back|pull-back|pullback)\b/i, "pull-back"],
  [/\b(wide|wider|establishing|zoom out)\b/i, "wide"],
];

const PACE_PATTERNS: [RegExp, "faster" | "slower"][] = [
  [/\b(faster|quick(er)?|energetic|dynamic|urgent|action[- ]packed|frantic)\b/i, "faster"],
  [/\b(slower|calmer|gentler|quiet(er)?|still(er)?|peaceful|more slowly|slow movement)\b/i, "slower"],
];

const ENVIRONMENT_PATTERNS: [RegExp, string][] = [
  [/\b(storm|stormy|thunderstorm)\b/i, "storm clouds gather and rain lashes the scene"],
  [/\b(rain|rainy|raining|downpour|drizzle)\b/i, "steady rain falls through the scene"],
  [/\b(fog|foggy|mist|misty)\b/i, "drifting fog rolls through the scene"],
  [/\b(snow|snowy|snowing|blizzard)\b/i, "falling snow drifts through the scene"],
  [/\b(neon)\b/i, "neon light reflects on wet surfaces"],
  [/\b(sunset|golden hour|golden-hour|sunrise|dawn)\b/i, "warm golden-hour sunlight crosses the scene"],
  [/\b(night|nighttime|moonlight|moonlit)\b/i, "cool moonlight shapes the shadows"],
  [/\b(lightning|thunder)\b/i, "lightning flashes in the distance"],
  [/\b(wind|windy|breeze)\b/i, "wind moves through the scene"],
  [/\b(waves|ocean|sea|surf)\b/i, "waves roll in the background"],
  [/\b(fire|flames|embers)\b/i, "embers drift through the air"],
];

const TONE_LIGHTING: Record<GuidanceTone, string> = {
  dark: "low-key dramatic lighting with deep shadows and a cool rim light",
  warm: "warm golden-hour light with soft highlights",
  epic: "volumetric beams of light cutting through atmosphere",
  playful: "bright even light with clean saturated color",
};

const TONE_MOOD: Record<GuidanceTone, string> = {
  dark: "tense",
  warm: "hopeful",
  epic: "epic",
  playful: "playful",
};

const FRAMING_COMPOSITION: Record<GuidanceFraming, string> = {
  close: "tight framing with negative space that isolates the subject",
  wide: "wide establishing view with layered foreground, midground, and background",
  aerial: "high aerial view looking down on the scene with clear scale",
  symmetrical: "symmetrical centered composition with leading lines toward the subject",
  "over-shoulder": "over-the-shoulder perspective with a shallow depth of field",
};

const CAMERA_MOVES: Record<GuidanceCamera, string> = {
  close: "Slow push-in to a tight close-up",
  wide: "Wide establishing shot drifting forward",
  aerial: "Wide aerial reveal drifting forward",
  orbit: "Dolly left in a slow arc around the subject",
  handheld: "Handheld tracking shot following from behind",
  static: "Static locked-off shot with subtle foreground parallax",
  "pull-back": "Slow pull-back to reveal the wider world",
};

/** Words that do not add a visual detail of their own when guidance is turned into prompt text. */
const GUIDANCE_FILLER_WORDS = new Set([
  "a", "an", "the", "and", "or", "with", "use", "using", "it", "this", "that", "shot", "frame", "framing",
  "scene", "image", "video", "prompt", "mood", "tone", "more", "feel", "look", "style", "make", "add", "show",
  "put", "in", "on", "of", "to", "for", "at", "be", "is", "very", "really", "bit", "slightly", "some", "camera",
  "angle", "view", "lens", "movement", "move", "close", "closer", "closeup", "close-up", "wide", "wider", "tight",
  "tighter", "zoom", "want", "wanting", "please",
]);

function firstMatch<T extends string>(text: string, table: [RegExp, T][]): T | null {
  for (const [pattern, value] of table) {
    if (pattern.test(text)) return value;
  }
  return null;
}

function readGuidanceTraits(instruction: string): GuidanceTraits {
  return {
    tone: firstMatch(instruction, TONE_PATTERNS),
    framing: firstMatch(instruction, FRAMING_PATTERNS),
    camera: firstMatch(instruction, CAMERA_PATTERNS),
    pace: firstMatch(instruction, PACE_PATTERNS),
    environment: firstMatch(instruction, ENVIRONMENT_PATTERNS),
    quiet: /\b(silent|silence|no music|no sound|quiet|quieter|hush|hushed)\b/i.test(instruction),
    shorten: /\b(short|shorter|shorten|brief|briefer|concise|trim|tighten|less text|simpler)\b/i.test(instruction),
    twist: /\b(twist|surprise ending|reversal)\b/i.test(instruction),
    hook: /\b(hook|opening|opener|opening line|first line)\b/i.test(instruction),
  };
}

/** Cleans a rewrite instruction into a short phrase that fits in a prompt. */
export function cleanGuidance(instruction: string): string {
  const raw = instruction.replace(/\s+/g, " ").trim();
  if (!raw) return "";
  let s = raw;
  let previous = "";
  while (previous !== s) {
    previous = s;
    s = s
      .replace(/^(please|can you|could you|would you)\s+/i, "")
      .replace(/^(make|let)\s+(it|this|that|the\s+(scene|shot|prompt|image|video|blueprint|story))\s+(feel\s+)?/i, "")
      .replace(/^i\s+(want|would like|need)\s+(it|this|the\s+\w+)?\s*(to\s+be\s+|to\s+)?/i, "")
      .replace(/^(add|include|show|use|put|give\s+(?:it|me))\s+/i, "")
      .replace(/^(set|place|put)\s+(it|this|the\s+(?:scene|shot))\s+(at|in|to|on)\s+/i, "")
      .replace(/^(feel|to)\s+/i, "");
  }
  s = s.replace(/[.!?]+$/, "").trim();
  if (!s) s = raw.replace(/[.!?]+$/, "").trim();
  if (s.length > 200) s = `${s.slice(0, 197).trimEnd()}…`;
  return s;
}

/** Turns guidance into a sentence that can be added to a prompt. */
export function guidanceSentence(instruction: string): string {
  const cleaned = cleanGuidance(instruction);
  if (!cleaned) return "";
  return `${cap(cleaned)}${/[.!?…]$/.test(cleaned) ? "" : "."}`;
}

function guidanceParts(traits: GuidanceTraits): string[] {
  const parts: string[] = [];
  if (traits.tone === "dark") parts.push("darker, tense mood with low-key lighting");
  else if (traits.tone === "warm") parts.push("warmer, hopeful mood with golden light");
  else if (traits.tone === "epic") parts.push("bigger, more epic scale");
  else if (traits.tone === "playful") parts.push("lighter, more playful mood");
  if (traits.framing === "close") parts.push("closer framing");
  else if (traits.framing === "wide") parts.push("wider framing");
  else if (traits.framing === "aerial") parts.push("aerial view");
  else if (traits.framing === "symmetrical") parts.push("symmetrical composition");
  else if (traits.framing === "over-shoulder") parts.push("over-the-shoulder framing");
  if (traits.environment) parts.push(traits.environment);
  if (traits.pace === "faster") parts.push("faster, more urgent movement");
  else if (traits.pace === "slower") parts.push("slower, more controlled movement");
  if (traits.quiet) parts.push("quiet, natural sound");
  return parts;
}

function composeGuidanceSentence(instruction: string, traits: GuidanceTraits): string {
  const parts = guidanceParts(traits);
  const cleaned = cleanGuidance(instruction);
  if (parts.length === 0) return cleaned ? guidanceSentence(instruction) : "";
  const partsText = parts.join(", ");
  const lowered = partsText.toLowerCase();
  const addsDetail = cleaned
    .toLowerCase()
    .split(/[^a-z0-9'-]+/)
    .filter(Boolean)
    .some((word) => !GUIDANCE_FILLER_WORDS.has(word) && !lowered.includes(word));
  const main = `${cap(partsText)}.`;
  return addsDetail ? `${main} ${guidanceSentence(instruction)}` : main;
}

function insertImageSentence(prompt: string, sentence: string, settings: ProjectSettings): string {
  if (!sentence || prompt.includes(sentence)) return prompt;
  const addSentence = (base: string) => `${base.replace(/[.\s]+$/, "")}. ${sentence}`;
  switch (settings.targetImageModel) {
    case "midjourney": {
      const idx = prompt.lastIndexOf(" --ar ");
      if (idx !== -1) return `${prompt.slice(0, idx)} ${sentence}${prompt.slice(idx)}`;
      return addSentence(prompt);
    }
    case "stable-diffusion": {
      const idx = prompt.indexOf("\n\nNegative prompt:");
      const core = idx !== -1 ? prompt.slice(0, idx) : prompt;
      const rest = idx !== -1 ? prompt.slice(idx) : "";
      return `${addSentence(core)}${rest}`;
    }
    case "gpt-image": {
      const marker = " Keep the frame free of text, captions, and watermarks.";
      if (prompt.endsWith(marker)) return `${prompt.slice(0, -marker.length)} ${sentence}${marker}`;
      return addSentence(prompt);
    }
    case "flux":
    case "universal":
    default: {
      const suffix = ` Aspect ratio ${settings.aspectRatio}.`;
      if (prompt.endsWith(suffix)) return `${prompt.slice(0, -suffix.length)} ${sentence}${suffix}`;
      return addSentence(prompt);
    }
  }
}

function insertVideoSentence(prompt: string, sentence: string, settings: ProjectSettings): string {
  if (!sentence || prompt.includes(sentence)) return prompt;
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

function applyImageGuidance(prompt: string, traits: GuidanceTraits, sentence: string, settings: ProjectSettings): string {
  let out = prompt;
  if (traits.tone) {
    out = out.replace(/Lighting: [^.\n]*\./, `Lighting: ${TONE_LIGHTING[traits.tone]}.`);
    out = out.replace(/Mood: [^.\n]*\./, `Mood: ${TONE_MOOD[traits.tone]}.`);
  }
  if (traits.framing) {
    out = out.replace(/Composition: [^.\n]*\./, `Composition: ${FRAMING_COMPOSITION[traits.framing]}.`);
  }
  return sentence ? insertImageSentence(out, sentence, settings) : out;
}

function applyVideoDirectionGuidance(scene: Scene, traits: GuidanceTraits): VideoDirection {
  const direction: VideoDirection = { ...(scene.videoDirection ?? emptyDirection()) };
  if (traits.tone) direction.lighting = TONE_LIGHTING[traits.tone];
  if (traits.camera) direction.camera = CAMERA_MOVES[traits.camera];
  if (traits.pace === "faster" && !/\b(faster|quick|urgent|rapid|decisive)\b/i.test(direction.action)) {
    const base = direction.action.replace(/[.\s]+$/, "");
    direction.action = base ? `${base}, moving faster and more decisively` : "moves faster and more decisively";
  }
  if (traits.pace === "slower" && !/\b(slow(er)?|calm|gentle|deliberate)\b/i.test(direction.action)) {
    const base = direction.action.replace(/[.\s]+$/, "");
    direction.action = base ? `${base}, moving slowly and deliberately` : "moves slowly and deliberately";
  }
  if (traits.environment && !direction.environment.toLowerCase().includes(traits.environment.toLowerCase())) {
    const base = direction.environment.replace(/[.\s]+$/, "");
    direction.environment = base ? `${base}; ${traits.environment}` : cap(traits.environment);
  }
  if (traits.quiet) direction.sound = "quiet natural ambience, no music";
  return direction;
}

function hashGuidance(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash;
}

export interface GuidedScenePrompts {
  imagePrompt?: string;
  videoPrompt?: string;
  videoDirection?: VideoDirection;
}

/**
 * Builds guided scene prompts locally. Guidance keywords change lighting, framing,
 * camera, environment, pacing, and sound; other guidance text is added to the prompt.
 * Each attempt uses a new variation so callers can walk forward until the result differs.
 */
export function guidedScenePrompts(
  scene: Scene,
  settings: ProjectSettings,
  kind: "image" | "video" | "both",
  instruction: string,
  attempt = 0,
  source?: ContinuitySource,
): GuidedScenePrompts {
  const traits = readGuidanceTraits(instruction);
  const variation = (hashGuidance(instruction) + Math.max(0, Math.floor(attempt))) % 60;
  const parts = guidanceParts(traits);
  // Blueprint-only requests (shorten, hook, twist) must not add odd text to a scene prompt.
  const blueprintOnly = parts.length === 0 && (traits.hook || traits.twist || (traits.shorten && !traits.camera));
  const sentence = blueprintOnly ? "" : composeGuidanceSentence(instruction, traits);
  const result: GuidedScenePrompts = {};
  if (kind === "image" || kind === "both") {
    const base = buildImagePrompt(scene, settings, variation);
    const guided = applyImageGuidance(base, traits, sentence, settings);
    result.imagePrompt = withContinuityImagePrompt(guided, scene, settings, source);
  }
  if (kind === "video" || kind === "both") {
    const videoDirection = applyVideoDirectionGuidance(scene, traits);
    const base = buildVideoPrompt(videoDirection, settings, variation);
    const guided = insertVideoSentence(base, sentence, settings);
    result.videoPrompt = withContinuityVideoPrompt(guided, scene, settings, source);
    result.videoDirection = videoDirection;
  }
  return result;
}

function firstSentence(text: string): string {
  const t = (text || "").trim();
  if (!t) return "";
  const match = t.match(/^.*?[.!?](?=\s|$)/);
  return (match ? match[0] : t).trim();
}

function stripDirectionNote(text: string): string {
  const idx = text.lastIndexOf("Creative direction:");
  return (idx !== -1 ? text.slice(0, idx) : text).trim();
}

function upsertDirectionNote(concept: string, note: string): string {
  const base = stripDirectionNote(concept);
  if (!note) return base;
  return base ? `${base} Creative direction: ${note}` : `Creative direction: ${note}`;
}

function isGenericTwist(cleaned: string): boolean {
  return /^(a\s+)?(plot\s+)?(twist|reversal|surprise ending)$/i.test(cleaned.trim());
}

/**
 * Applies guided rewrite locally to the current blueprint, keeping manual edits
 * except where the guidance asks for a change. Used when no AI writer is configured.
 */
export function guidedLocalBlueprint(
  current: Blueprint,
  settings: ProjectSettings,
  instruction: string,
  attempt = 0,
): Blueprint {
  const traits = readGuidanceTraits(instruction);
  const bp = structuredClone(current);
  const baseSeed = (hashGuidance(instruction) + Math.max(0, Math.floor(attempt)) * 7) % 60;
  const sentence = composeGuidanceSentence(instruction, traits);
  const parts = guidanceParts(traits);
  const hasVisualChange = parts.length > 0 || traits.camera !== null;
  const visualSentence = parts.length > 0 ? sentence : "";

  // Keep existing scene prompts unless the guidance changes the visuals. This keeps
  // manual prompt edits through text-only rewrites such as "shorten the logline".
  if (hasVisualChange) {
    bp.scenes = bp.scenes.map((scene, index) => {
      const variation = (baseSeed + index) % 60;
      const guidedImage = applyImageGuidance(buildImagePrompt(scene, settings, variation), traits, visualSentence, settings);
      const videoDirection = applyVideoDirectionGuidance(scene, traits);
      const guidedVideo = insertVideoSentence(buildVideoPrompt(videoDirection, settings, variation), visualSentence, settings);
      const imagePrompt = withContinuityImagePrompt(guidedImage, scene, settings, bp);
      const videoPrompt = withContinuityVideoPrompt(guidedVideo, scene, settings, bp);
      return {
        ...scene,
        cameraMovement: traits.camera ? videoDirection.camera : scene.cameraMovement,
        imagePrompt,
        videoPrompt,
        videoDirection,
      };
    });
  }

  const cleaned = cleanGuidance(instruction);
  if (traits.shorten) {
    bp.logline = firstSentence(bp.logline) || bp.logline;
    bp.concept = stripDirectionNote(firstSentence(bp.concept) || bp.concept);
  }

  if (traits.hook) {
    const firstScene = bp.scenes[0];
    const image = (firstScene?.description || settings.idea).replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
    bp.hook = `Open on a bold, immediate image: ${image}. Cut to black on the question the story will answer, and make the viewer need the answer.`;
  } else if (traits.shorten) {
    bp.hook = firstSentence(bp.hook) || bp.hook;
  }

  // Shorten, hook, and plain twist requests change fields directly, so no concept note is needed.
  const handledWithoutNote = traits.shorten || traits.hook || (traits.twist && parts.length === 0);
  if (!handledWithoutNote) {
    const note =
      parts.length === 0 && traits.twist && isGenericTwist(cleaned)
        ? "Adds a twist that changes the meaning of the final scene."
        : sentence;
    if (note) bp.concept = upsertDirectionNote(bp.concept, note);
  }

  if (traits.twist) {
    const twistLine =
      cleaned && !isGenericTwist(cleaned)
        ? `Twist: ${cleaned}.`
        : "Twist: a hidden truth changes the meaning of the final scene.";
    bp.plot = bp.plot.some((line) => /^twist:/i.test(line))
      ? bp.plot.map((line) => (/^twist:/i.test(line) ? twistLine : line))
      : [...bp.plot, twistLine];
  }

  return bp;
}

