"use client";

import { useCallback, useEffect, useState } from "react";

export interface UsageCount {
  used: number;
  limit: number;
}

export interface UsageSummary {
  plan: string;
  planName: string;
  usage: {
    blueprint: UsageCount;
    frame: UsageCount;
    clip: UsageCount;
  };
}

const USAGE_CHANGED_EVENT = "promptforge:usage-changed";

/** Tells the open page to reload the plan usage after a generation or refund. */
export function notifyUsageChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(USAGE_CHANGED_EVENT));
}

/** Loads the signed-in user's plan and monthly usage for the Generate buttons. */
export function useUsageSummary(): { usage: UsageSummary | null; refreshUsage: () => Promise<void> } {
  const [usage, setUsage] = useState<UsageSummary | null>(null);

  const refreshUsage = useCallback(async () => {
    try {
      const res = await fetch("/api/billing");
      const data = (await res.json().catch(() => ({}))) as Partial<UsageSummary>;
      if (!res.ok || !data.usage) return;
      setUsage({
        plan: typeof data.plan === "string" ? data.plan : "",
        planName: typeof data.planName === "string" ? data.planName : "",
        usage: data.usage,
      });
    } catch {
      // The usage note is hidden when it cannot be loaded. The server still enforces limits.
    }
  }, []);

  useEffect(() => {
    void refreshUsage();
    const onChange = () => void refreshUsage();
    window.addEventListener(USAGE_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(USAGE_CHANGED_EVENT, onChange);
  }, [refreshUsage]);

  return { usage, refreshUsage };
}
