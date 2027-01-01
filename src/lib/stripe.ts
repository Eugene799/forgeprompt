import { createHmac, timingSafeEqual } from "node:crypto";
import { isPaidPlan, type PlanId } from "./plans.ts";

/** Small Stripe REST helper. No SDK; uses fetch and form-encoded bodies. */

const STRIPE_API_BASE = "https://api.stripe.com/v1";

/** Live monthly prices for the PromptForge plans. Override with STRIPE_PRICE_PRO / STRIPE_PRICE_STUDIO. */
const DEFAULT_PRICE_IDS: Record<"pro" | "studio", string> = {
  pro: "price_1UqfRVL59bSLtQXomMWRHnHx",
  studio: "price_1UqfRVL59bSLtQXoykizsEDX",
};

export class StripeError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = "") {
    super(message);
    this.name = "StripeError";
    this.status = status;
    this.code = code;
  }
}

export function stripeSecretKey(): string {
  return (process.env.STRIPE_SECRET_KEY || "").trim();
}

export function stripeWebhookSecret(): string {
  return (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
}

export function billingEnabled(): boolean {
  return stripeSecretKey().length > 0;
}

export function priceIdFor(plan: PlanId): string | null {
  if (plan === "pro") return (process.env.STRIPE_PRICE_PRO || "").trim() || DEFAULT_PRICE_IDS.pro;
  if (plan === "studio") return (process.env.STRIPE_PRICE_STUDIO || "").trim() || DEFAULT_PRICE_IDS.studio;
  return null;
}

/** Maps a Stripe price id to a paid plan. */
export function planFromPriceId(priceId: string): PlanId | null {
  if (!priceId) return null;
  for (const plan of ["pro", "studio"] as const) {
    const configured = priceIdFor(plan);
    if (configured && configured === priceId) return plan;
  }
  return null;
}

/** Subscription statuses that still hold the customer's plan slot until they end. */
export function isOpenSubscriptionStatus(status: string): boolean {
  return (
    status === "active" ||
    status === "trialing" ||
    status === "past_due" ||
    status === "unpaid" ||
    status === "incomplete" ||
    status === "paused"
  );
}

/** True when the Stripe customer already has a subscription that is not finished. */
export async function customerHasOpenSubscription(customerId: string): Promise<boolean> {
  const data = await stripeApi<{ data?: Array<{ status?: string }> }>(
    "subscriptions",
    { customer: customerId, status: "all", limit: 100 },
    "GET",
  );
  return (data.data ?? []).some((sub) => isOpenSubscriptionStatus(String(sub.status ?? "")));
}

/** HTTP status for a failed billing call: keep 503, turn other Stripe 4xx into 400, and use 502 otherwise. */
export function billingErrorStatus(status: number): number {
  if (status === 503) return 503;
  return status >= 400 && status < 500 ? 400 : 502;
}

type FormValue = string | number | boolean | null | undefined | FormObject | FormValue[];
interface FormObject {
  [key: string]: FormValue;
}

/** Flattens nested objects and arrays into Stripe's form-encoded keys, e.g. line_items[0][price]. */
export function encodeStripeParams(params: FormObject): string {
  const pairs: string[] = [];
  function walk(value: FormValue, key: string): void {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${key}[${index}]`));
      return;
    }
    if (typeof value === "object") {
      for (const [childKey, childValue] of Object.entries(value)) {
        walk(childValue, key ? `${key}[${childKey}]` : childKey);
      }
      return;
    }
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  walk(params, "");
  return pairs.join("&");
}

/** Calls the Stripe REST API. Throws StripeError with a safe message when Stripe returns an error. */
export async function stripeApi<T = Record<string, unknown>>(
  path: string,
  params: FormObject = {},
  method: "GET" | "POST" = "POST",
): Promise<T> {
  const key = stripeSecretKey();
  if (!key) throw new StripeError("Billing is not set up yet.", 503, "billing_disabled");
  const encoded = encodeStripeParams(params);
  const url = method === "GET" && encoded ? `${STRIPE_API_BASE}/${path}?${encoded}` : `${STRIPE_API_BASE}/${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: method === "POST" ? encoded : undefined,
    });
  } catch {
    throw new StripeError("Could not reach the payment provider. Please try again.", 502, "network");
  }
  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; code?: string };
    [key: string]: unknown;
  };
  if (!res.ok) {
    const message = data.error?.message || "The payment provider refused the request.";
    throw new StripeError(message, res.status, data.error?.code || "");
  }
  return data as T;
}

/** Checks the Stripe-Signature header for a webhook payload. Returns false for missing, old, or wrong signatures. */
export function verifyStripeSignature(
  payload: string,
  header: string | null,
  secret: string,
  toleranceSec = 300,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!payload || !header || !secret) return false;
  const parts = header.split(",");
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of parts) {
    const [name, ...rest] = part.trim().split("=");
    const value = rest.join("=");
    if (name === "t") timestamp = value;
    else if (name === "v1" && value) signatures.push(value);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  const age = Math.abs(nowSec - Number(timestamp));
  if (!Number.isFinite(age) || age > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  const expectedBytes = Buffer.from(expected, "utf8");
  return signatures.some((sig) => {
    if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
    const bytes = Buffer.from(sig.toLowerCase(), "utf8");
    return bytes.length === expectedBytes.length && timingSafeEqual(bytes, expectedBytes);
  });
}

export interface StripeSubscriptionLike {
  id?: string;
  customer?: string | { id?: string } | null;
  status?: string;
  metadata?: Record<string, string> | null;
  current_period_end?: number | null;
  items?: { data?: Array<{ price?: { id?: string } | string | null; current_period_end?: number | null }> } | null;
}

export interface SubscriptionUpdate {
  plan: PlanId;
  status: string;
  subscriptionId: string;
  customerId: string;
  userId: string;
  currentPeriodEnd: string | null;
}

/** Plan update for one Stripe webhook event. A null plan keeps the current plan. */
export interface StripePlanUpdate {
  plan: PlanId | null;
  status: string;
  subscriptionId: string;
  customerId: string;
  userId: string;
  currentPeriodEnd: string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function userIdFromMeta(...sources: unknown[]): string {
  for (const source of sources) {
    const id = asRecord(asRecord(source).metadata).user_id;
    if (typeof id === "string" && id) return id;
  }
  return "";
}

/** Maps a finished checkout session to the plan state it should save. */
export function checkoutSessionUpdateFrom(session: Record<string, unknown>): StripePlanUpdate | null {
  const metadata = asRecord(session.metadata);
  const userId = typeof metadata.user_id === "string" ? metadata.user_id : "";
  const plan = metadata.plan;
  const customerId = idOf(session.customer as string | { id?: string } | null | undefined);
  const subscriptionId = idOf(session.subscription as string | { id?: string } | null | undefined);
  if (session.mode !== "subscription" || !userId || !isPaidPlan(plan) || !customerId) return null;
  const paymentStatus = typeof session.payment_status === "string" ? session.payment_status : "";
  const active = paymentStatus === "paid" || paymentStatus === "no_payment_required";
  return {
    plan: active ? plan : "free",
    status: active ? "active" : "incomplete",
    subscriptionId,
    customerId,
    userId,
    currentPeriodEnd: null,
  };
}

/**
 * Maps a failed subscription invoice to a past-due status. The current paid
 * plan stays during the grace period until Stripe reports the subscription unpaid.
 */
export function invoicePaymentFailedUpdateFrom(invoice: Record<string, unknown>): StripePlanUpdate {
  const parent = asRecord(invoice.parent);
  const parentDetails = asRecord(parent.subscription_details);
  const details = asRecord(invoice.subscription_details);
  const subscription = invoice.subscription ?? parentDetails.subscription;
  const lines = asRecord(invoice.lines);
  const firstLine = Array.isArray(lines.data) ? asRecord(lines.data[0]) : {};
  const subscriptionId = idOf(subscription as string | { id?: string } | null | undefined);
  const customerId = idOf(invoice.customer as string | { id?: string } | null | undefined);
  const userId = userIdFromMeta(invoice, details, parentDetails, firstLine);
  return {
    plan: null,
    status: "past_due",
    subscriptionId,
    customerId,
    userId,
    currentPeriodEnd: null,
  };
}

function idOf(value: string | { id?: string } | null | undefined): string {
  if (!value) return "";
  return typeof value === "string" ? value : value.id || "";
}

/**
 * Turns a Stripe subscription into the plan state stored in user_plans.
 * Active, trialing, and past-due subscriptions keep their paid plan; other states fall to Free.
 */
export function subscriptionUpdateFrom(subscription: StripeSubscriptionLike, deleted = false): SubscriptionUpdate | null {
  const status = deleted ? "canceled" : subscription.status || "";
  const metadata = subscription.metadata || {};
  const priceId = (() => {
    const item = subscription.items?.data?.[0];
    if (!item) return "";
    return typeof item.price === "string" ? item.price : item.price?.id || "";
  })();
  // The price wins, so a plan change in the Stripe portal updates the plan even when metadata still names the old plan.
  const fromPrice = planFromPriceId(priceId);
  const metadataPlan = metadata.plan;
  const paidPlan: PlanId | null = fromPrice ?? (isPaidPlan(metadataPlan) ? metadataPlan : null);
  const keepsPlan = !deleted && (status === "active" || status === "trialing" || status === "past_due");
  const plan: PlanId = keepsPlan && paidPlan ? paidPlan : "free";
  const periodEnd =
    subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end ?? null;
  return {
    plan,
    status,
    subscriptionId: subscription.id || "",
    customerId: idOf(subscription.customer),
    userId: metadata.user_id || "",
    currentPeriodEnd: typeof periodEnd === "number" && periodEnd > 0 ? new Date(periodEnd * 1000).toISOString() : null,
  };
}
