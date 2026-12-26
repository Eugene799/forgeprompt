import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject } from "@/lib/request";
import { siteUrl } from "@/lib/site-url";
import { getBillingAccount } from "@/lib/usage";
import {
  billingEnabled,
  billingErrorStatus,
  customerHasOpenSubscription,
  isOpenSubscriptionStatus,
  priceIdFor,
  StripeError,
  stripeApi,
} from "@/lib/stripe";
import { isPaidPlan } from "@/lib/plans";

const ALREADY_SUBSCRIBED = {
  error: "You already have a paid plan. Use Manage billing to change or cancel it.",
  code: "already_subscribed",
};

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const plan = body.plan;
  if (!isPaidPlan(plan)) {
    return NextResponse.json({ error: "Choose a paid plan." }, { status: 400 });
  }

  const account = await getBillingAccount(user.id);
  // A paid plan or any open subscription must be changed in the billing portal, not with a second checkout.
  if (isPaidPlan(account.plan) || (account.subscriptionId !== "" && isOpenSubscriptionStatus(account.status))) {
    return NextResponse.json(ALREADY_SUBSCRIBED, { status: 409 });
  }

  if (!billingEnabled()) {
    return NextResponse.json(
      { error: "Billing is not set up yet. Add STRIPE_SECRET_KEY to the server settings to enable payments." },
      { status: 503 },
    );
  }

  const price = priceIdFor(plan);
  if (!price) {
    return NextResponse.json({ error: "This plan is not set up yet." }, { status: 503 });
  }

  // If the saved plan is behind Stripe, check the Stripe customer directly before a new subscription.
  if (account.customerId) {
    try {
      if (await customerHasOpenSubscription(account.customerId)) {
        return NextResponse.json(ALREADY_SUBSCRIBED, { status: 409 });
      }
    } catch (err) {
      console.warn("Stripe subscription check failed; continuing with checkout.", err instanceof StripeError ? err.code || err.status : err);
    }
  }

  const base = siteUrl(req);
  try {
    const session = await stripeApi<{ url?: string }>("checkout/sessions", {
      mode: "subscription",
      line_items: [{ price, quantity: 1 }],
      success_url: `${base}/account?billing=success`,
      cancel_url: `${base}/account?billing=canceled`,
      client_reference_id: user.id,
      metadata: { user_id: user.id, plan },
      subscription_data: { metadata: { user_id: user.id, plan } },
      allow_promotion_codes: true,
      ...(account.customerId ? { customer: account.customerId } : { customer_email: user.email || undefined }),
    });
    if (!session.url) throw new StripeError("The payment provider did not return a checkout link.", 502);
    return NextResponse.json({ url: session.url });
  } catch (err) {
    if (err instanceof StripeError) {
      console.warn(`Stripe checkout failed (${err.code || err.status})`);
      return NextResponse.json({ error: err.message }, { status: billingErrorStatus(err.status) });
    }
    console.error("Checkout failed", err);
    return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 500 });
  }
}
