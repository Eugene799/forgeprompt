"use client";

import Link from "next/link";
import { usageHint } from "@/lib/plans";
import type { UsageCount } from "@/lib/usage-client";

/**
 * Shows a short note and an Upgrade link next to a Generate button when no
 * monthly usage is left, or when only one unit is left. Otherwise the count is
 * only on the button, so the limit note is not repeated.
 */
export default function UsageHint({
  label,
  usage,
  className = "",
}: {
  label: string;
  usage: UsageCount | null | undefined;
  className?: string;
}) {
  const hint = usageHint(label, usage);
  if (!hint) return null;
  const color = hint.level === "none" ? "text-red-300" : "text-amber-300";
  return (
    <span
      className={`inline-flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug ${color} ${className}`}
    >
      <span>{hint.text}</span>
      <Link href="/account" className="font-semibold underline hover:text-white">
        Upgrade
      </Link>
    </span>
  );
}
