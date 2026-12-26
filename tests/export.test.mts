import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import {
  buildExportPackFiles,
  buildExportPackZip,
  buildFullSrt,
  buildJson,
  buildMarkdown,
  buildMediaZip,
  buildPromptFile,
  buildSceneSrt,
  buildShotListCsv,
  mediaExtension,
  sceneFileBase,
} from "../src/lib/export.ts";
import { createZip } from "../src/lib/zip.ts";
import type { Project, Scene } from "../src/lib/types.ts";

function scene(overrides: Partial<Scene> = {}): Scene {
  return {
    id: "scn_1",
    title: "Hook",
    description: "A lighthouse keeper finds a glowing map in the surf.",
    durationSec: 10,
    dialogue: [],
    narration: "The storm is coming. She has one night to warn the town.",
    sfx: "Waves",
    music: "Low strings",
    cameraMovement: "Slow push-in on a medium shot",
    imagePrompt: "A cinematic lighthouse in a storm. Aspect ratio 16:9.",
    videoPrompt: "Slow push-in toward the keeper. Environment: stormy sea.",
    videoDirection: {
      subject: "the keeper",
      action: "lifts a map from the surf",
      camera: "slow push-in",
      environment: "stormy sea",
      lighting: "cold dawn",
      timing: "10 seconds",
      transition: "cut",
      sound: "waves",
    },
    ...overrides,
  };
}

function project(scenes: Scene[], overrides: Partial<Project> = {}): Project {
  return {
    id: "prj_test",
    userId: "user_test",
    title: "The Glowing Map",
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    contentType: "short-form",
    format: "30s",
    idea: "A lighthouse keeper finds a glowing map.",
    style: "Cinematic",
    mood: "Mysterious",
    aspectRatio: "16:9",
    language: "English",
    narrationStyle: "cinematic",
    targetImageModel: "universal",
    targetVideoModel: "universal",
    sceneCount: scenes.length,
    durationSec: scenes.reduce((sum, s) => sum + s.durationSec, 0),
    blueprint: {
      title: "The Glowing Map",
      logline: "A keeper races a storm.",
      concept: "A short mystery.",
      hook: "Open on the map.",
      plot: ["Hook: the map appears."],
      characters: [],
      scenes,
      generatedBy: "local",
    },
    ...overrides,
  };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else {
      cell += ch;
    }
  }
  if (cell || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function readZipRaw(bytes: Uint8Array): Array<{ name: string; data: Uint8Array }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) throw new Error("ZIP end record not found");
  const count = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const centralSize = view.getUint32(eocd + 12, true);
  assert.ok(centralOffset + centralSize <= eocd, "central directory sits before the end record");

  const decoder = new TextDecoder("utf-8");
  const entries: Array<{ name: string; data: Uint8Array }> = [];
  let offset = centralOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(offset, true), 0x02014b50, "central directory entry signature");
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    assert.equal(method, 0, "entries are stored");
    assert.equal(compressedSize, size, "stored entry sizes match");
    assert.equal(view.getUint32(localOffset, true), 0x04034b50, "local file header signature");
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    assert.equal(decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLen)), name);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = bytes.subarray(dataStart, dataStart + size);
    assert.equal(crc32(data), crc, `CRC-32 matches for ${name}`);
    entries.push({ name, data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZip(bytes: Uint8Array): Array<{ name: string; data: string }> {
  // Keep the UTF-8 BOM in file data so parsed entries match the source strings exactly.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  return readZipRaw(bytes).map((entry) => ({ name: entry.name, data: decoder.decode(entry.data) }));
}

function timestampToMs(timestamp: string): number {
  const match = timestamp.match(/^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/);
  if (!match) throw new Error(`Bad SRT timestamp: ${timestamp}`);
  return Number(match[1]) * 3_600_000 + Number(match[2]) * 60_000 + Number(match[3]) * 1000 + Number(match[4]);
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function parseSrt(srt: string): Array<{ index: number; startMs: number; endMs: number; lines: string[] }> {
  return srt
    .trim()
    .split("\n\n")
    .map((block) => {
      const [index, timing, ...lines] = block.split("\n");
      const parts = timing.split(" --> ");
      assert.equal(parts.length, 2, `timing line: ${timing}`);
      return { index: Number(index), startMs: timestampToMs(parts[0]), endMs: timestampToMs(parts[1]), lines };
    });
}

test("buildPromptFile writes one numbered prompt file per scene with timing and both prompts", () => {
  const p = project([
    scene(),
    scene({
      id: "scn_2",
      title: "Close",
      durationSec: 12,
      narration: "The town is safe.",
      imagePrompt: "Wide closing shot. Aspect ratio 16:9.",
      videoPrompt: "Slow pull-back from the harbor.",
    }),
  ]);

  const first = buildPromptFile(p, 0);
  assert.match(first, /^SCENE 01 — Hook\n/);
  assert.ok(first.includes("Time: 00:00:00–00:00:10 (10s)"));
  assert.ok(first.includes("Description: A lighthouse keeper finds a glowing map in the surf."));
  assert.ok(first.includes("Camera movement: Slow push-in on a medium shot"));
  assert.ok(first.includes("IMAGE PROMPT\nA cinematic lighthouse in a storm. Aspect ratio 16:9.\n"));
  assert.ok(first.includes("IMAGE-TO-VIDEO PROMPT\nSlow push-in toward the keeper. Environment: stormy sea.\n"));

  const second = buildPromptFile(p, 1);
  assert.match(second, /^SCENE 02 — Close\n/);
  assert.ok(second.includes("Time: 00:00:10–00:00:22 (12s)"));
  assert.equal(buildPromptFile(p, 5), "");
});

test("buildShotListCsv writes one row per scene and escapes commas, quotes, and newlines", () => {
  const narration = 'Line one.\nLine "two", with a comma.';
  const p = project([
    scene({
      title: 'Hook, "The Map"',
      durationSec: 9,
      narration,
      dialogue: [
        { speaker: "Keeper", line: "Who left this?" },
        { speaker: "Voice", line: "Run." },
      ],
    }),
    scene({
      id: "scn_2",
      title: "Close",
      durationSec: 6,
      narration: "",
      dialogue: [],
      imagePrompt: "Wide closing shot. Aspect ratio 16:9.",
    }),
  ]);

  const csv = buildShotListCsv(p);
  assert.equal(csv.charCodeAt(0), 0xfeff, "CSV starts with a UTF-8 BOM for spreadsheet apps");
  assert.ok(csv.endsWith("\r\n"));
  const rows = parseCsv(csv.replace(/^\uFEFF/, ""));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], [
    "scene",
    "title",
    "start",
    "end",
    "duration_sec",
    "description",
    "camera_movement",
    "image_prompt",
    "video_prompt",
    "narration",
    "dialogue",
    "sfx",
    "music",
  ]);
  for (const row of rows) assert.equal(row.length, 13);
  assert.equal(rows[1][0], "1");
  assert.equal(rows[1][1], 'Hook, "The Map"');
  assert.equal(rows[1][2], "00:00:00");
  assert.equal(rows[1][3], "00:00:09");
  assert.equal(rows[1][4], "9");
  assert.equal(rows[1][5], "A lighthouse keeper finds a glowing map in the surf.");
  assert.equal(rows[1][6], "Slow push-in on a medium shot");
  assert.equal(rows[1][7], "A cinematic lighthouse in a storm. Aspect ratio 16:9.");
  assert.equal(rows[1][8], "Slow push-in toward the keeper. Environment: stormy sea.");
  assert.equal(rows[1][9], narration);
  assert.equal(rows[1][10], "Keeper: Who left this? | Voice: Run.");
  assert.equal(rows[1][11], "Waves");
  assert.equal(rows[1][12], "Low strings");
  assert.equal(rows[2][0], "2");
  assert.equal(rows[2][1], "Close");
  assert.equal(rows[2][2], "00:00:09");
  assert.equal(rows[2][3], "00:00:15");
  assert.equal(rows[2][4], "6");
  assert.equal(rows[2][9], "");
  assert.equal(rows[2][10], "");
});

test("buildShotListCsv neutralizes cells that spreadsheet apps would run as formulas", () => {
  const p = project([
    scene({
      title: '=HYPERLINK("http://x")',
      description: "+sum(1,2)",
      cameraMovement: "@cmd",
      narration: "-2+3",
    }),
  ]);
  const csv = buildShotListCsv(p);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const rows = parseCsv(csv.replace(/^\uFEFF/, ""));
  assert.equal(rows[1][1], "'=HYPERLINK(\"http://x\")");
  assert.equal(rows[1][5], "'+sum(1,2)");
  assert.equal(rows[1][6], "'@cmd");
  assert.equal(rows[1][9], "'-2+3");
});

test("buildSceneSrt wraps narration into timed cues inside the scene", () => {
  const narration =
    "This is a long first sentence that will wrap into two lines because it keeps going on and on for a while. Then the story turns! Finally, the harbor lights come on.";
  const p = project([scene({ narration, durationSec: 20 })]);
  const srt = buildSceneSrt(p, 0);
  assert.ok(srt.startsWith("1\n00:00:00,000 --> "));
  assert.ok(srt.endsWith("\n"));

  const cues = parseSrt(srt);
  assert.ok(cues.length >= 3, "long narration splits into several cues");
  let previousEnd = 0;
  cues.forEach((cue, i) => {
    assert.equal(cue.index, i + 1);
    assert.ok(cue.lines.length >= 1 && cue.lines.length <= 2, "each cue has one or two lines");
    for (const line of cue.lines) assert.ok(line.length <= 42, `caption line is too long: ${line}`);
    assert.ok(cue.startMs >= previousEnd, "cues do not overlap");
    assert.ok(cue.endMs > cue.startMs, "each cue has time on screen");
    assert.ok(cue.endMs <= 20_000, "cues stay inside the scene");
    previousEnd = cue.endMs;
  });
  assert.equal(cues[0].startMs, 0);
  assert.equal(cues[cues.length - 1].endMs, 20_000);
  const words = cues.map((cue) => cue.lines.join(" ")).join(" ").replace(/\s+/g, " ").trim();
  assert.equal(words, narration);
});

test("buildSceneSrt keeps cues valid in a very short scene with many sentences", () => {
  const narration = Array.from({ length: 20 }, (_, i) => `Sentence number ${i + 1} is here.`).join(" ");
  const p = project([scene({ narration, durationSec: 2 })]);
  const cues = parseSrt(buildSceneSrt(p, 0));
  assert.equal(cues.length, 20);
  let previousEnd = 0;
  cues.forEach((cue, i) => {
    assert.equal(cue.index, i + 1);
    assert.ok(cue.startMs >= previousEnd && cue.startMs >= 0);
    assert.ok(cue.endMs > cue.startMs && cue.endMs <= 2000);
    previousEnd = cue.endMs;
  });
  assert.equal(cues[cues.length - 1].endMs, 2000);
});

test("captions split sentences on non-Latin punctuation and keep full-width marks", () => {
  const jp = project([scene({ narration: "最初の文です。二番目の文です！「三番目」です。", durationSec: 12 })]);
  const jpCues = parseSrt(buildSceneSrt(jp, 0));
  assert.equal(jpCues.length, 3);
  assert.deepEqual(
    jpCues.map((cue) => cue.lines.join("")),
    ["最初の文です。", "二番目の文です！", "「三番目」です。"],
  );
  assert.equal(jpCues[0].startMs, 0);
  assert.equal(jpCues[jpCues.length - 1].endMs, 12_000);

  const ar = project([scene({ narration: "هل وصلت؟ نعم وصلت. شكرا.", durationSec: 9 })]);
  const arCues = parseSrt(buildSceneSrt(ar, 0));
  assert.equal(arCues.length, 3);
  assert.deepEqual(
    arCues.map((cue) => cue.lines.join(" ")),
    ["هل وصلت؟", "نعم وصلت.", "شكرا."],
  );

  const hi = project([scene({ narration: "पहला वाक्य। दूसरा वाक्य।", durationSec: 8 })]);
  const hiCues = parseSrt(buildSceneSrt(hi, 0));
  assert.equal(hiCues.length, 2);
  assert.deepEqual(
    hiCues.map((cue) => cue.lines.join(" ")),
    ["पहला वाक्य।", "दूसरा वाक्य।"],
  );
});

test("captions do not split sentences at common abbreviations and initials", () => {
  const p = project([
    scene({
      narration: "Dr. Smith ran to the harbor. J. K. Rowling wrote it. The end.",
      durationSec: 15,
    }),
  ]);
  const cues = parseSrt(buildSceneSrt(p, 0));
  assert.equal(cues.length, 3);
  assert.deepEqual(
    cues.map((cue) => cue.lines.join(" ")),
    ["Dr. Smith ran to the harbor.", "J. K. Rowling wrote it.", "The end."],
  );
});

test("captions wrap long emoji words without breaking surrogate pairs", () => {
  const narration = `Start ${"😀".repeat(46)} end.`;
  const p = project([scene({ narration, durationSec: 8 })]);
  const cues = parseSrt(buildSceneSrt(p, 0));
  let longestLine = 0;
  for (const cue of cues) {
    for (const line of cue.lines) {
      assert.equal(hasLoneSurrogate(line), false, "caption line keeps surrogate pairs intact");
      const length = Array.from(line).length;
      assert.ok(length <= 42, `caption line has ${length} characters`);
      longestLine = Math.max(longestLine, length);
    }
  }
  assert.equal(longestLine, 42, "the long emoji word is split into full lines");
  const allText = cues
    .map((cue) => cue.lines.join(" "))
    .join(" ")
    .replace(/\s+/g, "");
  assert.equal(allText, narration.replace(/\s+/g, ""));
});

test("captions follow scene timing across scenes and skip scenes without narration", () => {
  const p = project([
    scene({ durationSec: 10, narration: "First scene line." }),
    scene({ id: "scn_2", title: "Silent", durationSec: 5, narration: "   " }),
    scene({ id: "scn_3", title: "Last", durationSec: 6, narration: "Last scene line." }),
  ]);

  const full = buildFullSrt(p);
  const cues = parseSrt(full);
  assert.equal(cues.length, 2);
  assert.deepEqual(cues.map((cue) => cue.index), [1, 2]);
  assert.equal(cues[0].startMs, 0);
  assert.equal(cues[0].endMs, 10_000);
  assert.equal(cues[1].startMs, 15_000);
  assert.equal(cues[1].endMs, 21_000);
  assert.deepEqual(cues[0].lines, ["First scene line."]);
  assert.deepEqual(cues[1].lines, ["Last scene line."]);

  assert.equal(buildSceneSrt(p, 1), "");
  assert.ok(buildSceneSrt(p, 2).startsWith("1\n00:00:15,000 --> 00:00:21,000\n"));
  assert.equal(buildFullSrt(project([scene({ narration: "" })])), "");
});

test("buildExportPackFiles lists numbered prompts, the CSV shot list, and caption files", () => {
  const p = project([
    scene(),
    scene({ id: "scn_2", title: "Silent Beat", durationSec: 8, narration: "   " }),
    scene({ id: "scn_3", title: "Harbor: Night & Day", durationSec: 5, narration: "The lights come on." }),
  ]);
  const files = buildExportPackFiles(p);
  assert.deepEqual(
    files.map((file) => file.name),
    [
      "prompts/01-hook.txt",
      "prompts/02-silent-beat.txt",
      "prompts/03-harbor-night-day.txt",
      "shot-list.csv",
      "captions/01-hook.srt",
      "captions/03-harbor-night-day.srt",
      "captions/full.srt",
    ],
  );
  assert.equal(files[0].data, buildPromptFile(p, 0));
  assert.equal(files[1].data, buildPromptFile(p, 1));
  assert.equal(files[2].data, buildPromptFile(p, 2));
  assert.equal(files[3].data, buildShotListCsv(p));
  assert.equal(files[4].data, buildSceneSrt(p, 0));
  assert.equal(files[5].data, buildSceneSrt(p, 2));
  assert.equal(files[6].data, buildFullSrt(p));
  assert.equal(sceneFileBase(0, "Café: Night & Day"), "01-cafe-night-day");
  assert.equal(sceneFileBase(11, "   "), "12-scene");
  assert.equal(sceneFileBase(0, "A".repeat(60)).length <= 43, true);
  assert.deepEqual(buildExportPackFiles(project([])), [
    { name: "shot-list.csv", data: buildShotListCsv(project([])) },
  ]);
  assert.deepEqual(buildExportPackFiles(project([], { blueprint: null })), []);
});

test("createZip writes a valid archive with stored entries and UTF-8 names", () => {
  const zip = createZip(
    [
      { name: "prompts/01-hook.txt", data: "Hello, scene!\n" },
      { name: "shot-list.csv", data: 'a,b\r\n"1","x"\r\n' },
      { name: "captions/café.srt", data: "unicode text\n" },
    ],
    new Date("2026-12-25T12:00:00Z"),
  );
  assert.deepEqual(readZip(zip), [
    { name: "prompts/01-hook.txt", data: "Hello, scene!\n" },
    { name: "shot-list.csv", data: 'a,b\r\n"1","x"\r\n' },
    { name: "captions/café.srt", data: "unicode text\n" },
  ]);
  assert.equal(createZip([], new Date()).length, 22, "an empty archive has only the end record");
});

test("buildExportPackZip packs every export pack file", () => {
  const p = project([
    scene(),
    scene({ id: "scn_2", title: "Close", durationSec: 12, narration: "The town is safe." }),
  ]);
  const files = buildExportPackFiles(p);
  const zip = buildExportPackZip(p, {}, new Date("2026-12-25T12:00:00Z"));
  assert.ok(zip instanceof Uint8Array);
  assert.deepEqual(readZip(zip), files);
});

test("buildExportPackFiles adds saved frames and clips by scene and skips scenes without them", () => {
  const p = project([
    scene(),
    scene({ id: "scn_2", title: "Close", durationSec: 12, narration: "The town is safe." }),
    scene({ id: "scn_3", title: "No Media", durationSec: 4, narration: "" }),
  ]);
  const frameBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  const clipBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  const files = buildExportPackFiles(p, {
    frames: {
      scn_1: { bytes: frameBytes, mimeType: "image/png" },
      scn_2: { bytes: new Uint8Array([0xff, 0xd8]), mimeType: "image/jpeg" },
      scn_missing: { bytes: new Uint8Array([1]), mimeType: "image/png" },
    },
    clips: {
      scn_1: { bytes: clipBytes, mimeType: "video/mp4" },
      scn_2: { bytes: new Uint8Array([0x1a, 0x45]), mimeType: "video/webm" },
    },
  });
  assert.deepEqual(
    files.map((file) => file.name),
    [
      "prompts/01-hook.txt",
      "prompts/02-close.txt",
      "prompts/03-no-media.txt",
      "frames/01-hook.png",
      "frames/02-close.jpg",
      "clips/01-hook.mp4",
      "clips/02-close.webm",
      "shot-list.csv",
      "captions/01-hook.srt",
      "captions/02-close.srt",
      "captions/full.srt",
    ],
  );
  assert.deepEqual(files[3].data, frameBytes);
  assert.deepEqual(files[5].data, clipBytes);
  assert.equal(
    files.some((file) => file.name.includes("no-media") && !file.name.startsWith("prompts/")),
    false,
    "the scene with no frame or clip has no media file",
  );
  // A clip without a frame, or a frame without a clip, is packed on its own.
  const partial = buildExportPackFiles(p, {
    clips: { scn_3: { bytes: clipBytes, mimeType: "video/mp4" } },
  });
  assert.deepEqual(
    partial.map((file) => file.name).filter((name) => name.startsWith("frames/") || name.startsWith("clips/")),
    ["clips/03-no-media.mp4"],
  );
});

test("buildExportPackZip stores saved media bytes unchanged", () => {
  const p = project([scene()]);
  const frameBytes = new Uint8Array(256).map((_, index) => index);
  const clipBytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const zip = buildExportPackZip(
    p,
    {
      frames: { scn_1: { bytes: frameBytes, mimeType: "image/webp" } },
      clips: { scn_1: { bytes: clipBytes, mimeType: "video/webm" } },
    },
    new Date("2026-12-25T12:00:00Z"),
  );
  const entries = readZipRaw(zip);
  const frame = entries.find((entry) => entry.name === "frames/01-hook.webp");
  const clip = entries.find((entry) => entry.name === "clips/01-hook.webm");
  assert.ok(frame && clip);
  assert.deepEqual(frame.data, frameBytes);
  assert.deepEqual(clip.data, clipBytes);
  const plain = buildExportPackZip(project([scene()]), {}, new Date("2026-12-25T12:00:00Z"));
  assert.equal(
    readZipRaw(plain).some((entry) => entry.name.startsWith("frames/") || entry.name.startsWith("clips/")),
    false,
    "a project with no saved media has no media folder",
  );
});

test("buildMediaZip packs only the requested media kind, in scene order", () => {
  const p = project([
    scene(),
    scene({ id: "scn_2", title: "Close", durationSec: 12, narration: "The town is safe." }),
    scene({ id: "scn_3", title: "No Frame", durationSec: 5, narration: "" }),
  ]);
  const frame1 = new Uint8Array([1, 2, 3]);
  const frame2 = new Uint8Array([4, 5]);
  const clip1 = new Uint8Array([9, 8, 7, 6]);
  const media = {
    frames: {
      scn_1: { bytes: frame1, mimeType: "image/png" },
      scn_2: { bytes: frame2, mimeType: "image/webp" },
    },
    clips: { scn_1: { bytes: clip1, mimeType: "video/mp4" } },
  };
  const framesZip = readZipRaw(buildMediaZip(p, "frames", media, new Date("2026-12-25T12:00:00Z")));
  assert.deepEqual(
    framesZip.map((entry) => entry.name),
    ["frames/01-hook.png", "frames/02-close.webp"],
  );
  assert.deepEqual(framesZip[0].data, frame1);
  assert.deepEqual(framesZip[1].data, frame2);

  const clipsZip = readZipRaw(buildMediaZip(p, "clips", media, new Date("2026-12-25T12:00:00Z")));
  assert.deepEqual(
    clipsZip.map((entry) => entry.name),
    ["clips/01-hook.mp4"],
  );
  assert.deepEqual(clipsZip[0].data, clip1);

  // No saved media of that kind gives an empty archive, not an error.
  assert.equal(buildMediaZip(p, "clips", {}, new Date("2026-12-25T12:00:00Z")).length, 22);
});

test("mediaExtension picks the file extension from the MIME type", () => {
  assert.equal(mediaExtension("frame", "image/png"), "png");
  assert.equal(mediaExtension("frame", "image/webp"), "webp");
  assert.equal(mediaExtension("frame", "image/jpeg"), "jpg");
  assert.equal(mediaExtension("frame", ""), "jpg");
  assert.equal(mediaExtension("clip", "video/webm"), "webm");
  assert.equal(mediaExtension("clip", "video/mp4"), "mp4");
  assert.equal(mediaExtension("clip", ""), "mp4");
});

test("Markdown and JSON export keep working", () => {
  const p = project([scene()]);
  const markdown = buildMarkdown(p);
  assert.ok(markdown.includes("## Storyboard"));
  assert.ok(markdown.includes("### Scene 01 — Hook"));
  assert.ok(markdown.includes("#### Image prompt"));
  assert.ok(markdown.includes("## Narration timeline"));

  const json = JSON.parse(buildJson(p));
  assert.equal(json.app, "PromptForge AI Studio");
  assert.equal(json.project.title, "The Glowing Map");
  assert.equal(json.project.blueprint.scenes.length, 1);
  assert.equal(json.project.blueprint.scenes[0].imagePrompt, "A cinematic lighthouse in a storm. Aspect ratio 16:9.");
});
