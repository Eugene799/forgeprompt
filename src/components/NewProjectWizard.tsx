"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  ASPECT_RATIOS,
  CONTENT_TYPES,
  IMAGE_MODELS,
  LANGUAGES,
  MOODS,
  NARRATION_STYLES,
  STYLES,
  VIDEO_MODELS,
  contentType,
} from "@/lib/options";
import { clamp, formatDuration } from "@/lib/format";
import { useUsageSummary } from "@/lib/usage-client";
import UsageHint from "@/components/UsageHint";
import GenerateButton from "@/components/GenerateButton";

const STEPS = ["What are you creating?", "Describe your idea", "Creative direction", "Production settings", "Generate blueprint"];

const EXAMPLES = [
  "Create a cinematic science fiction story about humanity discovering an ancient AI civilization in 2085.",
  "A 60-second product ad for a smart water bottle built for runners.",
  "A documentary about how a small coastal town rebuilt its fishing industry after a storm.",
  "A mysterious short film about a detective who finds a letter from the future.",
];

export default function NewProjectWizard() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [typeVal, setTypeVal] = useState(CONTENT_TYPES[0].value);
  const ct = contentType(typeVal);
  const [formatVal, setFormatVal] = useState(ct.formats[0].value);
  const [sceneCount, setSceneCount] = useState(ct.defaultScenes);
  const [idea, setIdea] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [urlLoading, setUrlLoading] = useState(false);
  const [urlStatus, setUrlStatus] = useState<{ error: boolean; text: string } | null>(null);
  const [style, setStyle] = useState("Cinematic");
  const [mood, setMood] = useState("Dramatic");
  const [aspectRatio, setAspectRatio] = useState("9:16");
  const [language, setLanguage] = useState("English");
  const [narrationStyle, setNarrationStyle] = useState("cinematic");
  const [targetImageModel, setTargetImageModel] = useState("universal");
  const [targetVideoModel, setTargetVideoModel] = useState("universal");
  const [error, setError] = useState("");
  const [limitReached, setLimitReached] = useState(false);
  const [generating, setGenerating] = useState(false);
  const { usage, refreshUsage } = useUsageSummary();

  const fmt = useMemo(() => ct.formats.find((f) => f.value === formatVal) ?? ct.formats[0], [ct, formatVal]);
  // Every scene needs at least one second, so the total duration caps the scene count.
  const maxScenes = Math.min(24, fmt.durationSec);

  function chooseType(value: string) {
    const next = contentType(value);
    setTypeVal(next.value);
    setFormatVal(next.formats[0].value);
    setSceneCount(next.defaultScenes);
    if (next.kind === "short") setAspectRatio("9:16");
    else setAspectRatio("16:9");
  }

  function chooseFormat(value: string) {
    setFormatVal(value);
    const seconds = ct.formats.find((f) => f.value === value)?.durationSec ?? fmt.durationSec;
    setSceneCount((n) => clamp(n, 1, Math.min(24, seconds)));
  }

  function next() {
    setError("");
    if (step === 2 && idea.trim().length < 8) {
      setError("Please describe your idea in at least 8 characters.");
      return;
    }
    setStep((s) => Math.min(5, s + 1));
  }

  async function importUrl() {
    setUrlStatus(null);
    if (!sourceUrl.trim()) {
      setUrlStatus({ error: true, text: "Enter a web link first." });
      return;
    }
    setUrlLoading(true);
    try {
      const res = await fetch("/api/url-to-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: sourceUrl.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.idea !== "string") {
        setUrlStatus({ error: true, text: data.error || "Could not read that link. Please try again." });
        return;
      }
      setIdea(data.idea);
      setUrlStatus({ error: false, text: `Imported from ${data.title || data.url}. You can edit the idea below.` });
    } catch {
      setUrlStatus({ error: true, text: "Network error. Please try again." });
    } finally {
      setUrlLoading(false);
    }
  }

  async function generate() {
    setError("");
    setLimitReached(false);
    setGenerating(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea: idea.trim(),
          contentType: typeVal,
          format: fmt.value,
          style,
          mood,
          aspectRatio,
          language,
          narrationStyle,
          targetImageModel,
          targetVideoModel,
          sceneCount,
          durationSec: fmt.durationSec,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not generate the blueprint. Please try again.");
        setLimitReached(data.code === "usage_limit");
        setGenerating(false);
        return;
      }
      router.push(`/projects/${data.project.id}`);
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
      setGenerating(false);
    } finally {
      void refreshUsage();
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8 lg:py-10">
      <div className="mb-8">
        <Link href="/dashboard" className="text-xs text-slate-400 hover:text-white">
          ← Back to dashboard
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-white">New Project</h1>
        <p className="mt-1 text-sm text-slate-400">Five steps from one idea to a complete production blueprint.</p>
      </div>

      <ol className="mb-8 flex flex-wrap gap-2">
        {STEPS.map((label, i) => {
          const n = i + 1;
          const active = n === step;
          const done = n < step;
          return (
            <li key={label} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => !generating && n < step && setStep(n)}
                className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition ${
                  active
                    ? "border-accent bg-accent/10 text-accent"
                    : done
                      ? "cursor-pointer border-line bg-panel2 text-slate-300 hover:border-accent/50"
                      : "border-line/60 text-slate-500"
                }`}
              >
                <span className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${active ? "bg-accent text-black" : done ? "bg-slate-600 text-white" : "bg-panel2 text-slate-500"}`}>
                  {done ? "✓" : n}
                </span>
                <span className="hidden sm:inline">{label}</span>
              </button>
              {n < 5 && <span className="text-slate-700">→</span>}
            </li>
          );
        })}
      </ol>

      <div className="card p-5 sm:p-8">
        {step === 1 && (
          <div>
            <h2 className="mb-1 text-lg font-semibold text-white">What are you creating?</h2>
            <p className="mb-5 text-sm text-slate-400">The content type sets the story structure and available lengths.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {CONTENT_TYPES.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => chooseType(c.value)}
                  className={`rounded-xl border p-4 text-left transition ${
                    typeVal === c.value ? "border-accent bg-accent/10" : "border-line bg-panel2 hover:border-slate-500"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-white">{c.label}</span>
                    <span className="chip">{c.kind === "short" ? "Short-form" : "Long-form"}</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{c.blurb}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <h2 className="mb-1 text-lg font-semibold text-white">Describe your idea</h2>
            <p className="mb-5 text-sm text-slate-400">What story or video do you want to create? One or two clear sentences work best.</p>
            <div className="mb-5 rounded-xl border border-line bg-panel2 p-4">
              <label className="label" htmlFor="source-url">
                Or start from a link
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="source-url"
                  type="url"
                  className="input"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://example.com/article"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!urlLoading) importUrl();
                    }
                  }}
                />
                <button type="button" onClick={importUrl} disabled={urlLoading} className="btn btn-ghost shrink-0">
                  {urlLoading ? "Reading page…" : "Use this link"}
                </button>
              </div>
              <p className="mt-2 text-xs text-slate-500">We read the page and fill the idea below. You can edit it.</p>
              {urlStatus && (
                <p role={urlStatus.error ? "alert" : undefined} className={`mt-2 text-xs ${urlStatus.error ? "text-red-300" : "text-emerald-300"}`}>
                  {urlStatus.text}
                </p>
              )}
            </div>
            <textarea
              className="textarea min-h-36 text-base"
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder="Create a cinematic science fiction story about humanity discovering an ancient AI civilization in 2085."
              maxLength={1200}
            />
            <div className="mt-1 text-right text-[11px] text-slate-500">{idea.length} / 1200</div>
            <div className="mt-4">
              <div className="label">Need a starting point?</div>
              <div className="flex flex-col gap-2">
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setIdea(ex)}
                    className="rounded-lg border border-line bg-panel2 px-3 py-2 text-left text-xs leading-relaxed text-slate-300 transition hover:border-accent/50 hover:text-white"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div>
            <h2 className="mb-1 text-lg font-semibold text-white">Select your creative direction</h2>
            <p className="mb-5 text-sm text-slate-400">This sets the visual style used in every image and video prompt.</p>
            <div className="label">Visual style</div>
            <div className="mb-6 flex flex-wrap gap-2">
              {STYLES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStyle(s)}
                  className={`rounded-lg border px-3.5 py-2 text-sm transition ${
                    style === s ? "border-accent bg-accent/10 text-accent" : "border-line bg-panel2 text-slate-300 hover:border-slate-500"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="label">Mood</div>
            <div className="flex flex-wrap gap-2">
              {MOODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMood(m)}
                  className={`rounded-lg border px-3.5 py-2 text-sm transition ${
                    mood === m ? "border-accent bg-accent/10 text-accent" : "border-line bg-panel2 text-slate-300 hover:border-slate-500"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 4 && (
          <div>
            <h2 className="mb-1 text-lg font-semibold text-white">Choose production settings</h2>
            <p className="mb-5 text-sm text-slate-400">You can change any of these later inside the project.</p>
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="fmt">
                  Video length
                </label>
                <select id="fmt" className="input" value={formatVal} onChange={(e) => chooseFormat(e.target.value)}>
                  {ct.formats.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="scenes">
                  Number of scenes
                </label>
                <input
                  id="scenes"
                  type="number"
                  min={1}
                  max={maxScenes}
                  className="input"
                  value={sceneCount}
                  onChange={(e) => setSceneCount(clamp(parseInt(e.target.value || "1", 10) || 1, 1, maxScenes))}
                />
              </div>
              <div>
                <label className="label" htmlFor="ratio">
                  Aspect ratio
                </label>
                <select id="ratio" className="input" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
                  {ASPECT_RATIOS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="lang">
                  Language
                </label>
                <select id="lang" className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="narr">
                  Narration style
                </label>
                <select id="narr" className="input" value={narrationStyle} onChange={(e) => setNarrationStyle(e.target.value)}>
                  {NARRATION_STYLES.map((n) => (
                    <option key={n.value} value={n.value}>
                      {n.label} — {n.blurb}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="imgmodel">
                  Target image generator
                </label>
                <select id="imgmodel" className="input" value={targetImageModel} onChange={(e) => setTargetImageModel(e.target.value)}>
                  {IMAGE_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="vidmodel">
                  Target video generator
                </label>
                <select id="vidmodel" className="input" value={targetVideoModel} onChange={(e) => setTargetVideoModel(e.target.value)}>
                  {VIDEO_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {step === 5 && (
          <div>
            <h2 className="mb-1 text-lg font-semibold text-white">Generate your production blueprint</h2>
            <p className="mb-5 text-sm text-slate-400">PromptForge builds the script, scenes, prompts, storyboard, and narration timeline.</p>
            <dl className="mb-6 grid gap-3 rounded-xl border border-line bg-panel2 p-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-slate-500">Content type</dt>
                <dd className="text-slate-200">{ct.label}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Format</dt>
                <dd className="text-slate-200">
                  {fmt.label} · {formatDuration(fmt.durationSec)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Direction</dt>
                <dd className="text-slate-200">
                  {style} · {mood}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Scenes</dt>
                <dd className="text-slate-200">{sceneCount} scenes</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Aspect ratio &amp; language</dt>
                <dd className="text-slate-200">
                  {aspectRatio} · {language}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Prompt targets</dt>
                <dd className="text-slate-200">
                  {IMAGE_MODELS.find((m) => m.value === targetImageModel)?.label} · {VIDEO_MODELS.find((m) => m.value === targetVideoModel)?.label}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-slate-500">Idea</dt>
                <dd className="leading-relaxed text-slate-200">{idea}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <GenerateButton
                label="⚡ Generate production blueprint"
                busyLabel="Building your production…"
                busy={generating}
                usage={usage?.usage.blueprint}
                onClick={generate}
                disabled={generating}
                className="btn btn-primary px-6 py-3 text-base"
              />
              <UsageHint label="blueprint generations" usage={usage?.usage.blueprint} />
            </div>
            {generating && <p className="mt-3 text-xs text-slate-500">This can take a few seconds. Keep this page open.</p>}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error}{" "}
            {limitReached && (
              <Link href="/account" className="font-semibold underline hover:text-white">
                See plans
              </Link>
            )}
          </p>
        )}

        {step < 5 && (
          <div className="mt-8 flex items-center justify-between border-t border-line pt-5">
            <button type="button" onClick={() => setStep((s) => Math.max(1, s - 1))} disabled={step === 1} className="btn btn-ghost">
              ← Back
            </button>
            <button type="button" onClick={next} className="btn btn-primary">
              Continue →
            </button>
          </div>
        )}
        {step === 5 && (
          <div className="mt-8 border-t border-line pt-5">
            <button type="button" onClick={() => setStep(4)} disabled={generating} className="btn btn-ghost">
              ← Back to settings
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
