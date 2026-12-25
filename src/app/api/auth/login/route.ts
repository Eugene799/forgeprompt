import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { displayNameFrom } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const limited = await rateLimitResponse(req, "login", 20, 60_000);
  if (limited) return limited;
  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const email = stringField(body, "email").trim().toLowerCase();
  const password = stringField(body, "password");

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.user) {
      const code = error?.code ?? "";
      if (code === "email_not_confirmed" || /email not confirmed/i.test(error?.message ?? "")) {
        return NextResponse.json(
          { error: "Please confirm your email address first, then sign in." },
          { status: 403 },
        );
      }
      if (code === "over_request_rate_limit" || error?.status === 429) {
        return NextResponse.json(
          { error: "Too many sign-in attempts. Please wait a minute and try again." },
          { status: 429 },
        );
      }
      return NextResponse.json({ error: "Wrong email or password." }, { status: 401 });
    }

    const userEmail = data.user.email ?? email;
    const name = displayNameFrom(data.user.user_metadata, userEmail);
    // The Supabase client stored the session cookies through setAll above.
    return NextResponse.json({ user: { id: data.user.id, email: userEmail, name } });
  } catch (err) {
    console.error("Sign in failed", err);
    return NextResponse.json({ error: "Could not sign in. Please try again." }, { status: 500 });
  }
}
