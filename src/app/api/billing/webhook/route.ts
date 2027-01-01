import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  checkoutSessionUpdateFrom,
  invoicePaymentFailedUpdateFrom,
  stripeWebhookSecret,
  subscriptionUpdateFrom,
  verifyStripeSignature,
  type StripePlanUpdate,
  type StripeSubscriptionLike,
} from "@/lib/stripe";

/**
 * Stripe webhook: keeps public.user_plans in step with subscriptions.
 * Stripe must be the only caller; the signature check rejects every other request.
 *
 * Every handled event is saved in public.stripe_events inside the same database
 * function that updates the plan. That makes retries safe (duplicates do
 * nothing) and makes out-of-order deliveries harmless (older events do not
 * overwrite newer state). All database work runs in service-role RPC calls.
 */

interface StripeEvent {
  id?: string;
  type?: string;
  created?: number;
  data?: { object?: Record<string, unknown> };
}

interface ApplyResult {
  applied: boolean;
  duplicate: boolean;
  reason: string;
}

const HANDLED_TYPES = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
]);

function serviceClient(): SupabaseClient | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

async function findUserId(
  supabase: SupabaseClient,
  subscriptionId: string,
  customerId: string,
): Promise<string> {
  if (subscriptionId) {
    const { data, error } = await supabase
      .from("user_plans")
      .select("user_id")
      .eq("stripe_subscription_id", subscriptionId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data && typeof data.user_id === "string") return data.user_id;
  }
  if (customerId) {
    const { data, error } = await supabase
      .from("user_plans")
      .select("user_id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data && typeof data.user_id === "string") return data.user_id;
  }
  return "";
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
    const parsed = JSON.parse(payload) as unknown;
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    event = parsed as StripeEvent;
  } catch {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const eventType = typeof event.type === "string" ? event.type : "";
  // Only handled event types change plans. Other Stripe events are acknowledged and ignored.
  if (!HANDLED_TYPES.has(eventType)) return NextResponse.json({ received: true });

  const supabase = serviceClient();
  if (!supabase) {
    console.error("Billing webhook needs SUPABASE_SERVICE_ROLE_KEY to update plans.");
    return NextResponse.json({ error: "Billing webhook is not set up yet." }, { status: 503 });
  }

  // Stripe always sends an event id. Fall back to a payload hash so a retry still dedupes.
  const eventId =
    typeof event.id === "string" && event.id
      ? event.id
      : `sha256:${createHash("sha256").update(payload).digest("hex")}`;
  const created = Number.isFinite(Number(event.created)) ? Math.trunc(Number(event.created)) : 0;
  const object = event.data?.object ?? {};

  let update: StripePlanUpdate | null = null;
  if (eventType === "checkout.session.completed") {
    update = checkoutSessionUpdateFrom(object);
  } else if (
    eventType === "customer.subscription.created" ||
    eventType === "customer.subscription.updated" ||
    eventType === "customer.subscription.deleted"
  ) {
    update = subscriptionUpdateFrom(object as StripeSubscriptionLike, eventType === "customer.subscription.deleted");
  } else if (eventType === "invoice.payment_failed") {
    update = invoicePaymentFailedUpdateFrom(object);
  }

  try {
    let userId = update?.userId ?? "";
    if (!userId && update && (update.subscriptionId || update.customerId)) {
      userId = await findUserId(supabase, update.subscriptionId, update.customerId);
    }

    const { data, error } = await supabase.rpc("apply_stripe_event", {
      p_event_id: eventId,
      p_event_type: eventType,
      p_event_created: created,
      p_user_id: userId || null,
      p_plan: update?.plan ?? null,
      p_status: update?.status ?? null,
      p_subscription_id: update?.subscriptionId ?? "",
      p_customer_id: update?.customerId ?? "",
      p_period_end: update?.currentPeriodEnd ?? null,
    });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as Partial<ApplyResult> | null;
    const result: ApplyResult = {
      applied: row?.applied === true,
      duplicate: row?.duplicate === true,
      reason: typeof row?.reason === "string" ? row.reason : "",
    };
    if (result.reason === "stale" || result.reason === "other_subscription") {
      console.warn(`Billing webhook ignored an out-of-order event (${result.reason}).`);
    }
    return NextResponse.json(result.duplicate ? { received: true, duplicate: true } : { received: true });
  } catch (err) {
    console.error("Billing webhook handling failed", err);
    return NextResponse.json({ error: "Webhook handling failed." }, { status: 500 });
  }
}
