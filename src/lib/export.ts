import type { Project, Scene } from "./types";
import { optionLabel, contentType, formatOption, IMAGE_MODELS, VIDEO_MODELS, NARRATION_STYLES } from "./options.ts";
import { formatDuration, sceneRange, sceneStartTimes } from "./format.ts";
import { settingsFrom } from "./project-input.ts";
import { videoDirectionBlock } from "./prompting.ts";
import { buildCaptions } from "./captions.ts";
import { createZip } from "./zip.ts";

export { buildFullSrt, buildSceneSrt } from "./captions.ts";

export function buildMarkdown(project: Project): string {
  const bp = project.blueprint;
  if (!bp) return `# ${project.title}\n\nNo blueprint has been generated yet.\n`;
  const ct = contentType(project.contentType);
  const fmt = formatOption(project.contentType, project.format);
  const total = bp.scenes.reduce((a, s) => a + s.durationSec, 0);
  let cursor = 0;
  const starts = bp.scenes.map((s) => {
    const start = cursor;
    cursor += s.durationSec;
    return start;
  });
  const lines: string[] = [];

  lines.push(`# ${bp.title || project.title}`);
  lines.push("");
  lines.push(`> ${bp.logline}`);
  lines.push("");
  lines.push("## Project settings");
  lines.push(`- Content type: ${ct.label}`);
  lines.push(`- Format: ${fmt.label}`);
  lines.push(`- Total duration: ${formatDuration(total)} (${bp.scenes.length} scenes)`);
  lines.push(`- Visual style: ${project.style}`);
  lines.push(`- Mood: ${project.mood}`);
  lines.push(`- Aspect ratio: ${project.aspectRatio}`);
  lines.push(`- Language: ${project.language}`);
  lines.push(`- Narration style: ${optionLabel(NARRATION_STYLES, project.narrationStyle)}`);
  lines.push(`- Image prompt target: ${optionLabel(IMAGE_MODELS, project.targetImageModel)}`);
  lines.push(`- Video prompt target: ${optionLabel(VIDEO_MODELS, project.targetVideoModel)}`);
  lines.push("");

  lines.push("## Concept");
  lines.push(bp.concept);
  lines.push("");
  lines.push(`**Opening hook:** ${bp.hook}`);
  lines.push("");

  if (bp.plot.length > 0) {
    lines.push("## Plot structure");
    bp.plot.forEach((p, i) => lines.push(`${i + 1}. ${p}`));
    lines.push("");
  }

  if (bp.characters.length > 0) {
    lines.push("## Characters");
    for (const c of bp.characters) {
      lines.push(`### ${c.name} — ${c.role}`);
      if (c.description) lines.push(c.description);
      lines.push(`- Appearance: ${c.appearance}`);
      lines.push(`- Wardrobe: ${c.wardrobe}`);
      lines.push(`- Voice: ${c.voice}`);
      lines.push("");
    }
  }

  if (bp.continuity) {
    lines.push("## Continuity lock");
    if (bp.continuity.style) lines.push(`- Style: ${bp.continuity.style}`);
    for (const loc of bp.continuity.locations) {
      lines.push(`- Location: ${loc.name}${loc.description ? ` — ${loc.description}` : ""}`);
    }
    lines.push("");
  }

  lines.push("## Storyboard");
  lines.push("");
  bp.scenes.forEach((s, i) => {
    lines.push(`### Scene ${String(i + 1).padStart(2, "0")} — ${s.title}`);
    lines.push(`**Time:** ${sceneRange(starts[i], s.durationSec)} (${formatDuration(s.durationSec)})`);
    lines.push("");
    lines.push(`**Description:** ${s.description}`);
    lines.push("");
    lines.push(`**Camera movement:** ${s.cameraMovement}`);
    lines.push("");
    lines.push("**Dialogue:**");
    if (s.dialogue.length === 0) lines.push("_No dialogue._");
    else s.dialogue.forEach((d) => lines.push(`- ${d.speaker}: "${d.line}"`));
    lines.push("");
    lines.push(`**Narration:** ${s.narration || "_None_"}`);
    lines.push("");
    lines.push(`**Sound effects:** ${s.sfx}`);
    lines.push(`**Music:** ${s.music}`);
    lines.push("");
    lines.push("#### Image prompt");
    lines.push("```text");
    lines.push(s.imagePrompt);
    lines.push("```");
    lines.push("");
    lines.push("#### Image-to-video prompt");
    lines.push("```text");
    lines.push(s.videoPrompt);
    lines.push("```");
    lines.push("");
    lines.push("#### Video direction");
    lines.push("```text");
    lines.push(videoDirectionBlock(s.videoDirection));
    lines.push("```");
    lines.push("");
  });

  lines.push("## Narration timeline");
  lines.push("");
  lines.push("| Scene | Time | Duration | Narration | Suggested visual |");
  lines.push("| --- | --- | --- | --- | --- |");
  bp.scenes.forEach((s, i) => {
    const narr = (s.narration || "—").replace(/\|/g, "\\|").replace(/\n/g, " ");
    const vis = s.description.replace(/\|/g, "\\|").replace(/\n/g, " ");
    lines.push(`| ${String(i + 1).padStart(2, "0")} · ${s.title} | ${sceneRange(starts[i], s.durationSec)} | ${formatDuration(s.durationSec)} | ${narr} | ${vis} |`);
  });
  lines.push("");
  lines.push("---");
  lines.push(`Generated with PromptForge AI Studio${bp.generatedBy === "llm" ? "" : " (built-in blueprint engine)"}.`);
  lines.push("");

  return lines.join("\n");
}

export function buildJson(project: Project): string {
  const payload = {
    app: "PromptForge AI Studio",
    exportedAt: new Date().toISOString(),
    project: {
      title: project.title,
      settings: settingsFrom(project),
      blueprint: project.blueprint,
    },
  };
  return JSON.stringify(payload, null, 2);
}

// ---------------------------------------------------------------------------
// Production export pack: numbered scene prompt files, CSV shot list, SRT captions
// ---------------------------------------------------------------------------

export interface ExportPackFile {
  /** Path inside the ZIP archive. */
  name: string;
  data: string | Uint8Array;
}

/** One saved key frame or clip loaded for the export pack. */
export interface ExportMediaFile {
  bytes: Uint8Array;
  mimeType: string;
}

/** Saved storyboard media for the export pack, keyed by scene id. */
export interface ExportPackMedia {
  frames?: Record<string, ExportMediaFile>;
  clips?: Record<string, ExportMediaFile>;
}

/** File extension for a saved key frame or clip, from its MIME type. */
export function mediaExtension(kind: "frame" | "clip", mimeType: string): string {
  if (kind === "frame") {
    if (mimeType === "image/png") return "png";
    if (mimeType === "image/webp") return "webp";
    return "jpg";
  }
  return mimeType === "video/webm" ? "webm" : "mp4";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** HH:MM:SS clock text for tables and prompt files. */
function clockText(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

/** File-name friendly scene title: lowercase ASCII words joined by single hyphens. */
function fileSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "scene";
}

/** Numbered base name for scene files, for example "01-hook". */
export function sceneFileBase(index: number, title: string): string {
  return `${String(index + 1).padStart(2, "0")}-${fileSlug(title)}`;
}

/** Archive path for one saved key frame or clip, for example "frames/01-hook.jpg". */
function mediaFilePath(kind: "frame" | "clip", index: number, title: string, mimeType: string): string {
  const folder = kind === "frame" ? "frames" : "clips";
  return `${folder}/${sceneFileBase(index, title)}.${mediaExtension(kind, mimeType)}`;
}

function promptFileText(scene: Scene, sceneNumber: number, startSec: number): string {
  const end = startSec + scene.durationSec;
  return [
    `SCENE ${String(sceneNumber).padStart(2, "0")} — ${scene.title}`,
    `Time: ${clockText(startSec)}–${clockText(end)} (${scene.durationSec}s)`,
    `Description: ${scene.description}`,
    `Camera movement: ${scene.cameraMovement}`,
    "",
    "IMAGE PROMPT",
    scene.imagePrompt,
    "",
    "IMAGE-TO-VIDEO PROMPT",
    scene.videoPrompt,
    "",
  ].join("\n");
}

/** One prompt file for a scene: header, timing, description, image prompt, and video prompt. */
export function buildPromptFile(project: Project, sceneIndex: number): string {
  const bp = project.blueprint;
  if (!bp) return "";
  const scene = bp.scenes[sceneIndex];
  if (!scene) return "";
  return promptFileText(scene, sceneIndex + 1, sceneStartTimes(bp.scenes)[sceneIndex]);
}

// CSV shot list

const SHOT_LIST_COLUMNS = [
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
];

function csvCell(value: string): string {
  // Spreadsheet apps run cells that start with these characters as formulas. A leading apostrophe keeps the text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe) || /^\s|\s$/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** CSV shot list: one row per scene with timing, prompts, narration, dialogue, and sound. Starts with a UTF-8 BOM. */
export function buildShotListCsv(project: Project): string {
  const bp = project.blueprint;
  const rows: string[][] = [SHOT_LIST_COLUMNS];
  if (bp) {
    const starts = sceneStartTimes(bp.scenes);
    bp.scenes.forEach((scene, index) => {
      const dialogue = scene.dialogue
        .filter((line) => line.line.trim())
        .map((line) => (line.speaker.trim() ? `${line.speaker.trim()}: ${line.line.trim()}` : line.line.trim()))
        .join(" | ");
      rows.push([
        String(index + 1),
        scene.title,
        clockText(starts[index]),
        clockText(starts[index] + scene.durationSec),
        String(scene.durationSec),
        scene.description,
        scene.cameraMovement,
        scene.imagePrompt,
        scene.videoPrompt,
        scene.narration,
        dialogue,
        scene.sfx,
        scene.music,
      ]);
    });
  }
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/**
 * Files in the production export pack, in archive order:
 * - prompts/NN-scene.txt: one numbered prompt file per scene
 * - frames/NN-scene.<ext>: saved key frame for each scene that has one
 * - clips/NN-scene.<ext>: saved video clip for each scene that has one
 * - shot-list.csv: one row per scene
 * - captions/NN-scene.srt: captions for each narrated scene
 * - captions/full.srt: all captions on one timeline, when there is narration
 */
export function buildExportPackFiles(project: Project, media: ExportPackMedia = {}): ExportPackFile[] {
  const bp = project.blueprint;
  if (!bp) return [];
  const starts = sceneStartTimes(bp.scenes);
  const files: ExportPackFile[] = [];
  bp.scenes.forEach((scene, index) => {
    files.push({
      name: `prompts/${sceneFileBase(index, scene.title)}.txt`,
      data: promptFileText(scene, index + 1, starts[index]),
    });
  });
  bp.scenes.forEach((scene, index) => {
    const frame = media.frames?.[scene.id];
    if (!frame) return;
    files.push({ name: mediaFilePath("frame", index, scene.title, frame.mimeType), data: frame.bytes });
  });
  bp.scenes.forEach((scene, index) => {
    const clip = media.clips?.[scene.id];
    if (!clip) return;
    files.push({ name: mediaFilePath("clip", index, scene.title, clip.mimeType), data: clip.bytes });
  });
  files.push({ name: "shot-list.csv", data: buildShotListCsv(project) });
  const captions = buildCaptions(project);
  bp.scenes.forEach((scene, index) => {
    const srt = captions.sceneSrts[index];
    if (srt) files.push({ name: `captions/${sceneFileBase(index, scene.title)}.srt`, data: srt });
  });
  if (captions.fullSrt) files.push({ name: "captions/full.srt", data: captions.fullSrt });
  return files;
}

/** Production export pack as a ZIP archive, built in the browser from the current project and its saved media. */
export function buildExportPackZip(
  project: Project,
  media: ExportPackMedia = {},
  date: Date = new Date(),
): Uint8Array<ArrayBuffer> {
  return createZip(buildExportPackFiles(project, media), date);
}

/** One ZIP with all saved key frames or all saved clips for the project, in scene order. */
export function buildMediaZip(
  project: Project,
  kind: "frames" | "clips",
  media: ExportPackMedia = {},
  date: Date = new Date(),
): Uint8Array<ArrayBuffer> {
  const bp = project.blueprint;
  const files: ExportPackFile[] = [];
  if (bp) {
    const mediaKind = kind === "frames" ? "frame" : "clip";
    const saved = (kind === "frames" ? media.frames : media.clips) ?? {};
    bp.scenes.forEach((scene, index) => {
      const file = saved[scene.id];
      if (!file) return;
      files.push({ name: mediaFilePath(mediaKind, index, scene.title, file.mimeType), data: file.bytes });
    });
  }
  return createZip(files, date);
}
