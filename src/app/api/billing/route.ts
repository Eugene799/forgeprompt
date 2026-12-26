import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { billingEnabled } from "@/lib/stripe";
import { getBillingSummary } from "@/lib/usage";
import { PAID_PLANS, PLANS, formatPrice } from "@/lib/plans";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  try {
    const summary = await getBillingSummary(user.id, billingEnabled());
    const plans = PAID_PLANS.map((id) => ({
      id,
      name: PLANS[id].name,
      priceUsd: PLANS[id].priceUsd,
      priceLabel: formatPrice(PLANS[id].priceUsd),
      blurb: PLANS[id].blurb,
      limits: PLANS[id].limits,
    }));
    return NextResponse.json({ ...summary, plans });
  } catch (err) {
    console.error("Billing summary failed", err);
    return NextResponse.json({ error: "Could not load your plan and usage. Please try again." }, { status: 500 });
  }
}
