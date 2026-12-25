import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { authCookieOptions, supabaseConfig } from "./config";

/**
 * Refreshes the Supabase Auth session on each request and passes the new cookies
 * to the page and to the browser. Server Components cannot write cookies, so
 * this keeps users signed in after an access token expires.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const { url, key } = supabaseConfig();

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, authCookieOptions(options));
        });
        Object.entries(headers ?? {}).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });

  try {
    // Checks the session and refreshes an expiring token. Never use getSession()
    // for this because it reads the cookie without checking it with Auth.
    await supabase.auth.getClaims();
  } catch {
    // A network or configuration error must not take down every route.
    // Pages and API routes still verify the user with getUser().
  }

  return response;
}
