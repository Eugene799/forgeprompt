"use client";

import type { UsageCount } from "@/lib/usage-client";
import { usageLeftSuffix } from "@/lib/plans";

/**
 * The shared plan-aware Generate button. It shows how many monthly units are
 * left, so every Generate button uses the same count text and format.
 */
export default function GenerateButton({
  label,
  busyLabel = "Working…",
  busy = false,
  usage,
  onClick,
  disabled = false,
  title,
  className = "btn btn-ghost btn-sm",
}: {
  /** Button text when not busy. The units-left suffix is added here. */
  label: string;
  busyLabel?: string;
  /** Shows the busy label. The caller sets `disabled` separately. */
  busy?: boolean;
  /** Monthly usage for the unit this button spends. */
  usage: UsageCount | null | undefined;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={className} title={title}>
      {busy ? busyLabel : `${label}${usageLeftSuffix(usage)}`}
    </button>
  );
}
