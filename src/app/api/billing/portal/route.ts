import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { siteUrl } from "@/lib/site-url";
import { getBillingAccount } from "@/lib/usage";
import { billingEnabled, billingErrorStatus, StripeError, stripeApi } from "@/lib/stripe";

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (!billingEnabled()) {
    return NextResponse.json(
      { error: "Billing is not set up yet. Add STRIPE_SECRET_KEY to the server settings to enable payments." },
      { status: 503 },
    );
  }

  const account = await getBillingAccount(user.id);
  if (!account.customerId) {
    return NextResponse.json({ error: "No billing account yet. Choose a plan first." }, { status: 400 });
  }

  try {
    const session = await stripeApi<{ url?: string }>("billing_portal/sessions", {
      customer: account.customerId,
      return_url: `${siteUrl(req)}/account`,
    });
    if (!session.url) throw new StripeError("The payment provider did not return a portal link.", 502);
    return NextResponse.json({ url: session.url });
  } catch (err) {
    if (err instanceof StripeError) {
      console.warn(`Stripe billing portal failed (${err.code || err.status})`);
      return NextResponse.json({ error: err.message }, { status: billingErrorStatus(err.status) });
    }
    console.error("Billing portal failed", err);
    return NextResponse.json({ error: "Could not open the billing portal. Please try again." }, { status: 500 });
  }
}
