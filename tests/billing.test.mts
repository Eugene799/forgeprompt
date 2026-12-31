import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  PLANS,
  PAID_PLANS,
  formatPrice,
  isPaidPlan,
  monthlyUsageCounts,
  usageLeftSuffix,
  usageLimitMessage,
  usageHint,
  isUsageLimitError,
  monthlyResetDate,
  describeProjectUsage,
} from "../src/lib/plans.ts";
import {
  billingErrorStatus,
  checkoutSessionUpdateFrom,
  encodeStripeParams,
  invoicePaymentFailedUpdateFrom,
  isOpenSubscriptionStatus,
  planFromPriceId,
  priceIdFor,
  subscriptionUpdateFrom,
  verifyStripeSignature,
} from "../src/lib/stripe.ts";

function sign(payload: string, timestamp: number, secret: string): string {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

test("monthlyUsageCounts reports used and left units for the current plan", () => {
  assert.deepEqual(monthlyUsageCounts(3, 5), { used: 3, left: 2, limit: 5 });
  assert.deepEqual(monthlyUsageCounts(5, 5), { used: 5, left: 0, limit: 5 });
  assert.deepEqual(monthlyUsageCounts(7, 5), { used: 7, left: 0, limit: 5 });
  assert.deepEqual(monthlyUsageCounts(0, 0), { used: 0, left: 0, limit: 0 });
  assert.deepEqual(monthlyUsageCounts(-2, 5), { used: 0, left: 5, limit: 5 });
  assert.deepEqual(monthlyUsageCounts(Number.NaN, 5), { used: 0, left: 5, limit: 5 });
});

test("usageLeftSuffix shows the monthly units left for a Generate button", () => {
  assert.equal(usageLeftSuffix({ used: 1, limit: 5 }), " · 4 left");
  assert.equal(usageLeftSuffix({ used: 5, limit: 5 }), " · 0 left");
  assert.equal(usageLeftSuffix({ used: 7, limit: 5 }), " · 0 left");
  assert.equal(usageLeftSuffix(null), "");
  assert.equal(usageLeftSuffix(undefined), "");
});

test("plan limits and prices are consistent", () => {
  assert.deepEqual(PLANS.free.limits, { blueprint: 5, frame: 5, clip: 2 });
  assert.deepEqual(PLANS.pro.limits, { blueprint: 50, frame: 200, clip: 50 });
  assert.deepEqual(PLANS.studio.limits, { blueprint: 200, frame: 1000, clip: 200 });
  assert.equal(PAID_PLANS.length, 2);
  assert.equal(isPaidPlan("pro"), true);
  assert.equal(isPaidPlan("studio"), true);
  assert.equal(isPaidPlan("free"), false);
  assert.equal(isPaidPlan("gold"), false);
  assert.equal(formatPrice(1200), "$12");
  assert.equal(formatPrice(2950), "$29.50");
  const message = usageLimitMessage("blueprint", 5);
  assert.match(message, /5 blueprint generations/);
  assert.match(message, /Upgrade/);
  assert.match(usageLimitMessage("frame", 1), /1 key frame generation /);
  assert.match(usageLimitMessage("clip", 2), /2 video clip generations/);
});

test("usageHint warns at zero units and at the last unit", () => {
  assert.equal(usageHint("key frames", null), null);
  assert.equal(usageHint("key frames", { used: 1, limit: 5 }), null);
  assert.deepEqual(usageHint("key frames", { used: 4, limit: 5 }), {
    level: "last",
    text: "Only 1 of your key frames is left this month",
  });
  assert.deepEqual(usageHint("video clips", { used: 2, limit: 2 }), {
    level: "none",
    text: "No video clips left this month",
  });
});

test("isUsageLimitError finds a blocked action message", () => {
  assert.equal(isUsageLimitError(usageLimitMessage("frame", 5)), true);
  assert.equal(isUsageLimitError("Could not generate the frame. Please try again."), false);
});

test("monthlyResetDate shows the first day of next month in UTC", () => {
  assert.equal(monthlyResetDate(new Date("2026-12-31T23:30:00Z")), "2027-01-01");
  assert.equal(monthlyResetDate(new Date("2026-01-15T00:00:00Z")), "2026-02-01");
});

test("describeProjectUsage lists the units a project spent", () => {
  assert.equal(describeProjectUsage({ blueprint: 1, frame: 3, clip: 0 }), "1 blueprint · 3 key frames · 0 video clips");
  assert.equal(describeProjectUsage({ blueprint: 2, frame: 1, clip: 1 }), "2 blueprints · 1 key frame · 1 video clip");
});

test("paid plans map to monthly Stripe price ids", () => {
  assert.match(priceIdFor("pro") ?? "", /^price_/);
  assert.match(priceIdFor("studio") ?? "", /^price_/);
  assert.equal(priceIdFor("free"), null);
  assert.equal(planFromPriceId(priceIdFor("pro") ?? ""), "pro");
  assert.equal(planFromPriceId(priceIdFor("studio") ?? ""), "studio");
  assert.equal(planFromPriceId("price_other"), null);
});

test("open subscription statuses and billing error status mapping", () => {
  for (const status of ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]) {
    assert.equal(isOpenSubscriptionStatus(status), true, status);
  }
  for (const status of ["canceled", "incomplete_expired", "", "nope"]) {
    assert.equal(isOpenSubscriptionStatus(status), false, status);
  }
  assert.equal(billingErrorStatus(503), 503);
  assert.equal(billingErrorStatus(400), 400);
  assert.equal(billingErrorStatus(404), 400);
  assert.equal(billingErrorStatus(500), 502);
});

test("encodeStripeParams flattens nested objects and arrays", () => {
  const text = encodeStripeParams({
    mode: "subscription",
    line_items: [{ price: "price_123", quantity: 1 }],
    metadata: { user_id: "u 1", plan: "pro" },
    trial: undefined,
    allow_promotion_codes: true,
  });
  const params = new URLSearchParams(text);
  assert.equal(params.get("mode"), "subscription");
  assert.equal(params.get("line_items[0][price]"), "price_123");
  assert.equal(params.get("line_items[0][quantity]"), "1");
  assert.equal(params.get("metadata[user_id]"), "u 1");
  assert.equal(params.get("metadata[plan]"), "pro");
  assert.equal(params.get("allow_promotion_codes"), "true");
  assert.equal(params.has("trial"), false);
});

test("verifyStripeSignature accepts a fresh signature and rejects bad or old ones", () => {
  const payload = JSON.stringify({ type: "checkout.session.completed" });
  const secret = "whsec_test";
  const now = 1_800_000_000;
  assert.equal(verifyStripeSignature(payload, sign(payload, now, secret), secret, 300, now), true);
  assert.equal(verifyStripeSignature(payload, sign(payload, now, secret), secret, 300, now + 100), true);
  assert.equal(verifyStripeSignature(payload, sign(payload, now + 10, secret), secret, 300, now), true);
  assert.equal(verifyStripeSignature(payload, sign(payload, now, "whsec_wrong"), secret, 300, now), false);
  assert.equal(verifyStripeSignature(payload + " ", sign(payload, now, secret), secret, 300, now), false);
  assert.equal(verifyStripeSignature(payload, sign(payload, now - 301, secret), secret, 300, now), false);
  assert.equal(verifyStripeSignature(payload, null, secret, 300, now), false);
  assert.equal(verifyStripeSignature(payload, "t=abc,v1=zzz", secret, 300, now), false);
  assert.equal(verifyStripeSignature(payload, sign(payload, now, secret), "", 300, now), false);
  // A header with several v1 signatures passes when one matches.
  const extra = `t=${now},v1=${"0".repeat(64)},v1=${createHmac("sha256", secret).update(`${now}.${payload}`).digest("hex")}`;
  assert.equal(verifyStripeSignature(payload, extra, secret, 300, now), true);
});

test("checkout sessions map paid and failed payments to the right plan state", () => {
  const paid = checkoutSessionUpdateFrom({
    mode: "subscription",
    payment_status: "paid",
    customer: "cus_1",
    subscription: "sub_1",
    metadata: { user_id: "user-1", plan: "pro" },
  });
  assert.deepEqual(paid, {
    plan: "pro",
    status: "active",
    subscriptionId: "sub_1",
    customerId: "cus_1",
    userId: "user-1",
    currentPeriodEnd: null,
  });
  const noPayment = checkoutSessionUpdateFrom({
    mode: "subscription",
    payment_status: "no_payment_required",
    customer: { id: "cus_2" },
    subscription: { id: "sub_2" },
    metadata: { user_id: "user-2", plan: "studio" },
  });
  assert.equal(noPayment?.plan, "studio");
  assert.equal(noPayment?.status, "active");
  const unpaid = checkoutSessionUpdateFrom({
    mode: "subscription",
    payment_status: "unpaid",
    customer: "cus_3",
    subscription: "sub_3",
    metadata: { user_id: "user-3", plan: "pro" },
  });
  assert.equal(unpaid?.plan, "free");
  assert.equal(unpaid?.status, "incomplete");
  assert.equal(unpaid?.subscriptionId, "sub_3");
  assert.equal(
    checkoutSessionUpdateFrom({ mode: "payment", payment_status: "paid", metadata: { user_id: "u", plan: "pro" } }),
    null,
  );
  assert.equal(
    checkoutSessionUpdateFrom({ mode: "subscription", payment_status: "paid", customer: "cus", metadata: { user_id: "u", plan: "gold" } }),
    null,
  );
});

test("failed invoice events map to past due and find the subscription and user", () => {
  const legacy = invoicePaymentFailedUpdateFrom({
    customer: "cus_1",
    subscription: "sub_1",
    metadata: { user_id: "user-1" },
  });
  assert.equal(legacy.plan, null, "the paid plan stays during the grace period");
  assert.equal(legacy.status, "past_due");
  assert.equal(legacy.subscriptionId, "sub_1");
  assert.equal(legacy.customerId, "cus_1");
  assert.equal(legacy.userId, "user-1");

  const nested = invoicePaymentFailedUpdateFrom({
    customer: { id: "cus_2" },
    parent: {
      subscription_details: {
        subscription: "sub_2",
        metadata: { user_id: "user-2" },
      },
    },
  });
  assert.equal(nested.subscriptionId, "sub_2");
  assert.equal(nested.customerId, "cus_2");
  assert.equal(nested.userId, "user-2");

  const lineMeta = invoicePaymentFailedUpdateFrom({
    customer: "cus_3",
    subscription: { id: "sub_3" },
    lines: { data: [{ metadata: { user_id: "user-3" } }] },
  });
  assert.equal(lineMeta.subscriptionId, "sub_3");
  assert.equal(lineMeta.userId, "user-3");
});

test("subscriptionUpdateFrom maps Stripe status and plan metadata", () => {
  const active = subscriptionUpdateFrom({
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    metadata: { user_id: "user-1", plan: "pro" },
    current_period_end: 1_800_000_000,
  });
  assert.deepEqual(active, {
    plan: "pro",
    status: "active",
    subscriptionId: "sub_1",
    customerId: "cus_1",
    userId: "user-1",
    currentPeriodEnd: new Date(1_800_000_000 * 1000).toISOString(),
  });

  const byPrice = subscriptionUpdateFrom({
    id: "sub_2",
    customer: { id: "cus_2" },
    status: "trialing",
    metadata: {},
    items: { data: [{ price: { id: priceIdFor("studio") ?? "" }, current_period_end: 1_800_000_100 }] },
  });
  assert.equal(byPrice?.plan, "studio");
  assert.equal(byPrice?.customerId, "cus_2");
  assert.equal(byPrice?.currentPeriodEnd, new Date(1_800_000_100 * 1000).toISOString());

  const pastDue = subscriptionUpdateFrom({
    id: "sub_3",
    customer: "cus_3",
    status: "past_due",
    metadata: { user_id: "user-3", plan: "studio" },
  });
  assert.equal(pastDue?.plan, "studio");

  const canceled = subscriptionUpdateFrom(
    {
      id: "sub_4",
      customer: "cus_4",
      status: "active",
      metadata: { user_id: "user-4", plan: "pro" },
    },
    true,
  );
  assert.equal(canceled?.plan, "free");
  assert.equal(canceled?.status, "canceled");

  const unpaid = subscriptionUpdateFrom({
    id: "sub_5",
    customer: "cus_5",
    status: "unpaid",
    metadata: { user_id: "user-5", plan: "pro" },
  });
  assert.equal(unpaid?.plan, "free");

  // Unknown plan and no price match falls to Free, and keeps the user id for lookup.
  const unknown = subscriptionUpdateFrom({
    id: "sub_6",
    customer: "cus_6",
    status: "active",
    metadata: { user_id: "user-6" },
  });
  assert.equal(unknown?.plan, "free");
  assert.equal(unknown?.userId, "user-6");

  // The price wins over old metadata, so a plan change in the Stripe portal moves the user to the new plan.
  const switched = subscriptionUpdateFrom({
    id: "sub_7",
    customer: "cus_7",
    status: "active",
    metadata: { user_id: "user-7", plan: "pro" },
    items: { data: [{ price: { id: priceIdFor("studio") ?? "" } }] },
  });
  assert.equal(switched?.plan, "studio");

  // With no matching price, metadata still names the plan.
  const metadataOnly = subscriptionUpdateFrom({
    id: "sub_8",
    customer: "cus_8",
    status: "active",
    metadata: { user_id: "user-8", plan: "pro" },
  });
  assert.equal(metadataOnly?.plan, "pro");
});
