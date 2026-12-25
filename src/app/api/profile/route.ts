import { NextResponse } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import { isEmail, readJsonObject, stringField } from "@/lib/request";
import { getCurrentUser } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createClient as createSupabaseAdminClient } from "@supabase/supabase-js";
import { listProjects, deleteProject } from "@/lib/db";

export async function GET(req: Request) {
  const limited = await rateLimitResponse(req, "profile", 30, 60_000);
  if (limited) return limited;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  return NextResponse.json({ user });
}

export async function PATCH(req: Request) {
  const limited = await rateLimitResponse(req, "profile", 30, 60_000);
  if (limited) return limited;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const name = stringField(body, "name").trim();
  const email = stringField(body, "email").trim().toLowerCase();

  try {
    const supabase = await createSupabaseServerClient();

    if (name) {
      await supabase.from("profiles").update({ name }).eq("id", user.id);
      await supabase.auth.updateUser({ data: { name } });
    }

    if (email && email !== user.email) {
      if (!isEmail(email)) {
        return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
      }
      const { error } = await supabase.auth.updateUser({ email });
      if (error) {
        console.error("Email update failed", error.code, error.status);
        return NextResponse.json({ error: "Could not update the email address." }, { status: 400 });
      }
      await supabase.from("profiles").update({ email }).eq("id", user.id);
    }

    const updated = await getCurrentUser();
    return NextResponse.json({ user: updated ?? user });
  } catch (err) {
    console.error("Profile update failed", err);
    return NextResponse.json({ error: "Could not update the profile." }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const limited = await rateLimitResponse(req, "profile", 10, 60_000);
  if (limited) return limited;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  try {
    const supabase = await createSupabaseServerClient();

    // Delete all projects (cascades versions/frames via FK).
    const projects = await listProjects(user.id);
    for (const p of projects) {
      await deleteProject(user.id, p.id);
    }

    // Delete profile row.
    await supabase.from("profiles").delete().eq("id", user.id);

    // Delete the Supabase Auth user when a service role key is configured.
    // Without it, the profile and projects are removed but the auth account
    // remains (the user can still sign in, though their data is gone).
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (serviceKey && url) {
      try {
        const admin = createSupabaseAdminClient(url, serviceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { error: adminError } = await admin.auth.admin.deleteUser(user.id);
        if (adminError) {
          console.warn("Auth user deletion failed", adminError.message);
        }
      } catch (err) {
        console.warn("Auth user deletion failed", err);
      }
    }

    await supabase.auth.signOut();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Account deletion failed", err);
    return NextResponse.json({ error: "Could not delete the account." }, { status: 500 });
  }
}