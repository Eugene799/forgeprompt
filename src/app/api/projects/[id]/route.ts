import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject } from "@/lib/request";
import { deleteProject, getProject, MANUAL_SNAPSHOT_COOLDOWN_MS, recordVersion, updateProject } from "@/lib/db";
import { isValidBlueprint, sanitizeSettings, settingsFrom } from "@/lib/project-input";
import { sameSnapshot } from "@/lib/versions";
import { pruneSceneFramesBestEffort, removeUnreferencedFrameObjects } from "@/lib/frames";
import { pruneSceneClipsBestEffort, removeUnreferencedClipObjects } from "@/lib/clips";
import type { Blueprint, ProjectSettings, ProjectSnapshot } from "@/lib/types";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const project = await getProject(user.id, id);
    if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    return NextResponse.json({ project });
  } catch (err) {
    console.error("Project load failed", err);
    return NextResponse.json({ error: "Could not load the project. Please try again." }, { status: 500 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  let existing;
  try {
    existing = await getProject(user.id, id);
  } catch (err) {
    console.error("Project load failed", err);
    return NextResponse.json({ error: "Could not load the project. Please try again." }, { status: 500 });
  }
  if (!existing) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : existing.title;
  const settings = sanitizeSettings(body.settings as Partial<ProjectSettings> | undefined, existing);

  const blueprint = body.blueprint;
  if (blueprint !== undefined && blueprint !== null && !isValidBlueprint(blueprint)) {
    return NextResponse.json({ error: "Blueprint is not valid." }, { status: 400 });
  }
  const nextBlueprint: Blueprint | null =
    blueprint === undefined ? existing.blueprint : (blueprint as Blueprint | null);
  const checkpoint = body.checkpoint === true;
  const checkpointLabel = typeof body.checkpointLabel === "string" ? body.checkpointLabel.trim().slice(0, 120) : "";

  const existingSnapshot: ProjectSnapshot = {
    title: existing.title,
    settings: settingsFrom(existing),
    blueprint: existing.blueprint as Blueprint,
  };
  const nextSnapshot: ProjectSnapshot = {
    title,
    settings,
    blueprint: nextBlueprint as Blueprint,
  };
  const stateChanged = !sameSnapshot(existingSnapshot, nextSnapshot);

  try {
    if (checkpoint && stateChanged && existing.blueprint && nextBlueprint) {
      // Save the state that is about to be replaced, so a structural edit can be undone.
      // If the newest version already holds this snapshot, it is reused (no duplicate row).
      await recordVersion(user.id, id, existingSnapshot, {
        kind: "manual",
        label: checkpointLabel || "Before change",
      });
    }

    const updated = await updateProject(user.id, id, { title, settings, blueprint });
    if (!updated) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    await pruneSceneFramesBestEffort(user.id, id, updated.blueprint);
    await pruneSceneClipsBestEffort(user.id, id, updated.blueprint);

    if (stateChanged && nextBlueprint && !checkpoint) {
      try {
        // Regular edit checkpoints are throttled so typing does not fill the history list.
        await recordVersion(user.id, id, nextSnapshot, {
          kind: "manual",
          label: "Manual edit",
          manualCooldownMs: MANUAL_SNAPSHOT_COOLDOWN_MS,
        });
      } catch (err) {
        // The edit itself is saved. A later rewrite or checkpoint still protects the current state.
        console.error("Version checkpoint failed", err);
      }
    }

    return NextResponse.json({ project: updated });
  } catch (err) {
    console.error("Project update failed", err);
    return NextResponse.json({ error: "Could not save the project." }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const ok = await deleteProject(user.id, id);
    if (!ok) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    try {
      await removeUnreferencedFrameObjects(user.id, id);
    } catch (err) {
      console.warn("Remove frame images after project delete failed", err);
    }
    try {
      await removeUnreferencedClipObjects(user.id, id);
    } catch (err) {
      console.warn("Remove clip videos after project delete failed", err);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Project delete failed", err);
    return NextResponse.json({ error: "Could not delete the project. Please try again." }, { status: 500 });
  }
}
