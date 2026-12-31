"use client";

import { useEffect, useState } from "react";
import { monthlyResetDate, monthlyUsageCounts } from "@/lib/plans";

interface UsageCount {
  used: number;
  limit: number;
}

interface PaidPlanOption {
  id: string;
  name: string;
  priceLabel: string;
  blurb: string;
  limits: { blueprint: number; frame: number; clip: number };
}

interface BillingData {
  plan: string;
  planName: string;
  status: string;
  currentPeriodEnd: string | null;
  usage: { blueprint: UsageCount; frame: UsageCount; clip: UsageCount };
  billingEnabled: boolean;
  hasBillingAccount: boolean;
  plans: PaidPlanOption[];
}

const USAGE_ROWS = [
  { key: "blueprint", label: "Blueprint generations" },
  { key: "frame", label: "Key frames" },
  { key: "clip", label: "Video clips" },
] as const;

function UsageMeter({ label, usage }: { label: string; usage: UsageCount }) {
  const counts = monthlyUsageCounts(usage.used, usage.limit);
  const percent = counts.limit > 0 ? Math.min(100, Math.round((counts.used / counts.limit) * 100)) : 100;
  const full = counts.left === 0;
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs">
        <span className="text-slate-300">{label}</span>
        <span className={full ? "font-semibold text-amber-300" : "text-slate-400"}>
          {counts.used} used · {counts.left} left of {counts.limit}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-panel2" role="presentation">
        <div className={`h-full rounded-full ${full ? "bg-amber-400" : "bg-accent"}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export default function BillingPanel() {
  const [data, setData] = useState<BillingData | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busyAction, setBusyAction] = useState("");

  useEffect(() => {
    const billing = new URLSearchParams(window.location.search).get("billing");
    if (billing === "success") setMessage("Thank you! Your plan update will show here in a few seconds. Reload if it does not.");
    else if (billing === "canceled") setMessage("Checkout was canceled. Your plan did not change.");
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/billing");
        const body = (await res.json().catch(() => ({}))) as Partial<BillingData> & { error?: string };
        if (!active) return;
        if (!res.ok || !body.usage) {
          setError(body.error || "Could not load your plan and usage.");
          return;
        }
        setData(body as BillingData);
      } catch {
        if (active) setError("Network error. Could not load your plan and usage.");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  /** Opens Stripe Checkout or the billing portal, depending on the endpoint. */
  async function openStripe(endpoint: "checkout" | "portal", plan?: string) {
    setError("");
    setMessage("");
    setBusyAction(plan ? `checkout:${plan}` : "portal");
    try {
      const res = await fetch(`/api/billing/${endpoint}`, {
        method: "POST",
        headers: plan ? { "Content-Type": "application/json" } : undefined,
        body: plan ? JSON.stringify({ plan }) : undefined,
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !body.url) {
        setError(body.error || "Could not reach the payment provider. Please try again.");
        setBusyAction("");
        return;
      }
      window.location.href = body.url;
    } catch {
      setError("Network error. Please try again.");
      setBusyAction("");
    }
  }

  const busy = busyAction !== "";
  const onPaidPlan = Boolean(data && data.plan !== "free");

  return (
    <section id="billing" className="card space-y-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Plan and usage</h2>
          <p className="mt-1 text-sm text-slate-400">
            Limits reset on {monthlyResetDate()} (first day of next month, UTC).
            {data ? ` Current plan: ${data.planName}.` : ""}
          </p>
        </div>
        {data && data.hasBillingAccount && (
          <button
            type="button"
            onClick={() => void openStripe("portal")}
            disabled={busy || !data.billingEnabled}
            className="btn btn-ghost btn-sm"
          >
            {busyAction === "portal" ? "Opening…" : "Manage billing"}
          </button>
        )}
      </div>

      {!data && !error && <p className="text-sm text-slate-400">Loading your plan…</p>}

      {data && (
        <>
          <div
            role="group"
            aria-label="Monthly usage summary"
            className="rounded-xl border border-line bg-black/20 p-4"
          >
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">Monthly usage summary</h3>
              <span className="text-xs text-slate-400">{data.planName} plan</span>
            </div>
            <div className="space-y-3">
              {USAGE_ROWS.map((row) => (
                <UsageMeter key={row.key} label={row.label} usage={data.usage[row.key]} />
              ))}
            </div>
          </div>

          {!data.billingEnabled && (
            <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
              Payments are not set up yet. Add STRIPE_SECRET_KEY to the server settings to turn on paid plans.
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            {data.plans.map((plan) => {
              const current = data.plan === plan.id;
              return (
                <div key={plan.id} className={`rounded-xl border p-4 ${current ? "border-accent bg-accent/10" : "border-line bg-panel2"}`}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {plan.name}
                      {current && (
                        <span className="ml-2 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-accent uppercase">
                          Current
                        </span>
                      )}
                    </span>
                    <span className="text-sm font-semibold text-accent">
                      {plan.priceLabel}
                      <span className="text-xs font-normal text-slate-400"> / month</span>
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{plan.blurb}</p>
                  <p className="mt-2 text-xs text-slate-300">
                    {plan.limits.blueprint} blueprint generations · {plan.limits.frame} key frames · {plan.limits.clip} video clips each month
                  </p>
                  {!onPaidPlan && (
                    <button
                      type="button"
                      onClick={() => void openStripe("checkout", plan.id)}
                      disabled={busy || !data.billingEnabled}
                      className="btn btn-primary btn-sm mt-3 w-full"
                    >
                      {busyAction === `checkout:${plan.id}` ? "Opening checkout…" : `Upgrade to ${plan.name}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {data.currentPeriodEnd && onPaidPlan && (
            <p className="text-xs text-slate-500">
              Current billing period ends {new Date(data.currentPeriodEnd).toISOString().slice(0, 10)}.
            </p>
          )}
        </>
      )}

      {message && (
        <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      )}
    </section>
  );
}
