"use client";

import { useState } from "react";
import CopyButton from "@/components/CopyButton";
import { formatDuration, readingSeconds, sceneRange } from "@/lib/format";
import { NARRATION_STYLES } from "@/lib/options";
import type { NarrationStyle } from "@/lib/types";
import UsageHint from "@/components/UsageHint";
import GenerateButton from "@/components/GenerateButton";
import type { PanelProps } from "./types";

const DELIVERY: Record<string, string> = {
  cinematic: "Warm, low voice. Slow pace, with a short breath before each key line. Let the final line land and hold.",
  documentary: "Calm, measured, neutral delivery. Clear articulation and a steady pace. Let facts breathe.",
  social: "Bright, fast, direct. Punch the first three words of each scene. Keep energy high and sentences short.",
};

const SPEED: Record<string, string> = {
  cinematic: "0.9×–0.95× with slight pauses",
  documentary: "1.0× with steady rhythm",
  social: "1.05×–1.15× with tight cuts",
};

export default function NarrationPanel({ project, updateBlueprint, callGenerate, busy, usage }: PanelProps) {
  const bp = project.blueprint;
  const [styleChoice, setStyleChoice] = useState<string>(project.narrationStyle);
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  const scenes = bp.scenes;
  let cursor = 0;
  const ranges = scenes.map((s) => {
    const start = cursor;
    cursor += s.durationSec;
    return { start, end: start + s.durationSec };
  });
  const totalSec = ranges.length ? ranges[ranges.length - 1].end : 0;
  const totalEstimate = scenes.reduce((a, s) => a + readingSeconds(s.narration || ""), 0);

  const narrationScript = scenes
    .map((s, i) => `SCENE ${String(i + 1).padStart(2, "0")} | ${sceneRange(ranges[i].start, s.durationSec)}\n${s.narration || "(no narration)"}`)
    .join("\n\n");

  const styleChanged = styleChoice !== project.narrationStyle;

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Narration studio</h2>
        <p className="mt-1 mb-4 text-xs leading-relaxed text-slate-500">
          Choose a delivery style and check that each line fits its scene. The timeline splits narration across scenes
          and estimates speaking time at 150 words per minute.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="label" htmlFor="narr-style">
              Narration style
            </label>
            <select id="narr-style" className="input" value={styleChoice} onChange={(e) => setStyleChoice(e.target.value)}>
              {NARRATION_STYLES.map((n) => (
                <option key={n.value} value={n.value}>
                  {n.label} — {n.blurb}
                </option>
              ))}
            </select>
            <p className="mt-2 text-xs text-slate-500">
              Language: <span className="text-slate-300">{project.language}</span>
            </p>
            {(styleChanged || busy?.type === "full") && (
              <div className="mt-3 flex flex-col items-start gap-1">
                <GenerateButton
                  label="Apply style and rewrite blueprint"
                  busyLabel="Rewriting…"
                  busy={busy?.type === "full"}
                  usage={usage?.usage.blueprint}
                  onClick={() => void callGenerate({ action: "full", settings: { narrationStyle: styleChoice as NarrationStyle } })}
                  disabled={busy !== null}
                  className="btn btn-primary btn-sm"
                />
                <UsageHint label="blueprint generations" usage={usage?.usage.blueprint} />
              </div>
            )}
            {styleChanged && (
              <p className="mt-2 text-[11px] leading-relaxed text-amber-300/80">
                This rebuilds the blueprint with the new narration style. The current blueprint, including your scene
                edits, is saved in History first.
              </p>
            )}
          </div>
          <div className="rounded-lg border border-line bg-panel2 p-4">
            <div className="label">Voice delivery guide</div>
            <p className="text-sm leading-relaxed text-slate-300">{DELIVERY[styleChoice] ?? DELIVERY.cinematic}</p>
            <p className="mt-2 text-xs text-slate-500">
              Suggested voice speed: {SPEED[styleChoice] ?? SPEED.cinematic}. Use a male, female, or neutral voice to fit
              the scene.
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-400">
          Total narration: approx. <span className="font-semibold text-slate-200">{formatDuration(totalEstimate)}</span> for a{" "}
          <span className="font-semibold text-slate-200">{formatDuration(totalSec)}</span> production
        </div>
        <CopyButton text={narrationScript} label="Copy narration script" />
      </div>

      <div className="space-y-4">
        {scenes.map((s, i) => {
          const est = readingSeconds(s.narration || "");
          const over = est > s.durationSec + 1;
          return (
            <div key={s.id} className="card p-5">
              <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="font-mono text-xs font-semibold text-accent">SCENE {String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-sm font-semibold text-white">{s.title}</h3>
                <span className="ml-auto rounded-md bg-panel2 px-2 py-0.5 font-mono text-xs text-slate-300">
                  {sceneRange(ranges[i].start, s.durationSec)}
                </span>
              </div>
              <textarea
                className="textarea min-h-20"
                value={s.narration}
                placeholder="Write the narration for this scene…"
                onChange={(e) =>
                  updateBlueprint((b) => ({
                    ...b,
                    scenes: b.scenes.map((sc) => (sc.id === s.id ? { ...sc, narration: e.target.value } : sc)),
                  }))
                }
                aria-label={`Narration for scene ${i + 1}`}
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className={over ? "text-amber-300" : "text-emerald-400/90"}>
                  {est === 0
                    ? "No narration in this scene"
                    : over
                      ? `Approx. ${est}s spoken — may run over the ${s.durationSec}s scene`
                      : `Approx. ${est}s spoken — fits the ${s.durationSec}s scene`}
                </span>
                <span className="text-slate-500">Suggested visual: {s.description.length > 90 ? `${s.description.slice(0, 90)}…` : s.description}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
