import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getProject } from "@/lib/db";
import { getProjectUsage } from "@/lib/usage";

/** Units this project spent this month: blueprint, key frame, and video clip. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const project = await getProject(user.id, id);
    if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const usage = await getProjectUsage(user.id, id);
    return NextResponse.json({ usage });
  } catch (err) {
    console.error("Project usage load failed", err);
    return NextResponse.json({ error: "Could not load the project usage. Please try again." }, { status: 500 });
  }
}
