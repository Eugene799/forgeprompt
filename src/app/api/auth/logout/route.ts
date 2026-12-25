import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const limited = await rateLimitResponse(req, "logout", 20, 60_000);
  if (limited) return limited;
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      // The server revoke can fail on a stale session. Still remove the local cookies.
      console.warn(`Sign out warning: ${error.code ?? error.message}`);
      await supabase.auth.signOut({ scope: "local" });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Sign out failed", err);
    return NextResponse.json({ error: "Could not sign out. Please try again." }, { status: 500 });
  }
}
