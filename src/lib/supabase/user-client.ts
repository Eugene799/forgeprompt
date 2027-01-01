import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfig } from "./config";

/**
 * Creates a Supabase client for one signed-in user's access token.
 * Used by background work that runs after the HTTP response, where request
 * cookies are gone. Row-level security still applies to the user's own rows.
 */
export function createSupabaseUserClient(accessToken: string): SupabaseClient {
  const { url, key } = supabaseConfig();
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
