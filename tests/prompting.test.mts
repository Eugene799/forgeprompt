import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildImagePrompt,
  buildVideoPrompt,
  emptyDirection,
  enforceImagePromptFormat,
  enforceVideoPromptFormat,
  imageFormatNote,
  videoDirectionBlock,
  videoFormatNote,
} from "../src/lib/prompting.ts";
import type { ProjectSettings, Scene, VideoDirection } from "../src/lib/types.ts";

function settings(overrides: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    contentType: "short-form",
    format: "30s",
    idea: "A lighthouse keeper finds a message in a bottle.",
    style: "Cinematic",
    mood: "Mysterious",
    aspectRatio: "16:9",
    language: "English",
    narrationStyle: "cinematic",
    targetImageModel: "universal",
    targetVideoModel: "universal",
    sceneCount: 2,
    durationSec: 30,
    ...overrides,
  };
}

const direction: VideoDirection = {
  subject: "Mara, the lighthouse keeper",
  action: "lifts a green bottle from the surf",
  camera: "slow push-in on a medium shot",
  environment: "waves retreat over wet sand",
  lighting: "cold dawn light slowly brightens",
  timing: "6 seconds, steady",
  transition: "cut on motion to the next scene",
  sound: "gulls and distant surf",
};

function scene(overrides: Partial<Scene> = {}): Scene {
  return {
    id: "scn_test",
    title: "The Bottle",
    description: "A lighthouse keeper lifts a green bottle from the surf at dawn.",
    durationSec: 6,
    dialogue: [],
    narration: "She had never seen the bottle before.",
    sfx: "Waves",
    music: "Low strings",
    cameraMovement: "Slow push-in on a medium shot",
    imagePrompt: "",
    videoPrompt: "",
    videoDirection: direction,
    ...overrides,
  };
}

test("buildImagePrompt formats the prompt for each target image generator", () => {
  const s = scene();
  const descriptionStart = "A lighthouse keeper lifts a green bottle from the surf at dawn.";

  const midjourney = buildImagePrompt(s, settings({ targetImageModel: "midjourney", aspectRatio: "9:16" }));
  assert.ok(midjourney.startsWith(descriptionStart));
  assert.match(midjourney, /Shot: /);
  assert.match(midjourney, /Composition: low-angle hero framing with strong foreground depth\./);
  assert.match(midjourney, /Mood: mysterious\./);
  assert.match(midjourney, /Style: cinematic film still/);
  assert.match(midjourney, /--ar 9:16 --style raw$/);
  assert.ok(!midjourney.includes("Negative prompt:"));

  const sd = buildImagePrompt(s, settings({ targetImageModel: "stable-diffusion", aspectRatio: "16:9" }));
  const parts = sd.split("\n\n");
  assert.equal(parts.length, 3);
  assert.ok(parts[0].startsWith(`${descriptionStart} Shot: `));
  assert.ok(parts[0].endsWith("fine film grain., masterpiece, best quality, ultra-detailed, sharp focus"));
  assert.equal(
    parts[1],
    "Negative prompt: cartoon, blurry, low quality, deformed hands, extra limbs, watermark, text, logo",
  );
  assert.equal(parts[2], "Settings: steps 30, CFG scale 7, aspect ratio 16:9");

  const gpt = buildImagePrompt(s, settings({ targetImageModel: "gpt-image", aspectRatio: "1:1" }));
  assert.ok(gpt.startsWith("Create a 1:1 image. "));
  assert.ok(gpt.includes(descriptionStart));
  assert.match(gpt, /Composition: low-angle hero framing/);
  assert.match(gpt, /Style: cinematic film still/);
  assert.ok(gpt.endsWith("Keep the frame free of text, captions, and watermarks."));

  const flux = buildImagePrompt(s, settings({ targetImageModel: "flux", aspectRatio: "16:9" }));
  assert.ok(flux.startsWith(`${descriptionStart} Shot: `));
  assert.match(flux, /Composition: low-angle hero framing/);
  assert.match(flux, /Style: cinematic film still/);
  assert.ok(flux.endsWith("Aspect ratio 16:9."));
  assert.ok(!flux.includes("--ar"));

  const universal = buildImagePrompt(s, settings({ targetImageModel: "universal", aspectRatio: "9:16" }));
  assert.ok(universal.startsWith(`${descriptionStart} Shot: `));
  assert.match(universal, /Composition: low-angle hero framing/);
  assert.match(universal, /Style: cinematic film still/);
  assert.ok(universal.endsWith("Aspect ratio 9:16."));
});

test("buildImagePrompt uses the variation to change the composition", () => {
  const s = settings({ style: "Photorealistic" });
  const first = buildImagePrompt(scene(), s, 0);
  const second = buildImagePrompt(scene(), s, 1);
  assert.notEqual(first, second);
  assert.match(first, /Composition: low-angle hero framing/);
  assert.match(second, /Composition: over-the-shoulder perspective/);
  assert.equal(buildImagePrompt(scene(), s, 5), first);
  assert.match(first, /Style: photorealistic, 35mm photography/);
});

test("buildImagePrompt cleans a trailing period from the description before adding labels", () => {
  const prompt = buildImagePrompt(scene({ description: "Waves break on the rocks." }), settings());
  assert.ok(prompt.startsWith("Waves break on the rocks. Shot: "));
  assert.ok(!prompt.startsWith("Waves break on the rocks.."));
});

test("enforceImagePromptFormat applies each image generator's rules", () => {
  // Midjourney: stale parameters are replaced by exactly one ratio and style pair.
  assert.equal(
    enforceImagePromptFormat(
      "Wide shot of a red fox --ar 1:1 --style raw --v 6",
      settings({ targetImageModel: "midjourney", aspectRatio: "9:16" }),
    ),
    "Wide shot of a red fox --v 6 --ar 9:16 --style raw",
  );

  // Stable Diffusion: a custom negative prompt is kept, settings are normalized.
  const sdSettings = settings({ targetImageModel: "stable-diffusion", aspectRatio: "9:16" });
  assert.equal(
    enforceImagePromptFormat(
      "A red fox in snow\n\nNegative prompt: cartoon, extra fingers\n\nSettings: steps 50, CFG scale 9",
      sdSettings,
    ),
    "A red fox in snow\n\nNegative prompt: cartoon, extra fingers\n\nSettings: steps 30, CFG scale 7, aspect ratio 9:16",
  );
  assert.equal(
    enforceImagePromptFormat("A red fox in snow, sharp focus", sdSettings),
    "A red fox in snow, sharp focus\n\nNegative prompt: cartoon, blurry, low quality, deformed hands, extra limbs, watermark, text, logo\n\nSettings: steps 30, CFG scale 7, aspect ratio 9:16",
  );

  // GPT Image: adds the required prefix only when it is missing.
  const gptSettings = settings({ targetImageModel: "gpt-image", aspectRatio: "16:9" });
  assert.equal(enforceImagePromptFormat("A red fox in snow.", gptSettings), "Create a 16:9 image. A red fox in snow.");
  assert.equal(
    enforceImagePromptFormat("Create a 16:9 image. A red fox in snow.", gptSettings),
    "Create a 16:9 image. A red fox in snow.",
  );

  // FLUX and universal: add the aspect ratio line only when it is missing.
  const fluxSettings = settings({ targetImageModel: "flux", aspectRatio: "9:16" });
  assert.equal(enforceImagePromptFormat("A red fox in snow.", fluxSettings), "A red fox in snow. Aspect ratio 9:16.");
  assert.equal(
    enforceImagePromptFormat("A red fox in snow. Aspect ratio 9:16.", fluxSettings),
    "A red fox in snow. Aspect ratio 9:16.",
  );
  assert.equal(enforceImagePromptFormat("   ", fluxSettings), "");
});

test("buildVideoPrompt formats the prompt for each target video generator", () => {
  const runwayEven = buildVideoPrompt(direction, settings({ targetVideoModel: "runway" }), 0);
  assert.ok(runwayEven.startsWith("slow push-in on a medium shot."));
  assert.ok(runwayEven.includes("Mara, the lighthouse keeper lifts a green bottle from the surf."));
  assert.ok(runwayEven.includes("waves retreat over wet sand."));
  assert.ok(runwayEven.includes("cold dawn light slowly brightens."));
  assert.ok(!/\b(sound|transition|timing)\s*:/i.test(runwayEven));
  assert.ok(!runwayEven.includes("Add subtle parallax"));

  const runwayOdd = buildVideoPrompt(direction, settings({ targetVideoModel: "runway" }), 1);
  assert.ok(runwayOdd.includes("Add subtle parallax and a slight handheld drift for a more organic feel."));

  const wan = buildVideoPrompt(direction, settings({ targetVideoModel: "wan" }), 0);
  assert.match(wan, /\bTiming: 6 seconds, steady\./);
  assert.match(wan, /Motion notes: keep character and background motion smooth and physically believable\./);
  assert.ok(!/\bSound\s*:/i.test(wan));

  const ltx = buildVideoPrompt(direction, settings({ targetVideoModel: "ltx", aspectRatio: "9:16" }), 0);
  assert.ok(ltx.startsWith("waves retreat over wet sand."));
  assert.ok(ltx.includes("slow push-in on a medium shot."));
  assert.ok(ltx.includes("The shot focuses on Mara, the lighthouse keeper lifts a green bottle from the surf."));
  assert.ok(ltx.includes("cold dawn light slowly brightens."));
  assert.ok(ltx.includes("6 seconds, steady."));
  assert.ok(ltx.endsWith("Style: cinematic, 9:16 frame."));

  const universal = buildVideoPrompt(direction, settings({ targetVideoModel: "universal" }), 0);
  assert.ok(universal.startsWith("slow push-in on a medium shot. Mara, the lighthouse keeper lifts a green bottle from the surf."));
  for (const part of [
    "Environment: waves retreat over wet sand.",
    "Lighting: cold dawn light slowly brightens.",
    "Timing: 6 seconds, steady.",
    "Transition: cut on motion to the next scene.",
    "Sound: gulls and distant surf.",
  ]) {
    assert.ok(universal.includes(part), `universal prompt should include "${part}"`);
  }
});

test("enforceVideoPromptFormat adds only missing labeled parts and stays idempotent", () => {
  // Wan: adds Timing and Motion notes without touching the written prompt.
  const wanSettings = settings({ targetVideoModel: "wan" });
  const wanOnce = enforceVideoPromptFormat(
    "A slow aerial shot over the surf. Mara turns to the light.",
    direction,
    wanSettings,
  );
  assert.ok(wanOnce.startsWith("A slow aerial shot over the surf. Mara turns to the light."));
  assert.match(wanOnce, /\bTiming: 6 seconds, steady\./);
  assert.match(wanOnce, /\bMotion notes: keep character and background motion smooth and physically believable\./);
  assert.equal(enforceVideoPromptFormat(wanOnce, direction, wanSettings), wanOnce);

  // Wan: does not duplicate a Timing field the model already wrote.
  const wanExisting = enforceVideoPromptFormat(
    "Camera glides forward. Timing: 0-6s, slow build.",
    direction,
    wanSettings,
  );
  assert.equal(wanExisting.match(/\bTiming\s*:/gi)?.length, 1);

  // LTX: adds the Style line only when missing.
  const ltxSettings = settings({ targetVideoModel: "ltx", aspectRatio: "9:16" });
  assert.equal(
    enforceVideoPromptFormat("Fog rolls across the dock.", direction, ltxSettings),
    "Fog rolls across the dock. Style: cinematic, 9:16 frame.",
  );
  assert.equal(
    enforceVideoPromptFormat("Fog rolls across the dock. Style: hand-drawn, 9:16 frame.", direction, ltxSettings),
    "Fog rolls across the dock. Style: hand-drawn, 9:16 frame.",
  );

  // Universal: keeps existing labels and appends only the missing ones.
  const universalSettings = settings({ targetVideoModel: "universal", aspectRatio: "16:9" });
  const universalOnce = enforceVideoPromptFormat(
    "Camera sweeps left. Environment: fog rolls in.",
    direction,
    universalSettings,
  );
  assert.ok(universalOnce.startsWith("Camera sweeps left. Environment: fog rolls in."));
  assert.equal(universalOnce.match(/\bEnvironment\s*:/gi)?.length, 1);
  assert.match(universalOnce, /Lighting: cold dawn light slowly brightens\./);
  assert.match(universalOnce, /Timing: 6 seconds, steady\./);
  assert.match(universalOnce, /Transition: cut on motion to the next scene\./);
  assert.match(universalOnce, /Sound: gulls and distant surf\./);
  assert.equal(enforceVideoPromptFormat(universalOnce, direction, universalSettings), universalOnce);

  // Runway prompts pass through unchanged.
  assert.equal(
    enforceVideoPromptFormat("A single tracking shot.", direction, settings({ targetVideoModel: "runway" })),
    "A single tracking shot.",
  );
});

test("format notes and the direction block stay complete", () => {
  assert.match(imageFormatNote("midjourney", "9:16"), /--ar 9:16 --style raw/);
  assert.match(imageFormatNote("stable-diffusion", "16:9"), /Settings: steps 30, CFG scale 7, aspect ratio 16:9/);
  assert.match(videoFormatNote("wan"), /Timing: \.\.\..*motion note/);
  assert.ok(videoFormatNote("ltx").includes("Style: ..."));
  assert.equal(videoFormatNote("unknown-model"), videoFormatNote("universal"));

  const block = videoDirectionBlock(direction);
  for (const label of ["Subject:", "Action:", "Camera:", "Environment:", "Lighting:", "Timing:", "Transition:", "Sound:"]) {
    assert.ok(block.includes(label), `direction block should include ${label}`);
  }
  assert.deepEqual(Object.values(emptyDirection()), ["", "", "", "", "", "", "", ""]);
});
