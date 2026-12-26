"use client";

import CopyButton from "@/components/CopyButton";
import { buildVideoPrompt } from "@/lib/prompting";
import { withContinuityVideoPrompt } from "@/lib/continuity";
import { VIDEO_MODELS } from "@/lib/options";
import type { VideoDirection } from "@/lib/types";
import RewriteControl from "./RewriteControl";
import { isRegenerating, type PanelProps } from "./types";

const DIRECTION_FIELDS: { key: keyof VideoDirection; label: string; placeholder: string }[] = [
  { key: "subject", label: "Subject", placeholder: "Who or what is on screen" },
  { key: "action", label: "Action", placeholder: "What the subject does" },
  { key: "camera", label: "Camera movement", placeholder: "Push-in, tracking shot, orbit…" },
  { key: "environment", label: "Environment motion", placeholder: "Fog, wind, water, crowds…" },
  { key: "lighting", label: "Lighting changes", placeholder: "How the light moves or shifts" },
  { key: "timing", label: "Timing", placeholder: "Duration and pacing" },
  { key: "transition", label: "Transition", placeholder: "How the shot cuts to the next scene" },
  { key: "sound", label: "Sound direction", placeholder: "Ambience, music, effects" },
];

export default function VideoPromptPanel({ project, updateSettings, updateBlueprint, callGenerate, busy }: PanelProps) {
  const bp = project.blueprint;
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  function updateDirection(sceneId: string, field: keyof VideoDirection, value: string) {
    updateBlueprint((b) => ({
      ...b,
      scenes: b.scenes.map((s) => {
        if (s.id !== sceneId) return s;
        const direction = { ...s.videoDirection, [field]: value };
        return {
          ...s,
          videoDirection: direction,
          videoPrompt: withContinuityVideoPrompt(buildVideoPrompt(direction, project, 0), s, project, b),
        };
      }),
    }));
  }

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Image-to-video director</h2>
        <p className="mt-1 mb-4 text-xs leading-relaxed text-slate-500">
          Make a real clip from a scene key frame in Storyboard Studio, or copy these prompts into another
          image-to-video tool. Clips include the scene&apos;s continuity lock so characters, locations, and style
          stay the same. Every prompt is built from subject, action, camera,
          environment, lighting, timing, transition, and sound. Edit any direction field and the prompt updates
          automatically. Add guidance and rewrite one scene, or leave guidance empty for a fresh variation. The
          direction fields update to match, and the current prompt is saved in History first.
        </p>
        <div className="max-w-xs">
          <label className="label" htmlFor="vid-model">
            Target video generator
          </label>
          <select
            id="vid-model"
            className="input"
            value={project.targetVideoModel}
            onChange={(e) => updateSettings({ targetVideoModel: e.target.value }, { rebuild: "video", immediate: true })}
          >
            {VIDEO_MODELS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-4">
        {bp.scenes.map((s, i) => (
          <div key={s.id} className="card p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-xs font-semibold text-accent">SCENE {String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-sm font-semibold text-white">{s.title}</h3>
                <span className="chip">{s.durationSec}s</span>
              </div>
              <CopyButton text={s.videoPrompt} label="Copy prompt" />
            </div>

            <div className="label">Image-to-video prompt</div>
            <textarea
              className="prompt-box min-h-28"
              value={s.videoPrompt}
              onChange={(e) =>
                updateBlueprint((b) => ({
                  ...b,
                  scenes: b.scenes.map((sc) => (sc.id === s.id ? { ...sc, videoPrompt: e.target.value } : sc)),
                }))
              }
              aria-label={`Video prompt for scene ${i + 1}`}
            />
            <div className="mt-2.5">
              <RewriteControl
                inputLabel={`Guidance for scene ${i + 1} video prompt`}
                placeholder="Guidance (optional): closer camera, add rain, more urgency…"
                buttonLabel="↻ Rewrite prompt"
                busyLabel="Rewriting…"
                busy={isRegenerating(busy, s.id, "video")}
                disabled={busy !== null}
                onRewrite={(guidance) =>
                  callGenerate({ action: "scene-prompts", sceneId: s.id, kind: "video", guidance: guidance || undefined })
                }
              />
            </div>

            <details className="group mt-4">
              <summary className="cursor-pointer text-xs font-semibold tracking-wider text-slate-400 uppercase select-none hover:text-white">
                Video direction (8 parts)
              </summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {DIRECTION_FIELDS.map((f) => (
                  <div key={f.key}>
                    <label className="label">{f.label}</label>
                    <textarea
                      className="textarea text-xs"
                      rows={2}
                      value={s.videoDirection[f.key]}
                      placeholder={f.placeholder}
                      onChange={(e) => updateDirection(s.id, f.key, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            </details>
          </div>
        ))}
      </div>
    </div>
  );
}
