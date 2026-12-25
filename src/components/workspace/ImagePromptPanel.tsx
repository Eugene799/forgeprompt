"use client";

import CopyButton from "@/components/CopyButton";
import { ASPECT_RATIOS, IMAGE_MODELS, MOODS, STYLES } from "@/lib/options";
import type { AspectRatio } from "@/lib/types";
import RewriteControl from "./RewriteControl";
import { isRegenerating, type PanelProps } from "./types";

export default function ImagePromptPanel({ project, updateSettings, updateBlueprint, callGenerate, busy }: PanelProps) {
  const bp = project.blueprint;
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Prompt controls</h2>
        <p className="mt-1 mb-4 text-xs text-slate-500">
          Each scene gets one image prompt in the format of your target generator. Changing a control rebuilds every
          image prompt in this project. Add guidance and rewrite one scene, or leave guidance empty for a fresh take.
          The current prompt is saved in History first.
        </p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label" htmlFor="img-model">
              Target generator
            </label>
            <select
              id="img-model"
              className="input"
              value={project.targetImageModel}
              onChange={(e) => updateSettings({ targetImageModel: e.target.value }, { rebuild: "image", immediate: true })}
            >
              {IMAGE_MODELS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="img-style">
              Style
            </label>
            <select
              id="img-style"
              className="input"
              value={project.style}
              onChange={(e) => updateSettings({ style: e.target.value }, { rebuild: "all", immediate: true })}
            >
              {STYLES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="img-mood">
              Mood
            </label>
            <select
              id="img-mood"
              className="input"
              value={project.mood}
              onChange={(e) => updateSettings({ mood: e.target.value }, { rebuild: "all", immediate: true })}
            >
              {MOODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="img-ratio">
              Aspect ratio
            </label>
            <select
              id="img-ratio"
              className="input"
              value={project.aspectRatio}
              onChange={(e) => updateSettings({ aspectRatio: e.target.value as AspectRatio }, { rebuild: "all", immediate: true })}
            >
              {ASPECT_RATIOS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        {bp.scenes.map((s, i) => (
          <div key={s.id} className="card p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-xs font-semibold text-accent">SCENE {String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-sm font-semibold text-white">{s.title}</h3>
              </div>
              <CopyButton text={s.imagePrompt} label="Copy prompt" />
            </div>
            <p className="mb-2.5 text-xs leading-relaxed text-slate-500">{s.description}</p>
            <textarea
              className="prompt-box min-h-28"
              value={s.imagePrompt}
              onChange={(e) =>
                updateBlueprint((b) => ({
                  ...b,
                  scenes: b.scenes.map((sc) => (sc.id === s.id ? { ...sc, imagePrompt: e.target.value } : sc)),
                }))
              }
              aria-label={`Image prompt for scene ${i + 1}`}
            />
            <div className="mt-2.5">
              <RewriteControl
                inputLabel={`Guidance for scene ${i + 1} image prompt`}
                placeholder="Guidance (optional): darker mood, closer shot, add rain…"
                buttonLabel="↻ Rewrite prompt"
                busyLabel="Rewriting…"
                busy={isRegenerating(busy, s.id, "image")}
                disabled={busy !== null}
                onRewrite={(guidance) =>
                  callGenerate({ action: "scene-prompts", sceneId: s.id, kind: "image", guidance: guidance || undefined })
                }
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
