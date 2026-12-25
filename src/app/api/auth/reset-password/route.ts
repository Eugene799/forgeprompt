import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { readJsonObject, stringField } from "@/lib/request";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const limited = await rateLimitResponse(req, "reset", 10, 60_000);
  if (limited) return limited;
  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const password = stringField(body, "password");
  if (password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }
  try {
    const supabase = await createSupabaseServerClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    }
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      const code = error.code ?? "";
      if (code === "weak_password" || code === "password_too_short") {
        return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
      }
      if (code === "over_request_rate_limit" || error.status === 429) {
        return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
      }
      console.error("Password update failed", code, error.status);
      return NextResponse.json({ error: "Could not update the password. Please try again." }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Password update failed", err);
    return NextResponse.json({ error: "Could not update the password. Please try again." }, { status: 500 });
  }
}