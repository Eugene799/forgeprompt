import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { siteUrl } from "@/lib/site-url";

export async function GET(req: Request) {
  const limited = await rateLimitResponse(req, "google", 20, 60_000);
  if (limited) return limited;
  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${siteUrl(req)}/auth/callback` },
    });
    if (error || !data.url) {
      return NextResponse.json({ error: "Google sign-in is not available right now." }, { status: 503 });
    }
    return NextResponse.json({ url: data.url });
  } catch (err) {
    console.error("Google sign-in failed", err);
    return NextResponse.json({ error: "Google sign-in is not available right now." }, { status: 503 });
  }
}

export async function POST(req: Request) {
  return GET(req);
}