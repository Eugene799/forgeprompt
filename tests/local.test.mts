import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanGuidance,
  guidanceSentence,
  guidedLocalBlueprint,
  guidedScenePrompts,
  localBlueprint,
  normalizeBlueprint,
  regenerateScenePrompts,
} from "../src/lib/local.ts";
import type { ProjectSettings } from "../src/lib/types.ts";

function settings(overrides: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    contentType: "short-form",
    format: "15s",
    idea: "A lighthouse keeper finds a message in a bottle that predicts tomorrows storm.",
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

// A reply shaped like one from the AI writer. It is loosely typed so tests can
// also send broken or partial values.
function aiReply(overrides: Record<string, unknown> = {}): any {
  return {
    title: "The Glass Warning",
    logline: "A keeper finds a warning in a bottle.",
    concept: "A short mystery about a message from the sea.",
    hook: "A bottle rolls onto the sand at dawn.",
    plot: ["A bottle arrives", "The note predicts the storm"],
    characters: [
      {
        id: "chr_1",
        name: "Mara",
        role: "Protagonist",
        description: "A lighthouse keeper.",
        appearance: "Dark hair, rain-soaked coat",
        wardrobe: "Yellow raincoat",
        voice: "Low and steady",
      },
    ],
    scenes: [
      {
        title: "The Bottle",
        description: "Mara lifts a green bottle from the surf at dawn.",
        durationSec: 5,
        dialogue: [{ speaker: "Mara", line: "Where did this come from?" }],
        narration: "The tide brought a gift.",
        sfx: "Waves",
        music: "Low strings",
        cameraMovement: "Slow push-in on a medium shot",
        videoDirection: {
          subject: "Mara, the lighthouse keeper",
          action: "lifts a green bottle from the surf",
          camera: "slow push-in on a medium shot",
          environment: "waves retreat over wet sand",
          lighting: "cold dawn light slowly brightens",
          timing: "5 seconds",
          transition: "cut on motion to the next scene",
          sound: "gulls and distant surf",
        },
      },
      {
        title: "The Note",
        description: "She unrolls a note that names tomorrow's storm.",
        durationSec: 7,
        dialogue: ["Mara: It has my handwriting."],
        narration: "",
        sfx: "",
        music: "",
        cameraMovement: "",
        videoDirection: { subject: "Mara" },
      },
    ],
    ...overrides,
  };
}

test("normalizeBlueprint keeps the AI reply content and builds prompts for the target models", () => {
  const result = normalizeBlueprint(aiReply(), settings(), "llm");

  assert.equal(result.generatedBy, "llm");
  assert.equal(result.title, "The Glass Warning");
  assert.equal(result.logline, "A keeper finds a warning in a bottle.");
  assert.match(result.concept, /short mystery/);
  assert.equal(result.hook, "A bottle rolls onto the sand at dawn.");
  assert.deepEqual(result.plot, ["A bottle arrives", "The note predicts the storm"]);
  assert.equal(result.characters.length, 1);
  assert.equal(result.characters[0].name, "Mara");

  assert.equal(result.scenes.length, 2);
  assert.deepEqual(result.scenes.map((s) => s.durationSec), [5, 7]);

  const first = result.scenes[0];
  assert.match(first.id, /^scn_/);
  assert.equal(first.title, "The Bottle");
  assert.equal(first.description, "Mara lifts a green bottle from the surf at dawn.");
  assert.deepEqual(first.dialogue, [{ speaker: "Mara", line: "Where did this come from?" }]);
  assert.match(first.imagePrompt, /Composition: /);
  assert.match(first.imagePrompt, /--ar 9:16 --style raw$/);
  assert.match(first.videoPrompt, /\bTiming: 5 seconds\./);
  assert.match(first.videoPrompt, /Motion notes:/);
  assert.deepEqual(first.videoDirection, {
    subject: "Mara, the lighthouse keeper",
    action: "lifts a green bottle from the surf",
    camera: "slow push-in on a medium shot",
    environment: "waves retreat over wet sand",
    lighting: "cold dawn light slowly brightens",
    timing: "5 seconds",
    transition: "cut on motion to the next scene",
    sound: "gulls and distant surf",
  });
});

test("normalizeBlueprint fills only neutral defaults for missing optional fields", () => {
  const second = normalizeBlueprint(aiReply(), settings(), "llm").scenes[1];
  assert.equal(second.title, "The Note");
  assert.equal(second.narration, "");
  assert.equal(second.sfx, "");
  assert.equal(second.music, "");
  assert.equal(second.cameraMovement, "Slow cinematic push-in");
  assert.deepEqual(second.dialogue, [{ speaker: "Mara", line: "It has my handwriting." }]);
  assert.deepEqual(second.videoDirection, {
    subject: "Mara",
    action: "moves through the scene",
    camera: "Slow cinematic push-in toward the subject",
    environment: "Gentle ambient motion in the background",
    lighting: "Cinematic lighting with a mysterious feel",
    timing: "7 seconds",
    transition: "Cut to the next scene",
    sound: "Ambient sound that fits the location",
  });
  assert.ok(!second.imagePrompt.includes("Alex Mercer"), "template characters must not leak into AI scenes");

  // A reply with only descriptions still gets empty optional text, never template prose.
  const sparse = normalizeBlueprint(
    { scenes: [{ description: "Only a description is present." }] },
    settings({ sceneCount: 1, durationSec: 10 }),
    "llm",
  );
  assert.equal(sparse.logline, "");
  assert.equal(sparse.concept, "");
  assert.equal(sparse.hook, "");
  assert.deepEqual(sparse.plot, []);
  assert.deepEqual(sparse.characters, []);
  assert.equal(sparse.scenes[0].narration, "");
  assert.equal(sparse.scenes[0].sfx, "");
  assert.equal(sparse.scenes[0].music, "");
  assert.match(sparse.scenes[0].imagePrompt, /--ar 9:16 --style raw$/);
  assert.ok(!sparse.scenes[0].imagePrompt.includes("lighthouse keeper"), "template scene text must not leak in");
});

test("normalizeBlueprint rejects replies without usable scenes", () => {
  assert.throws(() => normalizeBlueprint({ scenes: [] }, settings(), "llm"), /did not include any scenes/);
  assert.throws(() => normalizeBlueprint({ scenes: "oops" }, settings(), "llm"), /did not include any scenes/);
  assert.throws(() => normalizeBlueprint(null, settings(), "llm"), /did not include any scenes/);
  assert.throws(
    () =>
      normalizeBlueprint(
        { scenes: [{ title: "Good", description: "Valid scene." }, { title: "Empty", description: "   " }] },
        settings(),
        "llm",
      ),
    /scene 2 has no description/,
  );
  assert.throws(() => normalizeBlueprint({ scenes: [null] }, settings(), "llm"), /scene 1 is not valid/);
});

test("normalizeBlueprint keeps scene ids unique and accepts flexible plot and character shapes", () => {
  const result = normalizeBlueprint(
    aiReply({
      plot: "1. First beat\n- Second beat\n\nThird beat",
      characters: [{ role: "Supporting" }],
      scenes: [
        { id: "dup", title: "One", description: "First scene description.", durationSec: 15 },
        { id: "dup", title: "Two", description: "Second scene description.", durationSec: 15 },
      ],
    }),
    settings(),
    "llm",
  );
  assert.deepEqual(result.plot, ["First beat", "Second beat", "Third beat"]);
  assert.equal(result.scenes[0].id, "dup");
  assert.notEqual(result.scenes[1].id, "dup");
  assert.match(result.scenes[1].id, /^scn_/);
  assert.equal(result.characters[0].name, "Character 1");
  assert.equal(result.characters[0].role, "Supporting");
});

test("normalizeBlueprint fits AI durations to the requested total with positive seconds", () => {
  const total30 = settings({ durationSec: 30, sceneCount: 2 });

  // The old rounding math made the first scene negative here (1 + round(30 - 39.4) = -8).
  const negativeCase = normalizeBlueprint(
    aiReply({
      scenes: [
        { description: "Short beat.", durationSec: 1 },
        { description: "Long beat.", durationSec: 38.4 },
      ],
    }),
    total30,
    "llm",
  );
  assert.deepEqual(negativeCase.scenes.map((s) => s.durationSec), [1, 29]);

  // Rounding drift cannot change the total.
  const driftCase = normalizeBlueprint(
    aiReply({
      scenes: [
        { description: "A beat.", durationSec: 2.6 },
        { description: "B beat.", durationSec: 2.6 },
      ],
    }),
    settings({ durationSec: 5, sceneCount: 2 }),
    "llm",
  );
  assert.equal(driftCase.scenes.reduce((sum, s) => sum + s.durationSec, 0), 5);
  assert.ok(driftCase.scenes.every((s) => s.durationSec >= 1));

  // Durations far from the requested total switch to an even split.
  const farOff = normalizeBlueprint(
    aiReply({
      scenes: [
        { description: "A beat.", durationSec: 5.4 },
        { description: "B beat.", durationSec: 5.4 },
        { description: "C beat.", durationSec: 5.4 },
      ],
    }),
    settings({ durationSec: 30, sceneCount: 3 }),
    "llm",
  );
  assert.deepEqual(farOff.scenes.map((s) => s.durationSec), [10, 10, 10]);

  // Missing durations fall back to an even split, and the timing default follows it.
  const missing = normalizeBlueprint(
    aiReply({ scenes: [{ description: "A beat." }, { description: "B beat." }] }),
    total30,
    "llm",
  );
  assert.deepEqual(missing.scenes.map((s) => s.durationSec), [15, 15]);
  assert.equal(missing.scenes[1].videoDirection.timing, "15 seconds");
});

test("localBlueprint uses whole genre words and keeps durations on target", () => {
  const bakerSettings = settings({
    idea: "A baker waits in the rain while a stray cat guards the shop.",
    format: "15s",
    durationSec: 15,
    sceneCount: 3,
  });
  const baker = localBlueprint(bakerSettings);
  assert.equal(baker.generatedBy, "local");
  assert.equal(baker.scenes.length, 3);
  // "ai" inside "waits" and "rain" must not select the sci-fi template.
  assert.equal(baker.characters[0].name, "Alex Mercer");
  assert.ok(baker.characters.every((c) => !c.name.includes("Mara")));
  assert.equal(baker.scenes.reduce((sum, s) => sum + s.durationSec, 0), 15);
  assert.ok(baker.scenes.every((s) => s.durationSec >= 1));
  assert.equal(new Set(baker.scenes.map((s) => s.id)).size, 3);
  assert.ok(baker.scenes.every((s) => s.imagePrompt.endsWith("--ar 9:16 --style raw")));
  assert.ok(baker.scenes.every((s) => s.videoPrompt.includes("Motion notes:")));
});

test("cleanGuidance and guidanceSentence turn instructions into prompt phrases", () => {
  assert.equal(cleanGuidance("  Please make it darker!  "), "darker");
  assert.equal(cleanGuidance("Make it feel more hopeful."), "more hopeful");
  assert.equal(cleanGuidance("set it at night"), "night");
  assert.equal(guidanceSentence("Make it darker"), "Darker.");
  assert.equal(guidanceSentence("add a red umbrella"), "A red umbrella.");
  assert.equal(guidanceSentence("   "), "");
});

test("guidedScenePrompts applies guidance to image and video prompts", () => {
  const baseSettings = settings({ sceneCount: 1, durationSec: 15, format: "15s" });
  const source = localBlueprint(baseSettings).scenes[0];

  const image = guidedScenePrompts(source, baseSettings, "image", "Make it darker and use a closer shot", 0);
  assert.ok(image.imagePrompt);
  assert.notEqual(image.imagePrompt, source.imagePrompt);
  assert.match(image.imagePrompt, /Lighting: low-key dramatic lighting with deep shadows and a cool rim light\./);
  assert.match(image.imagePrompt, /Mood: tense\./);
  assert.match(image.imagePrompt, /Composition: tight framing with negative space that isolates the subject\./);
  assert.match(image.imagePrompt, /Darker, tense mood with low-key lighting, closer framing\./);
  assert.match(image.imagePrompt, /--ar 9:16 --style raw$/);
  assert.equal(image.videoPrompt, undefined);
  assert.equal(image.videoDirection, undefined);

  const video = guidedScenePrompts(source, baseSettings, "video", "Use a closer camera and add rain", 0);
  assert.ok(video.videoPrompt);
  assert.notEqual(video.videoPrompt, source.videoPrompt);
  assert.equal(video.videoDirection?.camera, "Slow push-in to a tight close-up");
  assert.match(video.videoDirection?.environment ?? "", /steady rain falls through the scene/);
  assert.match(video.videoPrompt, /steady rain falls through the scene/);
  assert.match(video.videoPrompt, /Timing: 15 seconds/);
  assert.equal(video.imagePrompt, undefined);

  // Each target keeps its own prompt format after guidance is added.
  const wan = guidedScenePrompts(source, { ...baseSettings, targetVideoModel: "wan" }, "video", "add rain", 1);
  assert.match(wan.videoPrompt ?? "", /Timing: .*Motion notes:/);

  const sd = guidedScenePrompts(
    source,
    { ...baseSettings, targetImageModel: "stable-diffusion", aspectRatio: "16:9" },
    "image",
    "add rain",
    0,
  );
  assert.match(sd.imagePrompt ?? "", /Steady rain falls through the scene\./);
  assert.match(sd.imagePrompt ?? "", /\n\nNegative prompt: .+\n\nSettings: steps 30, CFG scale 7, aspect ratio 16:9$/);

  // Blueprint-only requests must not add odd words to a scene prompt.
  const shorter = guidedScenePrompts(source, baseSettings, "image", "Make it shorter", 0);
  assert.ok(shorter.imagePrompt && !shorter.imagePrompt.includes("Shorter."));
  const twist = guidedScenePrompts(source, baseSettings, "image", "Add a plot twist", 0);
  assert.ok(twist.imagePrompt && !twist.imagePrompt.includes("A plot twist."));
});

test("guidedLocalBlueprint keeps manual edits and applies guidance", () => {
  const baseSettings = settings({ sceneCount: 2, durationSec: 12, format: "15s" });
  const base = normalizeBlueprint(aiReply(), baseSettings, "llm");
  base.scenes[0].title = "Edited by hand";
  base.scenes[0].imagePrompt = "A hand-written image prompt.";
  base.scenes[0].videoPrompt = "A hand-written video prompt.";
  base.concept = "A short mystery about a message from the sea. It follows one keeper. The tone is mysterious.";
  base.logline = "A keeper finds a warning in a bottle. Then the storm arrives.";

  const guided = guidedLocalBlueprint(base, baseSettings, "Make it darker and add a twist", 0);
  assert.equal(guided.scenes[0].title, "Edited by hand");
  assert.equal(guided.scenes[1].title, "The Note");
  assert.equal(guided.scenes[0].id, base.scenes[0].id);
  assert.match(guided.concept, /Creative direction: Darker, tense mood with low-key lighting/);
  assert.match(guided.scenes[0].videoDirection.lighting, /low-key dramatic lighting/);
  assert.match(guided.scenes[1].videoDirection.lighting, /low-key dramatic lighting/);
  assert.notEqual(guided.scenes[0].imagePrompt, base.scenes[0].imagePrompt);
  assert.notEqual(guided.scenes[0].videoPrompt, base.scenes[0].videoPrompt);
  assert.match(guided.scenes[0].imagePrompt, /Darker, tense mood with low-key lighting/);
  assert.match(guided.scenes[0].imagePrompt, /--ar 9:16 --style raw$/);
  assert.ok(guided.plot.some((line) => /^Twist:/.test(line)));
  // The original blueprint is never changed in place.
  assert.equal(base.scenes[0].imagePrompt, "A hand-written image prompt.");
  assert.equal(base.concept, "A short mystery about a message from the sea. It follows one keeper. The tone is mysterious.");

  // A new guidance note replaces the old note instead of stacking up.
  const warmer = guidedLocalBlueprint(guided, baseSettings, "make it warmer", 0);
  assert.equal((warmer.concept.match(/Creative direction:/g) ?? []).length, 1);
  assert.match(warmer.concept, /Creative direction: Warmer, hopeful mood with golden light\./);
  assert.match(warmer.scenes[0].videoDirection.lighting, /warm golden-hour light/);

  // Text-only guidance keeps the hand-written scene prompts.
  const shorter = guidedLocalBlueprint(base, baseSettings, "Shorten the logline and concept", 0);
  assert.equal(shorter.logline, "A keeper finds a warning in a bottle.");
  assert.equal(shorter.concept, "A short mystery about a message from the sea.");
  assert.equal(shorter.hook, "A bottle rolls onto the sand at dawn.");
  assert.equal(shorter.scenes[0].imagePrompt, "A hand-written image prompt.");
  assert.equal(shorter.scenes[0].videoPrompt, "A hand-written video prompt.");

  // The "Stronger opening hook" suggestion rewrites the hook and keeps the prompts.
  const hooked = guidedLocalBlueprint(base, baseSettings, "Stronger opening hook", 0);
  assert.notEqual(hooked.hook, base.hook);
  assert.match(hooked.hook, /^Open on a bold, immediate image: Mara lifts a green bottle/);
  assert.equal(hooked.scenes[0].imagePrompt, "A hand-written image prompt.");
  assert.equal(hooked.scenes[0].videoPrompt, "A hand-written video prompt.");
  assert.ok(!hooked.concept.includes("Creative direction:"));
});

test("regenerateScenePrompts rebuilds both prompts for new target models", () => {
  const source = localBlueprint(settings({ sceneCount: 1, durationSec: 15, format: "15s" })).scenes[0];
  const fresh = regenerateScenePrompts(
    source,
    settings({
      targetImageModel: "stable-diffusion",
      targetVideoModel: "universal",
      aspectRatio: "16:9",
    }),
    2,
  );
  assert.notEqual(fresh.imagePrompt, source.imagePrompt);
  assert.match(fresh.imagePrompt, /Negative prompt:/);
  assert.match(fresh.imagePrompt, /Settings: steps 30, CFG scale 7, aspect ratio 16:9/);
  assert.notEqual(fresh.videoPrompt, source.videoPrompt);
  assert.match(fresh.videoPrompt, /Environment:/);
});
