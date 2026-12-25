import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "./supabase/server";
import type {
  Blueprint,
  Project,
  ProjectSettings,
  ProjectSnapshot,
  ProjectVersion,
  ProjectVersionSummary,
  VersionKind,
} from "./types";
import { settingsFrom } from "./project-input";
import { uid } from "./format";
import { sameSnapshot, summarizeVersion, versionSnapshot } from "./versions";

// Project, profile, and version rows live in Supabase Postgres (public.projects,
// public.profiles, public.project_versions). Row-level security limits every query
// to rows owned by auth.uid(). The user_id filters below are a second guard and let
// Postgres use the (user_id, updated_at) and (project_id, created_at) indexes.

const PROJECT_COLUMNS = "id, user_id, title, settings, blueprint, created_at, updated_at";
const VERSION_COLUMNS = "id, project_id, user_id, title, settings, blueprint, kind, label, created_at";
const MAX_VERSIONS_PER_PROJECT = 40;
const MAX_VERSION_LABEL = 160;

function envNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Manual edit checkpoints save at most once per window while the user types. */
export const MANUAL_SNAPSHOT_COOLDOWN_MS = envNumber("VERSION_CHECKPOINT_COOLDOWN_MS") ?? 15_000;

interface ProjectRow {
  id: string;
  user_id: string;
  title: string;
  settings: ProjectSettings | null;
  blueprint: Blueprint | null;
  created_at: string;
  updated_at: string;
}

interface ProjectVersionRow {
  id: string;
  project_id: string;
  user_id: string;
  title: string | null;
  settings: ProjectSettings | null;
  blueprint: Blueprint;
  kind: VersionKind;
  label: string;
  created_at: string;
}

function fail(action: string, error: { message?: string; code?: string } | null): never {
  throw new Error(`${action} failed${error?.code ? ` (${error.code})` : ""}: ${error?.message ?? "unknown error"}`);
}

function rowToProject(row: ProjectRow): Project {
  const settings = row.settings ?? ({} as ProjectSettings);
  return {
    ...settings,
    id: row.id,
    userId: row.user_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    blueprint: row.blueprint ?? null,
  };
}

function rowToVersion(row: ProjectVersionRow): ProjectVersion {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    label: row.label,
    title: row.title ?? "",
    settings: (row.settings ?? ({} as ProjectSettings)) as ProjectSettings,
    blueprint: row.blueprint,
    createdAt: row.created_at,
  };
}

async function loadProject(supabase: SupabaseClient, userId: string, id: string): Promise<Project | null> {
  const { data, error } = await supabase
    .from("projects")
    .select(PROJECT_COLUMNS)
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) fail("Load project", error);
  return data ? rowToProject(data as ProjectRow) : null;
}

export async function listProjects(userId: string): Promise<Project[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("projects")
    .select(PROJECT_COLUMNS)
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  if (error) fail("List projects", error);
  return ((data ?? []) as ProjectRow[]).map(rowToProject);
}

export async function getProject(userId: string, id: string): Promise<Project | null> {
  const supabase = await createSupabaseServerClient();
  return loadProject(supabase, userId, id);
}

export async function createProject(
  id: string,
  userId: string,
  title: string,
  settings: ProjectSettings,
  blueprint: Blueprint | null,
): Promise<Project> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("projects")
    .insert({ id, user_id: userId, title, settings, blueprint })
    .select(PROJECT_COLUMNS)
    .single();
  if (error) fail("Create project", error);
  const project = rowToProject(data as ProjectRow);
  if (blueprint) {
    try {
      await recordVersion(userId, id, { title, settings, blueprint }, { kind: "initial", label: "Initial blueprint" });
    } catch (err) {
      // The project still exists; a later rewrite saves the current snapshot before replacing it.
      console.warn("Initial version snapshot failed", err);
    }
  }
  return project;
}

export async function updateProject(
  userId: string,
  id: string,
  patch: { title?: string; settings?: ProjectSettings; blueprint?: Blueprint | null },
): Promise<Project | null> {
  const supabase = await createSupabaseServerClient();
  const existing = await loadProject(supabase, userId, id);
  if (!existing) return null;

  const title = patch.title ?? existing.title;
  const settings: ProjectSettings = patch.settings ?? settingsFrom(existing);
  const blueprint = patch.blueprint !== undefined ? patch.blueprint : existing.blueprint;

  const { data, error } = await supabase
    .from("projects")
    .update({ title, settings, blueprint })
    .eq("id", id)
    .eq("user_id", userId)
    .select(PROJECT_COLUMNS)
    .maybeSingle();
  if (error) fail("Update project", error);
  return data ? rowToProject(data as ProjectRow) : null;
}

export async function deleteProject(userId: string, id: string): Promise<boolean> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.from("projects").delete().eq("id", id).eq("user_id", userId).select("id");
  if (error) fail("Delete project", error);
  return (data?.length ?? 0) > 0;
}

async function pruneVersions(supabase: SupabaseClient, userId: string, projectId: string): Promise<void> {
  const { data, error } = await supabase
    .from("project_versions")
    .select("id")
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .range(MAX_VERSIONS_PER_PROJECT, MAX_VERSIONS_PER_PROJECT + 99);
  if (error || !data?.length) return;
  const ids = (data as { id: string }[]).map((row) => row.id);
  const { error: deleteError } = await supabase.from("project_versions").delete().eq("user_id", userId).in("id", ids);
  if (deleteError) console.warn("Prune project versions failed", deleteError.message);
}

export interface RecordVersionOptions {
  kind: VersionKind;
  label: string;
  /** Skip a manual checkpoint when the newest version is a manual checkpoint younger than this. */
  manualCooldownMs?: number;
  /** Always insert a new row, even when the newest version holds the same snapshot (used for undo markers). */
  forceNew?: boolean;
}

export interface RecordVersionResult {
  version: ProjectVersion;
  created: boolean;
}

/**
 * Saves a project snapshot (title, settings, blueprint) in the version history.
 * - Reuses the newest version when it already holds the same snapshot.
 * - Keeps only the newest MAX_VERSIONS_PER_PROJECT versions.
 */
export async function recordVersion(
  userId: string,
  projectId: string,
  snapshot: ProjectSnapshot,
  options: RecordVersionOptions,
): Promise<RecordVersionResult> {
  const supabase = await createSupabaseServerClient();
  const { data: latestRows, error: latestError } = await supabase
    .from("project_versions")
    .select(VERSION_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (latestError) fail("Load versions", latestError);
  const latest = latestRows?.[0] ? rowToVersion(latestRows[0] as ProjectVersionRow) : null;

  if (!options.forceNew && latest && sameSnapshot(versionSnapshot(latest), snapshot)) {
    return { version: latest, created: false };
  }
  if (options.manualCooldownMs && latest && latest.kind === "manual") {
    const ageMs = Date.now() - new Date(latest.createdAt).getTime();
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < options.manualCooldownMs) {
      return { version: latest, created: false };
    }
  }

  const label = options.label.trim().slice(0, MAX_VERSION_LABEL) || "Saved version";
  const { data, error } = await supabase
    .from("project_versions")
    .insert({
      id: uid("ver"),
      project_id: projectId,
      user_id: userId,
      title: snapshot.title.slice(0, 120),
      settings: snapshot.settings,
      blueprint: snapshot.blueprint,
      kind: options.kind,
      label,
    })
    .select(VERSION_COLUMNS)
    .single();
  if (error) fail("Save version", error);
  await pruneVersions(supabase, userId, projectId);
  return { version: rowToVersion(data as ProjectVersionRow), created: true };
}

export async function listVersions(userId: string, projectId: string): Promise<ProjectVersion[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_versions")
    .select(VERSION_COLUMNS)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) fail("List versions", error);
  return ((data ?? []) as ProjectVersionRow[]).map(rowToVersion);
}

export async function listVersionSummaries(userId: string, projectId: string): Promise<ProjectVersionSummary[]> {
  return (await listVersions(userId, projectId)).map(summarizeVersion);
}

export async function getVersion(userId: string, projectId: string, versionId: string): Promise<ProjectVersion | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("project_versions")
    .select(VERSION_COLUMNS)
    .eq("id", versionId)
    .eq("project_id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) fail("Load version", error);
  return data ? rowToVersion(data as ProjectVersionRow) : null;
}
