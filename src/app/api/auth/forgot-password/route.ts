import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { isEmail, readJsonObject, stringField } from "@/lib/request";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { siteUrl } from "@/lib/site-url";

export async function POST(req: Request) {
  const limited = await rateLimitResponse(req, "forgot", 10, 60_000);
  if (limited) return limited;
  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const email = stringField(body, "email").trim().toLowerCase();
  if (!isEmail(email)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${siteUrl(req)}/auth/callback?next=/reset-password`,
    });
    if (error) {
      const code = error.code ?? "";
      if (code === "over_request_rate_limit" || error.status === 429) {
        return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
      }
      console.error("Password reset request failed", code, error.status);
    }
    // Always return success to avoid account enumeration.
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Password reset request failed", err);
    return NextResponse.json({ ok: true });
  }
}