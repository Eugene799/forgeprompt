import type { Project } from "./types";
import { sceneStartTimes } from "./format.ts";

/**
 * Caption files (.srt) built from scene narration and scene timing.
 *
 * Narration is split into sentences, wrapped into one or two lines per cue, and
 * placed inside the scene's time range in proportion to the text length.
 */

const SRT_MAX_LINE = 42;
const SRT_MAX_LINES = 2;

// Sentence-ending marks for Latin, CJK, Arabic, and Devanagari text.
const TERMINAL_MARKS = /[.!?…。！？｡؟।॥]/;
// CJK sentence marks end a sentence even without a following space.
const WIDE_TERMINAL_MARKS = /[。！？｡]/;
const CLOSING_MARKS = /["'”’»)\]」』》）】〉]/;

// Titles and short forms that often end with a period but do not end a sentence.
const ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "fig",
  "approx",
  "e.g",
  "i.e",
]);

interface TimedCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface CaptionSet {
  /** One SRT string per scene, in scene order. Empty when the scene has no narration. */
  sceneSrts: string[];
  /** One SRT for the whole project on a single timeline. Empty when there is no narration. */
  fullSrt: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

function srtTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)},${String(millis).padStart(3, "0")}`;
}

/** Splits a long word into chunks of at most `max` code points (never splits a surrogate pair). */
function splitLongLine(line: string, max: number): string[] {
  const chars = Array.from(line);
  if (chars.length <= max) return [line];
  const parts: string[] = [];
  for (let i = 0; i < chars.length; i += max) parts.push(chars.slice(i, i + max).join(""));
  return parts;
}

function wrapCaptionWords(text: string, max: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let currentLength = 0;
  for (const word of words) {
    const wordLength = codePointLength(word);
    if (!current) {
      current = word;
      currentLength = wordLength;
    } else if (currentLength + 1 + wordLength <= max) {
      current = `${current} ${word}`;
      currentLength += 1 + wordLength;
    } else {
      lines.push(current);
      current = word;
      currentLength = wordLength;
    }
  }
  if (current) lines.push(current);
  return lines.flatMap((line) => splitLongLine(line, max));
}

function isAbbreviation(prefix: string): boolean {
  if (!prefix.endsWith(".") || prefix.endsWith("..")) return false;
  const word = prefix.slice(0, -1).match(/([A-Za-z]+(?:\.[A-Za-z]+)*)$/)?.[1];
  if (!word) return false;
  if (word.length === 1 && word === word.toUpperCase()) return true;
  return ABBREVIATIONS.has(word.toLowerCase());
}

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    current += ch;
    if (!TERMINAL_MARKS.test(ch)) continue;
    let run = ch;
    while (i + 1 < text.length && TERMINAL_MARKS.test(text[i + 1])) {
      i += 1;
      run += text[i];
      current += text[i];
    }
    let j = i + 1;
    while (j < text.length && CLOSING_MARKS.test(text[j])) {
      current += text[j];
      j += 1;
    }
    i = j - 1;
    const atBoundary = WIDE_TERMINAL_MARKS.test(run) || j >= text.length || /\s/.test(text[j]);
    if (!atBoundary) continue;
    if (run === "." && isAbbreviation(current.trimEnd().replace(/["'”’»)\]」』》）】〉]+$/, ""))) continue;
    const sentence = current.trim();
    if (sentence) out.push(sentence);
    current = "";
  }
  const rest = current.trim();
  if (rest) out.push(rest);
  return out;
}

/** Splits narration into caption cues: at most two lines of about 42 characters each. */
function narrationCues(narration: string): string[] {
  const text = narration.replace(/\s+/g, " ").trim();
  if (!text) return [];
  const cues: string[] = [];
  for (const sentence of splitSentences(text)) {
    const lines = wrapCaptionWords(sentence, SRT_MAX_LINE);
    for (let i = 0; i < lines.length; i += SRT_MAX_LINES) {
      cues.push(lines.slice(i, i + SRT_MAX_LINES).join("\n"));
    }
  }
  return cues;
}

/**
 * Places narration cues inside one scene's time range. Time is shared by text
 * length, and every cue stays inside [start, start + duration] with at least
 * one millisecond between cue boundaries.
 */
function timedSceneCues(narration: string, startSec: number, durationSec: number): TimedCue[] {
  const cues = narrationCues(narration);
  if (cues.length === 0) return [];
  const startMs = Math.round(startSec * 1000);
  const durationMs = Math.max(1, Math.round(durationSec * 1000));
  const endMs = startMs + durationMs;
  while (cues.length > durationMs) {
    const last = cues.pop();
    if (!last) break;
    cues[cues.length - 1] = `${cues[cues.length - 1]} ${last.replace(/\n/g, " ")}`;
  }
  const weights = cues.map((cue) => Math.max(1, cue.replace(/\s+/g, "").length));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const boundaries: number[] = [startMs];
  let weightSoFar = 0;
  for (let i = 0; i < cues.length - 1; i++) {
    weightSoFar += weights[i];
    const raw = startMs + Math.round((durationMs * weightSoFar) / totalWeight);
    const latest = endMs - (cues.length - (i + 1));
    const next = Math.min(Math.max(raw, boundaries[boundaries.length - 1] + 1), latest);
    boundaries.push(next);
  }
  boundaries.push(endMs);
  return cues.map((text, i) => ({ startMs: boundaries[i], endMs: boundaries[i + 1], text }));
}

function srtBlocks(cues: TimedCue[]): string {
  return cues.map((cue, index) => `${index + 1}\n${srtTime(cue.startMs)} --> ${srtTime(cue.endMs)}\n${cue.text}\n`).join("\n");
}

/** Builds every caption file for a project in one pass over the scenes. */
export function buildCaptions(project: Project): CaptionSet {
  const bp = project.blueprint;
  if (!bp) return { sceneSrts: [], fullSrt: "" };
  const starts = sceneStartTimes(bp.scenes);
  const allCues: TimedCue[] = [];
  const sceneSrts = bp.scenes.map((scene, index) => {
    const cues = timedSceneCues(scene.narration, starts[index], scene.durationSec);
    allCues.push(...cues);
    return srtBlocks(cues);
  });
  return { sceneSrts, fullSrt: srtBlocks(allCues) };
}

/** SRT captions for one scene, timed inside that scene. Returns an empty string when there is no narration. */
export function buildSceneSrt(project: Project, sceneIndex: number): string {
  return buildCaptions(project).sceneSrts[sceneIndex] ?? "";
}

/** One SRT file for the whole project, with cue numbers and timings across all scenes. */
export function buildFullSrt(project: Project): string {
  return buildCaptions(project).fullSrt;
}
