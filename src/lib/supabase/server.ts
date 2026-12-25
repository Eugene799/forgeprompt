import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { authCookieOptions, supabaseConfig } from "./config";

/**
 * Creates a Supabase client for Server Components, Route Handlers, and Server Functions.
 * The session comes from the request cookies, so queries run as the signed-in user
 * and the row-level security policies in supabase/schema.sql apply.
 * Always create a new client for each request.
 */
export async function createSupabaseServerClient() {
  const { url, key } = supabaseConfig();
  const cookieStore = await cookies();

  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, authCookieOptions(options));
          });
        } catch {
          // Server Components cannot set cookies. The proxy refreshes the session,
          // so this can be ignored here.
        }
      },
    },
  });
}
