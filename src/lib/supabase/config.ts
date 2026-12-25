import type { CookieOptions } from "@supabase/ssr";

/** Reads the Supabase project URL and publishable key from the environment. */
export function supabaseConfig(): { url: string; key: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
    );
  }
  return { url: url.replace(/\/+$/, ""), key };
}

/**
 * Only server code talks to Supabase, so the session cookies can be httpOnly.
 * Cookies are marked Secure on HTTPS (production) and work over plain HTTP in local dev.
 */
export function authCookieOptions(options: CookieOptions = {}): CookieOptions {
  return {
    ...options,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  };
}
