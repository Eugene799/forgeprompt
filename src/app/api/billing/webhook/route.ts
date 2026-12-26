import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  stripeWebhookSecret,
  subscriptionUpdateFrom,
  verifyStripeSignature,
  type StripeSubscriptionLike,
} from "@/lib/stripe";
import { isPaidPlan, type PlanId } from "@/lib/plans";

/**
 * Stripe webhook: keeps public.user_plans in step with subscriptions.
 * Stripe must be the only caller; the signature check rejects every other request.
 */

interface StripeEvent {
  type?: string;
  data?: { object?: Record<string, unknown> };
}

function idOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id;
  }
  return "";
}

function serviceClient() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

export async function POST(req: Request) {
  const secret = stripeWebhookSecret();
  if (!secret) {
    return NextResponse.json({ error: "Billing webhook is not set up yet." }, { status: 503 });
  }
  const payload = await req.text();
  if (!verifyStripeSignature(payload, req.headers.get("stripe-signature"), secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(payload) as StripeEvent;
  } catch {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const supabase = serviceClient();
  if (!supabase) {
    console.error("Billing webhook needs SUPABASE_SERVICE_ROLE_KEY to update plans.");
    return NextResponse.json({ error: "Billing webhook is not set up yet." }, { status: 503 });
  }

  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data?.object ?? {};
      const metadata = (session.metadata ?? {}) as Record<string, unknown>;
      const userId = typeof metadata.user_id === "string" ? metadata.user_id : "";
      const plan = metadata.plan;
      const customerId = idOf(session.customer);
      const subscriptionId = idOf(session.subscription);
      if (session.mode === "subscription" && userId && isPaidPlan(plan) && customerId) {
        // Two finished checkouts must not replace a different active subscription.
        const { data: existing, error: existingError } = await supabase
          .from("user_plans")
          .select("plan, stripe_subscription_id")
          .eq("user_id", userId)
          .maybeSingle();
        if (existingError) throw new Error(existingError.message);
        const existingSub = typeof existing?.stripe_subscription_id === "string" ? existing.stripe_subscription_id : "";
        if (isPaidPlan(existing?.plan) && existingSub && subscriptionId && existingSub !== subscriptionId) {
          console.warn("Billing webhook skipped a second subscription for a paid user.");
        } else {
          const paymentStatus = typeof session.payment_status === "string" ? session.payment_status : "";
          const active = paymentStatus === "paid" || paymentStatus === "no_payment_required";
          const { error } = await supabase.from("user_plans").upsert(
            {
              user_id: userId,
              plan: active ? (plan as PlanId) : "free",
              stripe_customer_id: customerId,
              stripe_subscription_id: subscriptionId || null,
              subscription_status: active ? "active" : "incomplete",
            },
            { onConflict: "user_id" },
          );
          if (error) throw new Error(error.message);
        }
      }
    } else if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      const deleted = event.type === "customer.subscription.deleted";
      const update = subscriptionUpdateFrom((event.data?.object ?? {}) as StripeSubscriptionLike, deleted);
      if (update) {
        let userId = update.userId;
        if (!userId && update.customerId) {
          const { data, error } = await supabase
            .from("user_plans")
            .select("user_id")
            .eq("stripe_customer_id", update.customerId)
            .maybeSingle();
          if (error) throw new Error(error.message);
          if (data && typeof data.user_id === "string") userId = data.user_id;
        }
        if (userId) {
          // A late event from an older subscription must not cancel a newer paid subscription.
          const { data: existing, error: existingError } = await supabase
            .from("user_plans")
            .select("stripe_subscription_id")
            .eq("user_id", userId)
            .maybeSingle();
          if (existingError) throw new Error(existingError.message);
          const existingSub = typeof existing?.stripe_subscription_id === "string" ? existing.stripe_subscription_id : "";
          const staleFreeEvent =
            update.plan === "free" && existingSub && update.subscriptionId && existingSub !== update.subscriptionId;
          if (staleFreeEvent) {
            console.warn("Billing webhook ignored an old subscription event.");
          } else {
            const row: Record<string, unknown> = {
              user_id: userId,
              plan: update.plan,
              subscription_status: update.status,
              stripe_subscription_id: update.subscriptionId || null,
              current_period_end: update.currentPeriodEnd,
            };
            if (update.customerId) row.stripe_customer_id = update.customerId;
            const { error } = await supabase.from("user_plans").upsert(row, { onConflict: "user_id" });
            if (error) throw new Error(error.message);
          }
        }
      }
    }
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("Billing webhook handling failed", err);
    return NextResponse.json({ error: "Webhook handling failed." }, { status: 500 });
  }
}
