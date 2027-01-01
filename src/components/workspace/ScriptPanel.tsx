"use client";

import CopyButton from "@/components/CopyButton";
import { sceneRange } from "@/lib/format";
import { contentType } from "@/lib/options";
import type { Character } from "@/lib/types";
import RewriteControl from "./RewriteControl";
import UsageHint from "@/components/UsageHint";
import GenerateButton from "@/components/GenerateButton";
import type { PanelProps } from "./types";

export default function ScriptPanel({ project, updateBlueprint, callGenerate, busy, usage }: PanelProps) {
  const bp = project.blueprint;
  if (!bp) return <p className="text-sm text-slate-400">No blueprint yet.</p>;

  const shortForm = contentType(project.contentType).kind === "short";

  let cursor = 0;
  const ranges = bp.scenes.map((s) => {
    const start = cursor;
    cursor += s.durationSec;
    return sceneRange(start, s.durationSec);
  });

  function updateCharacter(id: string, field: keyof Character, value: string) {
    updateBlueprint((b) => ({
      ...b,
      characters: b.characters.map((c) => (c.id === id ? { ...c, [field]: value } : c)),
    }));
  }

  function remake() {
    const summary = shortForm ? "Make a 5-minute long-form version" : "Make a 60-second short version";
    if (!window.confirm(`${summary}? Your current blueprint is saved in History first.`)) return;
    if (shortForm) {
      void callGenerate({
        action: "full",
        settings: { contentType: "long-form", format: "5min", durationSec: 300, sceneCount: Math.max(6, Math.min(10, project.sceneCount)) },
      });
    } else {
      void callGenerate({
        action: "full",
        settings: { contentType: "short-form", format: "60s", durationSec: 60, sceneCount: 4 },
      });
    }
  }

  function regenerateBlueprint() {
    if (!window.confirm("Regenerate the blueprint from the original idea and settings? Your current blueprint is saved in History first.")) return;
    void callGenerate({ action: "full" });
  }

  const scriptText = bp.scenes
    .map((s, i) => {
      const lines: string[] = [];
      lines.push(`SCENE ${String(i + 1).padStart(2, "0")} — ${s.title.toUpperCase()} (${ranges[i]})`);
      lines.push(s.description);
      if (s.dialogue.length > 0) {
        lines.push("");
        s.dialogue.forEach((d) => lines.push(`${d.speaker.toUpperCase()}: ${d.line}`));
      }
      if (s.narration) {
        lines.push("");
        lines.push(`NARRATION: ${s.narration}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");

  return (
    <div className="space-y-6">
      <div className="card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Production blueprint</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {bp.generatedBy === "llm" ? "Written by the AI writer." : "Written by the built-in blueprint engine (English text)."}{" "}
              Every rewrite saves the current blueprint to History first.
            </p>
          </div>
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <div className="flex flex-wrap gap-2">
              <GenerateButton
                label={shortForm ? "↔ Make a 5-minute long-form version" : "↔ Make a 60-second short version"}
                busyLabel="Working…"
                busy={busy?.type === "full"}
                usage={usage?.usage.blueprint}
                onClick={remake}
                disabled={busy !== null}
              />
              <GenerateButton
                label="↻ Regenerate blueprint"
                busyLabel="Working…"
                busy={busy?.type === "full"}
                usage={usage?.usage.blueprint}
                onClick={regenerateBlueprint}
                disabled={busy !== null}
                title="Generate a fresh blueprint from the same idea and settings"
              />
            </div>
            <UsageHint label="blueprint generations" usage={usage?.usage.blueprint} />
          </div>
        </div>

        <p className="text-lg leading-snug font-medium text-white italic">&ldquo;{bp.logline}&rdquo;</p>
        <p className="mt-3 text-sm leading-relaxed text-slate-300">{bp.concept}</p>

        <div className="mt-4 rounded-lg border border-line bg-panel2 p-3.5">
          <div className="label mb-1">Opening hook</div>
          <p className="text-sm leading-relaxed text-slate-200">{bp.hook}</p>
        </div>

        <div className="mt-4 rounded-lg border border-line bg-panel2 p-3.5">
          <div className="label">Guided rewrite</div>
          <p className="mb-2 text-xs leading-relaxed text-slate-500">
            Describe what to change in the blueprint. Your current blueprint, including manual edits, is saved in
            History first.
          </p>
          <RewriteControl
            inputLabel="Guidance for blueprint rewrite"
            placeholder="e.g. Make the tone darker, add a twist, shorten the logline…"
            suggestions={["Darker tone", "Stronger opening hook", "Shorten the logline", "Add a twist"]}
            buttonLabel="↻ Rewrite blueprint"
            usage={usage?.usage.blueprint}
            busyLabel="Rewriting…"
            busy={busy?.type === "full"}
            disabled={busy !== null}
            requireGuidance
            onRewrite={(guidance) => callGenerate({ action: "full", guidance })}
          />
          <UsageHint label="blueprint generations" usage={usage?.usage.blueprint} className="mt-2" />
        </div>

        {bp.plot.length > 0 && (
          <div className="mt-4">
            <div className="label">Plot structure</div>
            <ol className="space-y-1.5">
              {bp.plot.map((p, i) => (
                <li key={i} className="flex gap-2.5 text-sm leading-relaxed text-slate-300">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-panel2 text-[10px] font-bold text-accent">
                    {i + 1}
                  </span>
                  <span>{p}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      {bp.characters.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold tracking-wider text-slate-300 uppercase">Characters</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {bp.characters.map((c) => (
              <div key={c.id} className="card p-4">
                <div className="mb-3 flex items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-bold text-accent">
                    {c.name.slice(0, 2).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <input
                      className="input font-semibold"
                      value={c.name}
                      onChange={(e) => updateCharacter(c.id, "name", e.target.value)}
                      aria-label="Character name"
                    />
                  </div>
                  <input
                    className="input w-28 text-xs"
                    value={c.role}
                    onChange={(e) => updateCharacter(c.id, "role", e.target.value)}
                    aria-label="Character role"
                  />
                </div>
                <div className="space-y-3">
                  <div>
                    <label className="label">Description</label>
                    <textarea
                      className="textarea text-xs"
                      rows={2}
                      value={c.description}
                      onChange={(e) => updateCharacter(c.id, "description", e.target.value)}
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="label">Appearance</label>
                      <textarea className="textarea text-xs" rows={2} value={c.appearance} onChange={(e) => updateCharacter(c.id, "appearance", e.target.value)} />
                    </div>
                    <div>
                      <label className="label">Wardrobe</label>
                      <textarea className="textarea text-xs" rows={2} value={c.wardrobe} onChange={(e) => updateCharacter(c.id, "wardrobe", e.target.value)} />
                    </div>
                  </div>
                  <div>
                    <label className="label">Voice</label>
                    <input className="input text-xs" value={c.voice} onChange={(e) => updateCharacter(c.id, "voice", e.target.value)} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-wider text-slate-300 uppercase">Screenplay</h2>
          <CopyButton text={scriptText} label="Copy script" />
        </div>
        <div className="card divide-y divide-line">
          {bp.scenes.map((s, i) => (
            <div key={s.id} className="p-5">
              <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-mono text-xs font-semibold tracking-wider text-accent">SCENE {String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-base font-semibold text-white">{s.title}</h3>
                <span className="ml-auto font-mono text-[11px] text-slate-500">
                  {ranges[i]} · {s.durationSec}s
                </span>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">{s.description}</p>
              {s.dialogue.length > 0 && (
                <div className="mt-4 space-y-2 border-l-2 border-line pl-4">
                  {s.dialogue.map((d, j) => (
                    <div key={j} className="text-sm leading-relaxed">
                      <div className="text-[11px] font-semibold tracking-wider text-accent uppercase">{d.speaker}</div>
                      <div className="text-slate-200">{d.line}</div>
                    </div>
                  ))}
                </div>
              )}
              {s.narration && (
                <p className="mt-3 text-sm leading-relaxed text-slate-400 italic">
                  <span className="mr-1.5 text-[11px] font-semibold tracking-wider text-slate-500 uppercase not-italic">Narration</span>
                  {s.narration}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
                <span>🎵 {s.music || "—"}</span>
                <span>🔊 {s.sfx || "—"}</span>
                <span>🎥 {s.cameraMovement || "—"}</span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
