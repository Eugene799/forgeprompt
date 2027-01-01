import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getProject } from "@/lib/db";
import { listClips } from "@/lib/clips";
import { getClipJob, isClipJobActive, reapStaleClipJobs } from "@/lib/clip-jobs";
import { pexelsProviderInfo } from "@/lib/pexels";
import { videoProviderInfo } from "@/lib/video";

function providerInfo() {
  return { ...videoProviderInfo(), stock: pexelsProviderInfo() };
}

/** Status poll for one background clip generation job. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id, jobId } = await params;
  try {
    const project = await getProject(user.id, id);
    if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

    let job = await getClipJob(user.id, id, jobId);
    if (!job) return NextResponse.json({ error: "Clip job not found." }, { status: 404 });

    // A job with no update for too long is failed and refunded, so polling ends.
    if (isClipJobActive(job.status)) {
      await reapStaleClipJobs(user.id, id);
      job = (await getClipJob(user.id, id, jobId)) ?? job;
    }

    const clips = await listClips(user.id, id);
    return NextResponse.json({ job, clips, videoProvider: providerInfo() });
  } catch (err) {
    console.error("Clip job load failed", err);
    return NextResponse.json({ error: "Could not load the clip job. Please try again." }, { status: 500 });
  }
}
