/** Paid plan definitions shared by the server, the billing page, and tests. */

export type PlanId = "free" | "pro" | "studio";
export type UsageFeature = "blueprint" | "frame" | "clip";

interface PlanInfo {
  id: PlanId;
  name: string;
  /** Monthly price in US cents. */
  priceUsd: number;
  blurb: string;
  limits: Record<UsageFeature, number>;
}

/** Limits match the plan_limits table in supabase/schema.sql. */
export const PLANS: Record<PlanId, PlanInfo> = {
  free: {
    id: "free",
    name: "Free",
    priceUsd: 0,
    blurb: "Try PromptForge with a small monthly allowance.",
    limits: { blueprint: 5, frame: 5, clip: 2 },
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceUsd: 1200,
    blurb: "For regular creators and small teams.",
    limits: { blueprint: 50, frame: 200, clip: 50 },
  },
  studio: {
    id: "studio",
    name: "Studio",
    priceUsd: 2900,
    blurb: "For studios that ship many videos each month.",
    limits: { blueprint: 200, frame: 1000, clip: 200 },
  },
};

export const PAID_PLANS: PlanId[] = ["pro", "studio"];

const FEATURE_LABELS: Record<UsageFeature, string> = {
  blueprint: "blueprint generation",
  frame: "key frame generation",
  clip: "video clip generation",
};

export function isPlanId(value: unknown): value is PlanId {
  return value === "free" || value === "pro" || value === "studio";
}

export function isPaidPlan(value: unknown): value is PlanId {
  return value === "pro" || value === "studio";
}

export function planName(plan: PlanId): string {
  return PLANS[plan].name;
}

/** Price text such as "$12" or "$0". */
export function formatPrice(priceUsd: number): string {
  const dollars = priceUsd / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

/** Used and left units for one monthly plan feature. Left never goes below zero. */
export function monthlyUsageCounts(used: number, limit: number): { used: number; left: number; limit: number } {
  const safeLimit = Math.max(0, Math.floor(Number.isFinite(limit) ? limit : 0));
  const safeUsed = Math.max(0, Math.floor(Number.isFinite(used) ? used : 0));
  return { used: safeUsed, left: Math.max(0, safeLimit - safeUsed), limit: safeLimit };
}

/** Short suffix for a Generate button, such as " · 4 left". Empty when usage is not loaded. */
export function usageLeftSuffix(usage: { used: number; limit: number } | null | undefined): string {
  if (!usage) return "";
  return ` · ${monthlyUsageCounts(usage.used, usage.limit).left} left`;
}

/** Text for a blocked generation, shown to the signed-in user. */
export function usageLimitMessage(feature: UsageFeature, limit: number): string {
  const noun = FEATURE_LABELS[feature];
  return `You have used all ${limit} ${noun}${limit === 1 ? "" : "s"} included in your plan this month. Upgrade your plan in Account to keep going.`;
}
