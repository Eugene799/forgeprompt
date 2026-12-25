import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyContinuityToPrompts,
  continuityBlock,
  continuityIssues,
  ensureContinuity,
  inferCharacterIds,
  normalizeContinuity,
  syncStyleLock,
  withContinuityImagePrompt,
  withContinuityVideoPrompt,
} from "../src/lib/continuity.ts";
import { localBlueprint, normalizeBlueprint } from "../src/lib/local.ts";
import { buildImagePrompt, buildVideoPrompt } from "../src/lib/prompting.ts";
import type { ProjectSettings, Scene } from "../src/lib/types.ts";

function settings(overrides: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    contentType: "short-form",
    format: "15s",
    idea: "A lighthouse keeper finds a message in a bottle that predicts tomorrow's storm.",
    style: "Cinematic",
    mood: "Mysterious",
    aspectRatio: "9:16",
    language: "English",
    narrationStyle: "cinematic",
    targetImageModel: "midjourney",
    targetVideoModel: "wan",
    sceneCount: 2,
    durationSec: 12,
    ...overrides,
  };
}

function scene(overrides: Partial<Scene> = {}): Scene {
  return {
    id: "scn_a",
    title: "The Bottle",
    description: "Mara lifts a green bottle from the surf at dawn.",
    durationSec: 6,
    dialogue: [{ speaker: "Mara", line: "Where did this come from?" }],
    narration: "",
    sfx: "",
    music: "",
    cameraMovement: "Slow push-in on a medium shot",
    imagePrompt: "",
    videoPrompt: "",
    videoDirection: {
      subject: "Mara, the lighthouse keeper",
      action: "lifts a green bottle from the surf",
      camera: "slow push-in",
      environment: "waves retreat over wet sand",
      lighting: "cold dawn light",
      timing: "6 seconds",
      transition: "cut",
      sound: "gulls and distant surf",
    },
    ...overrides,
  };
}

function aiReply(): any {
  return {
    title: "The Glass Warning",
    logline: "A keeper finds a warning in a bottle.",
    concept: "A short mystery.",
    hook: "A bottle rolls onto the sand.",
    plot: ["A bottle arrives", "The note predicts the storm"],
    characters: [
      {
        id: "chr_mara",
        name: "Mara",
        role: "Protagonist",
        description: "A lighthouse keeper.",
        appearance: "dark hair, sharp eyes",
        wardrobe: "yellow raincoat",
        voice: "Low and steady",
      },
      {
        id: "chr_idris",
        name: "Idris",
        role: "Ally",
        description: "The harbor master.",
        appearance: "broad shoulders, grey beard",
        wardrobe: "navy wool coat",
        voice: "Warm and dry",
      },
    ],
    continuity: {
      style: "muted teal palette, soft overcast light, 35mm lens",
      locations: [{ name: "Lighthouse dock", description: "weathered stone pier, wet planks, iron railings" }],
    },
    scenes: [
      {
        title: "The Bottle",
        description: "Mara lifts a green bottle from the surf at the lighthouse dock.",
        characters: ["Mara"],
        durationSec: 5,
        dialogue: [{ speaker: "Mara", line: "Where did this come from?" }],
        narration: "The tide brought a gift.",
        sfx: "Waves",
        music: "Low strings",
        cameraMovement: "Slow push-in on a medium shot",
      },
      {
        title: "The Note",
        description: "Idris waits on the lighthouse dock as the storm gathers.",
        characters: ["Idris"],
        durationSec: 7,
        dialogue: ["Idris: It has your handwriting."],
        narration: "",
        sfx: "",
        music: "",
        cameraMovement: "",
      },
    ],
  };
}

test("localBlueprint builds a continuity lock and injects it into every prompt", () => {
  const s = settings();
  const bp = localBlueprint(s);

  assert.ok(bp.continuity);
  assert.match(bp.continuity.style, /cinematic film still/);
  assert.equal(bp.continuity.locations.length, 1);
  assert.ok(bp.continuity.locations[0].name.length > 0);
  assert.ok(bp.continuity.locations[0].description.length > 0);

  const first = bp.scenes[0];
  const protagonist = bp.characters[0];
  assert.ok(first.characterIds?.includes(protagonist.id));
  assert.ok(first.imagePrompt.includes(`${protagonist.name}: ${protagonist.appearance}; ${protagonist.wardrobe}`));
  assert.ok(first.imagePrompt.includes("Continuity lock:"));
  assert.ok(first.imagePrompt.includes("Location — "));
  assert.ok(first.imagePrompt.endsWith("--ar 9:16 --style raw"));
  assert.ok(first.videoPrompt.includes("Continuity lock:"));
  assert.equal(continuityIssues(bp).length, 0, JSON.stringify(continuityIssues(bp), null, 2));
});

test("normalizeBlueprint parses the AI continuity block, locations, and scene character list", () => {
  const bp = normalizeBlueprint(aiReply(), settings(), "llm");

  assert.equal(bp.continuity?.style, "muted teal palette, soft overcast light, 35mm lens");
  assert.deepEqual(
    bp.continuity?.locations.map((l) => [l.name, l.description]),
    [["Lighthouse dock", "weathered stone pier, wet planks, iron railings"]],
  );

  const [first, second] = bp.scenes;
  assert.deepEqual(first.characterIds, ["chr_mara"]);
  assert.deepEqual(second.characterIds, ["chr_idris"]);
  assert.ok(first.imagePrompt.includes("Mara: dark hair, sharp eyes; yellow raincoat"));
  assert.ok(!first.imagePrompt.includes("Idris: broad shoulders"));
  assert.ok(first.imagePrompt.includes("muted teal palette, soft overcast light, 35mm lens"));
  assert.ok(first.imagePrompt.includes("Location — Lighthouse dock: weathered stone pier, wet planks, iron railings"));
  assert.ok(first.imagePrompt.endsWith("--ar 9:16 --style raw"));
  assert.ok(second.imagePrompt.includes("Idris: broad shoulders, grey beard; navy wool coat"));
  assert.ok(second.videoPrompt.includes("Idris: broad shoulders, grey beard; navy wool coat"));
  assert.equal(continuityIssues(bp).length, 0, JSON.stringify(continuityIssues(bp), null, 2));
});

test("continuity prompts stay format-safe and idempotent", () => {
  const s = settings({ targetImageModel: "stable-diffusion", targetVideoModel: "ltx" });
  const bp = normalizeBlueprint(aiReply(), s, "llm");
  const source = { characters: bp.characters, continuity: bp.continuity };
  const base = buildImagePrompt(scene(), s, 0);

  const once = withContinuityImagePrompt(base, scene({ characterIds: ["chr_mara"] }), s, source);
  const twice = withContinuityImagePrompt(once, scene({ characterIds: ["chr_mara"] }), s, source);
  assert.equal(twice, once);
  assert.match(once, /Continuity lock: Mara: dark hair, sharp eyes; yellow raincoat; Location — /);
  assert.ok(once.includes("\n\nNegative prompt: cartoon"));
  assert.ok(once.endsWith("Settings: steps 30, CFG scale 7, aspect ratio 9:16"));
  assert.equal(once.match(/Continuity lock:/g)?.length, 1);

  const videoBase = buildVideoPrompt(scene().videoDirection, s, 0);
  const videoOnce = withContinuityVideoPrompt(videoBase, scene({ characterIds: ["chr_mara"] }), s, source);
  const videoTwice = withContinuityVideoPrompt(videoOnce, scene({ characterIds: ["chr_mara"] }), s, source);
  assert.equal(videoTwice, videoOnce);
  assert.match(videoOnce, /Continuity lock: .*Style: muted teal palette/);
  assert.ok(videoOnce.endsWith("Style: cinematic, 9:16 frame."));
  assert.equal(videoOnce.match(/Continuity lock:/g)?.length, 1);

  // A scene with no source (old project) is unchanged.
  assert.equal(withContinuityImagePrompt(base, scene(), s, undefined), base);
  assert.equal(withContinuityVideoPrompt("", scene(), s, source), "");
});

test("continuityIssues flags missing scene mapping, missing prompt locks, and incomplete character looks", () => {
  const s = settings();
  const bp = normalizeBlueprint(aiReply(), s, "llm");

  bp.scenes[0].characterIds = [];
  bp.scenes[1].imagePrompt = "A plain shot of waves.";
  bp.scenes[1].videoPrompt = "A plain video shot of waves.";
  bp.characters[0].wardrobe = "";

  const messages = continuityIssues(bp).map((issue) => issue.message);
  assert.ok(messages.some((m) => m.includes("Scene 1 mentions Mara, but Mara is not mapped")));
  assert.ok(messages.some((m) => m.includes("Mara is missing wardrobe")));
  assert.ok(messages.some((m) => m.includes("Scene 2 image prompt is missing locked details") && m.includes("look for Idris")));
  assert.ok(messages.some((m) => m.includes("Scene 2 video prompt is missing locked details") && m.includes("style lock")));

  const noLock = continuityIssues({ ...bp, continuity: undefined });
  assert.equal(noLock.length, 1);
  assert.match(noLock[0].message, /No continuity lock is set/);
});

test("continuityIssues flags a character with no look instead of treating it as off-camera", () => {
  const s = settings();
  const reply = aiReply();
  reply.characters[0] = { ...reply.characters[0], appearance: "", wardrobe: "" };
  const bp = normalizeBlueprint(reply, s, "llm");

  const messages = continuityIssues(bp).map((issue) => issue.message);
  assert.ok(
    messages.some((m) => m.includes("Mara has no locked look yet")),
    `expected a missing-look warning, got: ${JSON.stringify(messages)}`,
  );

  // A character explicitly marked as off-camera is still skipped.
  const withNarrator = {
    ...bp,
    characters: [
      ...bp.characters,
      {
        id: "chr_narrator",
        name: "The Narrator",
        role: "Narrator",
        description: "Off-screen voice.",
        appearance: "off-camera presence with a warm voice",
        wardrobe: "not shown on camera",
        voice: "Warm",
      },
    ],
  };
  const narratorMessages = continuityIssues(withNarrator).map((issue) => issue.message);
  assert.ok(!narratorMessages.some((m) => m.includes("The Narrator")), JSON.stringify(narratorMessages));
});

test("ensureContinuity seeds older blueprints and inferCharacterIds matches names", () => {
  const s = settings();
  const bp = normalizeBlueprint(aiReply(), s, "llm");
  const old = {
    ...bp,
    continuity: undefined,
    scenes: bp.scenes.map(({ characterIds: _ids, ...rest }) => rest),
  };
  const beforePrompts = old.scenes.map((sc) => sc.imagePrompt);
  const seeded = ensureContinuity(old, s);

  assert.ok(seeded.continuity);
  assert.match(seeded.continuity.style, /cinematic film still/);
  assert.deepEqual(seeded.continuity.locations, []);
  assert.deepEqual(seeded.scenes.map((sc) => sc.characterIds), [["chr_mara"], ["chr_idris"]]);
  assert.deepEqual(seeded.scenes.map((sc) => sc.imagePrompt), beforePrompts);

  const inferred = inferCharacterIds(scene({ description: "Idris and Mara wait on the dock." }), bp.characters);
  assert.deepEqual(inferred.sort(), ["chr_idris", "chr_mara"]);
});

test("continuity helpers build a context block and rebuild prompts from locks", () => {
  const s = settings({ targetVideoModel: "universal" });
  const bp = normalizeBlueprint(aiReply(), s, "llm");
  const block = continuityBlock(bp.scenes[0], bp);
  assert.match(block, /Continuity lock \(keep these details the same\):/);
  assert.match(block, /- Mara: dark hair, sharp eyes; yellow raincoat/);

  bp.scenes[0].imagePrompt = "";
  bp.scenes[0].videoPrompt = "";
  bp.scenes[0].characterIds = ["chr_mara"];
  applyContinuityToPrompts(bp, s);
  assert.ok(bp.scenes[0].imagePrompt.includes("Mara: dark hair, sharp eyes; yellow raincoat"));
  assert.ok(bp.scenes[0].videoPrompt.includes("Continuity lock:"));
  assert.ok(!bp.scenes[0].imagePrompt.includes("Idris:"));
  assert.ok(bp.scenes[0].imagePrompt.endsWith("--ar 9:16 --style raw"));

  const normalized = normalizeContinuity(undefined, s);
  assert.match(normalized.style, /cinematic film still/);
  assert.deepEqual(normalized.locations, []);
});

test("an empty style lock is not filled with the default style on prompts", () => {
  const s = settings();
  const bp = normalizeBlueprint(aiReply(), s, "llm");
  bp.continuity!.style = "";
  bp.continuity!.locations = [];
  bp.scenes[0].characterIds = [];

  const base = "A slow push-in on an empty dock.";
  const video = withContinuityVideoPrompt(base, bp.scenes[0], { ...s, targetVideoModel: "universal" }, bp);
  assert.equal(video, base);
  assert.ok(continuityIssues(bp).some((issue) => issue.message.includes("Style lock is empty")));
});

test("style lock follows project style changes only while it is the automatic default", () => {
  const cinematic = settings({ style: "Cinematic" });
  const photoreal = settings({ style: "Photorealistic" });
  const auto = normalizeContinuity(undefined, cinematic);
  const synced = syncStyleLock(auto, cinematic, photoreal);
  assert.match(synced?.style ?? "", /photorealistic/);

  const custom = { ...auto, style: "hand-painted teal and orange palette" };
  const kept = syncStyleLock(custom, cinematic, photoreal);
  assert.equal(kept?.style, "hand-painted teal and orange palette");
  assert.equal(syncStyleLock(undefined, cinematic, photoreal), undefined);
});

test("normalizeBlueprint keeps an explicit empty scene character list and matches names as whole words", () => {
  const s = settings();
  const reply = aiReply();
  reply.scenes[0].characters = [];
  const bp = normalizeBlueprint(reply, s, "llm");

  assert.deepEqual(bp.scenes[0].characterIds, []);
  assert.ok(
    continuityIssues(bp).some((issue) => issue.message.includes("Scene 1 mentions Mara, but Mara is not mapped")),
  );

  const mara = bp.characters.find((c) => c.id === "chr_mara")!;
  const cleanDirection = {
    ...scene().videoDirection,
    subject: "",
    action: "",
    environment: "",
  };
  const substringScene = scene({
    title: "",
    description: "Tamara walks along the shore.",
    dialogue: [],
    narration: "",
    videoDirection: cleanDirection,
  });
  assert.deepEqual(inferCharacterIds(substringScene, [mara]), []);
  const namedScene = scene({
    title: "",
    description: "Mara walks along the shore.",
    dialogue: [],
    narration: "",
    videoDirection: cleanDirection,
  });
  assert.deepEqual(inferCharacterIds(namedScene, [mara]), ["chr_mara"]);
});
