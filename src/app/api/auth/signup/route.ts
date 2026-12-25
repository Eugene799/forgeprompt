import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { isEmail, readJsonObject, stringField } from "@/lib/request";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { siteUrl } from "@/lib/site-url";

function signupError(error: { code?: string; status?: number; message?: string }) {
  const code = error.code ?? "";
  if (code === "user_already_exists" || /already (been )?registered/i.test(error.message ?? "")) {
    return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
  }
  if (code === "weak_password" || code === "password_too_short") {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }
  if (code === "over_email_send_rate_limit" || error.status === 429) {
    return NextResponse.json(
      { error: "Too many sign-up attempts. Please wait a minute and try again." },
      { status: 429 },
    );
  }
  if (code === "signup_disabled" || code === "email_provider_disabled") {
    return NextResponse.json({ error: "New sign-ups are turned off right now." }, { status: 403 });
  }
  if (code === "email_address_invalid" || code === "validation_failed") {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  console.error("Supabase sign-up failed", code, error.status);
  return NextResponse.json({ error: "Could not create the account. Please try again." }, { status: 500 });
}

export async function POST(req: Request) {
  const limited = await rateLimitResponse(req, "signup", 20, 60_000);
  if (limited) return limited;
  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const name = stringField(body, "name").trim();
  const email = stringField(body, "email").trim().toLowerCase();
  const password = stringField(body, "password");

  if (!name) return NextResponse.json({ error: "Please enter your name." }, { status: 400 });
  if (!isEmail(email)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { name }, emailRedirectTo: `${siteUrl(req)}/auth/callback` },
    });
    if (error) return signupError(error);
    if (!data.user) {
      return NextResponse.json({ error: "Could not create the account. Please try again." }, { status: 500 });
    }

    // With email confirmation on, Supabase hides existing accounts by returning a
    // user with an empty identities list instead of an error.
    if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
    }

    const user = { id: data.user.id, email: data.user.email ?? email, name };
    if (!data.session) {
      // Email confirmation is required before this account can sign in.
      return NextResponse.json({ user, needsEmailConfirmation: true });
    }
    // The Supabase client stored the session cookies through setAll above.
    return NextResponse.json({ user });
  } catch (err) {
    console.error("Signup failed", err);
    return NextResponse.json({ error: "Could not create the account. Please try again." }, { status: 500 });
  }
}
