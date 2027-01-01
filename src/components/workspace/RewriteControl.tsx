"use client";

import { useState, type FormEvent } from "react";
import type { UsageCount } from "@/lib/usage-client";
import { usageLeftSuffix } from "@/lib/plans";

/**
 * Optional guidance field plus a rewrite button. With empty guidance the button
 * asks for a normal fresh take; with text it asks for a guided rewrite.
 */
export default function RewriteControl({
  onRewrite,
  inputLabel,
  disabled = false,
  busy = false,
  busyLabel = "Rewriting…",
  buttonLabel = "↻ Rewrite",
  usage,
  placeholder = "Guidance (optional): darker mood, closer shot, add rain…",
  suggestions,
  requireGuidance = false,
}: {
  onRewrite: (guidance: string) => Promise<boolean>;
  inputLabel: string;
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  buttonLabel?: string;
  /** Monthly usage for the unit this rewrite spends. The count is added to the button. */
  usage?: UsageCount | null;
  placeholder?: string;
  suggestions?: string[];
  requireGuidance?: boolean;
}) {
  const [guidance, setGuidance] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const trimmed = guidance.trim();
  const locked = disabled || busy || submitting;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || (requireGuidance && !trimmed)) return;
    setSubmitting(true);
    try {
      const ok = await onRewrite(trimmed);
      if (ok) setGuidance("");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-w-0">
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          className="input min-w-0 flex-1 py-1.5 text-xs"
          value={guidance}
          onChange={(e) => setGuidance(e.target.value)}
          placeholder={placeholder}
          maxLength={500}
          disabled={locked}
          aria-label={inputLabel}
        />
        <button
          type="submit"
          className="btn btn-ghost btn-sm shrink-0"
          disabled={locked || (requireGuidance && !trimmed)}
          title={requireGuidance && !trimmed ? "Type guidance first" : undefined}
        >
          {busy || submitting ? busyLabel : `${buttonLabel}${usageLeftSuffix(usage)}`}
        </button>
      </form>
      {suggestions && suggestions.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500">Try:</span>
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => setGuidance(suggestion)}
              disabled={locked}
              className="chip cursor-pointer transition hover:border-accent/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
