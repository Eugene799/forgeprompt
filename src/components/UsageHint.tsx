"use client";

import Link from "next/link";
import { monthlyUsageCounts } from "@/lib/plans";
import type { UsageCount } from "@/lib/usage-client";

/**
 * Shows an Upgrade link next to a Generate button when no monthly usage is left.
 * Otherwise the count is only on the button, so the limit note is not repeated.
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
  const { left } = monthlyUsageCounts(usage.used, usage.limit);
  if (left > 0) return null;
  return (
    <span
      className={`inline-flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug text-amber-300 ${className}`}
    >
      <span>No {label} left this month</span>
      <Link href="/account" className="font-semibold underline hover:text-white">
        Upgrade
      </Link>
    </span>
  );
}
