import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "./supabase/server";
import { PLANS, isPlanId, planName, type PlanId, type UsageFeature } from "./plans.ts";

/**
 * Monthly usage limits for blueprint, key frame, and video clip generation.
 *
 * Counters and limits live in Supabase Postgres (public.usage_counters,
 * public.plan_limits) and are changed only through the security-definer
 * functions public.consume_usage() and public.refund_usage(), which use the
 * signed-in user and the plan stored in public.user_plans.
 */

interface FeatureUsage {
  used: number;
  limit: number;
}

export interface BillingSummary {
  plan: PlanId;
  planName: string;
  status: string;
  currentPeriodEnd: string | null;
  usage: Record<UsageFeature, FeatureUsage>;
  billingEnabled: boolean;
  hasBillingAccount: boolean;
}

export interface BillingAccount {
  plan: PlanId;
  status: string;
  customerId: string;
  subscriptionId: string;
  currentPeriodEnd: string | null;
}

export interface ConsumeResult {
  allowed: boolean;
  used: number;
  limit: number;
}

/** First day of the current UTC month, as YYYY-MM-DD. */
function currentPeriodStart(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

interface UserPlanRow {
  plan: string | null;
  subscription_status: string | null;
  current_period_end: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
}

/** Reads the user's plan and Stripe ids. Falls back to the Free plan when no row exists. */
export async function getBillingAccount(userId: string): Promise<BillingAccount> {
  const account: BillingAccount = {
    plan: "free",
    status: "",
    customerId: "",
    subscriptionId: "",
    currentPeriodEnd: null,
  };
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("user_plans")
    .select("plan, subscription_status, current_period_end, stripe_customer_id, stripe_subscription_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.warn("Billing plan read unavailable; using the Free plan.", error.message);
    return account;
  }
  if (!data) return account;
  const row = data as UserPlanRow;
  if (isPlanId(row.plan)) account.plan = row.plan;
  account.status = row.subscription_status || "";
  account.currentPeriodEnd = row.current_period_end;
  if (typeof row.stripe_customer_id === "string") account.customerId = row.stripe_customer_id;
  if (typeof row.stripe_subscription_id === "string") account.subscriptionId = row.stripe_subscription_id;
  return account;
}

/** Units one project spent this month: blueprint, key frame, and video clip. */
export type ProjectUsage = Record<UsageFeature, number>;

/** Reads how many units one project spent this month. */
export async function getProjectUsage(userId: string, projectId: string): Promise<ProjectUsage> {
  const counts: ProjectUsage = { blueprint: 0, frame: 0, clip: 0 };
  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("project_usage_counters")
      .select("feature, count")
      .eq("user_id", userId)
      .eq("project_id", projectId)
      .eq("period_start", currentPeriodStart());
    if (error) {
      console.warn("Project usage read unavailable.", error.message);
      return counts;
    }
    for (const row of (data ?? []) as Array<{ feature?: string; count?: number }>) {
      if (row.feature === "blueprint" || row.feature === "frame" || row.feature === "clip") {
        counts[row.feature] = Math.max(0, Number(row.count) || 0);
      }
    }
  } catch (err) {
    console.warn("Project usage read failed.", err);
  }
  return counts;
}

/** Reads the user's plan and this month's usage. */
export async function getBillingSummary(userId: string, billingEnabled: boolean): Promise<BillingSummary> {
  const account = await getBillingAccount(userId);
  const supabase = await createSupabaseServerClient();
  const usage: Record<UsageFeature, FeatureUsage> = {
    blueprint: { used: 0, limit: PLANS[account.plan].limits.blueprint },
    frame: { used: 0, limit: PLANS[account.plan].limits.frame },
    clip: { used: 0, limit: PLANS[account.plan].limits.clip },
  };
  const { data: counterRows, error: counterError } = await supabase
    .from("usage_counters")
    .select("feature, count")
    .eq("user_id", userId)
    .eq("period_start", currentPeriodStart());
  if (counterError) {
    console.warn("Usage counters read unavailable.", counterError.message);
  } else {
    for (const row of (counterRows ?? []) as Array<{ feature?: string; count?: number }>) {
      if (row.feature === "blueprint" || row.feature === "frame" || row.feature === "clip") {
        usage[row.feature].used = Math.max(0, Number(row.count) || 0);
      }
    }
  }

  return {
    plan: account.plan,
    planName: planName(account.plan),
    status: account.status,
    currentPeriodEnd: account.currentPeriodEnd,
    usage,
    billingEnabled,
    hasBillingAccount: account.customerId.length > 0,
  };
}

/** Changes one project counter when the project usage tables are installed. */
async function bumpProjectUsage(
  projectId: string,
  feature: UsageFeature,
  delta: 1 | -1,
  client?: SupabaseClient,
): Promise<void> {
  if (!projectId) return;
  try {
    // Use the caller's client when it has one, so work after the response can still run.
    const supabase = client ?? (await createSupabaseServerClient());
    const fn = delta > 0 ? "consume_project_usage" : "refund_project_usage";
    const { error } = await supabase.rpc(fn, { p_project_id: projectId, p_feature: feature });
    if (error) console.warn("Project usage counter unavailable.", error.message);
  } catch (err) {
    console.warn("Project usage counter failed.", err);
  }
}

/**
 * Reserves one generation for the signed-in user. Returns allowed: false when
 * the monthly limit is reached. If the usage tables are not installed yet, the
 * call is allowed so generation keeps working, with a warning in the log.
 * When `projectId` is given, the project's own monthly count goes up too.
 */
export async function consumeUsage(feature: UsageFeature, projectId?: string): Promise<ConsumeResult> {
  const supabase = await createSupabaseServerClient();
  let result: ConsumeResult = { allowed: true, used: 0, limit: 0 };
  try {
    const { data, error } = await supabase.rpc("consume_usage", { p_feature: feature });
    if (error) {
      console.warn("Usage limit check unavailable; allowing the request.", error.message);
    } else {
      const row = (Array.isArray(data) ? data[0] : data) as
        | { allowed?: unknown; used?: unknown; limit_value?: unknown }
        | null
        | undefined;
      if (!row || typeof row.allowed !== "boolean") {
        console.warn("Usage limit check returned an unexpected result; allowing the request.");
      } else {
        result = {
          allowed: row.allowed,
          used: Math.max(0, Number(row.used) || 0),
          limit: Math.max(0, Number(row.limit_value) || 0),
        };
      }
    }
  } catch (err) {
    console.warn("Usage limit check failed; allowing the request.", err);
  }
  if (result.allowed && projectId) await bumpProjectUsage(projectId, feature, 1, supabase);
  return result;
}

/** Gives one reserved generation back after a failure that made nothing. */
export async function refundUsage(feature: UsageFeature, client?: SupabaseClient, projectId?: string): Promise<void> {
  const supabase = client ?? (await createSupabaseServerClient());
  try {
    const { error } = await supabase.rpc("refund_usage", { p_feature: feature });
    if (error) console.warn("Usage refund failed.", error.message);
  } catch (err) {
    console.warn("Usage refund failed.", err);
  }
  if (projectId) await bumpProjectUsage(projectId, feature, -1, supabase);
}
