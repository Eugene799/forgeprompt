import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { getProject, getVersion, listVersions, recordVersion, updateProject } from "@/lib/db";
import { pruneSceneFramesBestEffort } from "@/lib/frames";
import { pruneSceneClipsBestEffort } from "@/lib/clips";
import { summarizeVersion, undoTarget } from "@/lib/versions";
import { sanitizeSettings, settingsFrom } from "@/lib/project-input";
import { formatVersionTime } from "@/lib/format";
import type { Blueprint, ProjectSettings, ProjectSnapshot } from "@/lib/types";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  try {
    const project = await getProject(user.id, id);
    if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const versions = await listVersions(user.id, id);
    const current: ProjectSnapshot = {
      title: project.title,
      settings: settingsFrom(project),
      blueprint: project.blueprint as Blueprint,
    };
    return NextResponse.json({
      versions: versions.map(summarizeVersion),
      canUndo: project.blueprint ? undoTarget(versions, current) !== null : false,
    });
  } catch (err) {
    console.error("Version list failed", err);
    return NextResponse.json({ error: "Could not load the version history. Please try again." }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { id } = await params;
  let project;
  try {
    project = await getProject(user.id, id);
  } catch (err) {
    console.error("Project load failed", err);
    return NextResponse.json({ error: "Could not load the project. Please try again." }, { status: 500 });
  }
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  if (!project.blueprint) return NextResponse.json({ error: "This project has no blueprint." }, { status: 400 });

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const action = body.action;
  if (action !== "restore" && action !== "undo") {
    return NextResponse.json({ error: "Unknown action. Use restore or undo." }, { status: 400 });
  }

  try {
    const current: ProjectSnapshot = {
      title: project.title,
      settings: settingsFrom(project),
      blueprint: project.blueprint,
    };

    let target;
    if (action === "restore") {
      const versionId = stringField(body, "versionId").trim();
      if (!versionId) return NextResponse.json({ error: "Version ID is required." }, { status: 400 });
      const version = await getVersion(user.id, id, versionId);
      if (!version) return NextResponse.json({ error: "Version not found." }, { status: 404 });
      target = version;
    } else {
      // Undo goes back to the newest saved snapshot that differs from the current state,
      // skipping the snapshots that earlier undo steps saved.
      const previous = undoTarget(await listVersions(user.id, id), current);
      if (!previous) {
        return NextResponse.json({ error: "There is no earlier version to undo." }, { status: 400 });
      }
      target = previous;
    }

    const targetLabel = `version from ${formatVersionTime(target.createdAt)}`;
    const kind = action === "undo" ? "before_undo" : "before_restore";
    const label = action === "undo" ? `Before undo (${targetLabel})` : `Before restoring ${targetLabel}`;
    // Save the current snapshot first, so a restore or undo can itself be undone.
    // Undo markers are always new rows, so later undo steps can skip the state they left.
    const saved = await recordVersion(user.id, id, current, { kind, label, forceNew: action === "undo" });

    // Restore the title, settings, and blueprint together so the project stays consistent.
    const nextTitle = target.title.trim() ? target.title.slice(0, 120) : project.title;
    const nextSettings = sanitizeSettings(target.settings as Partial<ProjectSettings>, project);
    const updated = await updateProject(user.id, id, {
      title: nextTitle,
      settings: nextSettings,
      blueprint: target.blueprint,
    });
    if (!updated) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    await pruneSceneFramesBestEffort(user.id, id, updated.blueprint);
    await pruneSceneClipsBestEffort(user.id, id, updated.blueprint);

    const versions = await listVersions(user.id, id);
    const updatedSnapshot: ProjectSnapshot = {
      title: updated.title,
      settings: settingsFrom(updated),
      blueprint: updated.blueprint as Blueprint,
    };
    return NextResponse.json({
      project: updated,
      restoredVersionId: target.id,
      undoVersionId: saved.version.id,
      versions: versions.map(summarizeVersion),
      canUndo: undoTarget(versions, updatedSnapshot) !== null,
    });
  } catch (err) {
    console.error("Version restore failed", err);
    return NextResponse.json({ error: "Could not restore the version. Please try again." }, { status: 500 });
  }
}
