import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readJsonObject, stringField } from "@/lib/request";
import { createProject, listProjects } from "@/lib/db";
import { AiWriterError, generateBlueprint } from "@/lib/ai";
import { CONTENT_TYPES } from "@/lib/options";
import { defaultSettings, sanitizeSettings } from "@/lib/project-input";
import type { ProjectSettings } from "@/lib/types";
import { uid } from "@/lib/format";
import { consumeUsage, refundUsage } from "@/lib/usage";
import { usageLimitMessage } from "@/lib/plans";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  try {
    return NextResponse.json({ projects: await listProjects(user.id) });
  } catch (err) {
    console.error("Project list failed", err);
    return NextResponse.json({ error: "Could not load projects. Please try again." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const idea = stringField(body, "idea").trim();
  if (idea.length < 8) {
    return NextResponse.json({ error: "Please describe your idea in at least 8 characters." }, { status: 400 });
  }

  const base = defaultSettings(stringField(body, "contentType") || CONTENT_TYPES[0].value);
  const settings = sanitizeSettings({ ...(body as Partial<ProjectSettings>), idea }, base);

  const projectId = uid("prj");
  const used = await consumeUsage("blueprint", projectId);
  if (!used.allowed) {
    return NextResponse.json(
      { error: usageLimitMessage("blueprint", used.limit), code: "usage_limit" },
      { status: 403 },
    );
  }

  try {
    const blueprint = await generateBlueprint(settings);
    const title = (blueprint.title || "Untitled project").slice(0, 120);
    const project = await createProject(projectId, user.id, title, settings, blueprint);
    return NextResponse.json({ project }, { status: 201 });
  } catch (err) {
    await refundUsage("blueprint", undefined, projectId);
    if (err instanceof AiWriterError) {
      console.warn(`AI writer (${err.provider}) failed during project creation: ${err.code}`);
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    console.error("Project creation failed", err);
    return NextResponse.json({ error: "Could not create the project. Please try again." }, { status: 500 });
  }
}
