"use client";

import Link from "next/link";
import type { UsageCount } from "@/lib/usage-client";

/**
 * Shows how much monthly usage is left next to a Generate button.
 * When none is left, it adds an Upgrade link to the account page.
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
  if (!usage) return null;
  const remaining = Math.max(0, usage.limit - usage.used);
  const empty = remaining === 0;
  return (
    <span
      className={`inline-flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug ${
        empty ? "text-amber-300" : "text-slate-500"
      } ${className}`}
    >
      <span>
        {remaining} of {usage.limit} {label} left this month
      </span>
      {empty && (
        <Link href="/account" className="font-semibold underline hover:text-white">
          Upgrade
        </Link>
      )}
    </span>
  );
}
