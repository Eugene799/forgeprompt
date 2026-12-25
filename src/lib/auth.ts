import { createSupabaseServerClient } from "./supabase/server";
import type { User } from "./types";

/** Reads the display name saved in Supabase user metadata, then falls back to the email prefix. */
export function displayNameFrom(metadata: unknown, email: string): string {
  const name = metadata && typeof metadata === "object" ? (metadata as { name?: unknown }).name : undefined;
  if (typeof name === "string" && name.trim()) return name.trim();
  return email.split("@")[0] || "Creator";
}

/**
 * Returns the signed-in Supabase Auth user, or null when there is no valid session.
 * getUser() checks the access token with Supabase Auth; it does not trust the cookie alone.
 */
export async function getCurrentUser(): Promise<User | null> {
  // Create the client outside the try block so Next.js can detect dynamic rendering
  // when cookies() is called during a static build.
  const supabase = await createSupabaseServerClient();
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;

    const user = data.user;
    const authEmail = user.email ?? "";
    const { data: profile } = await supabase.from("profiles").select("name, email").eq("id", user.id).maybeSingle();
    const profileEmail = typeof profile?.email === "string" ? profile.email : "";
    const profileName = typeof profile?.name === "string" ? profile.name.trim() : "";
    const email = authEmail || profileEmail;

    return {
      id: user.id,
      email,
      name: profileName || displayNameFrom(user.user_metadata, email),
    };
  } catch (err) {
    console.error("Could not verify the Supabase session", err);
    return null;
  }
}
