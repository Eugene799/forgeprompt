import type { Blueprint, Project, ProjectSettings, ProjectVersionSummary, SceneClip, SceneFrame } from "@/lib/types";

export interface GeneratePayload {
  action: "full" | "scene-prompts";
  sceneId?: string;
  kind?: "image" | "video" | "both";
  settings?: Partial<ProjectSettings>;
  guidance?: string;
}

export type BusyState =
  | { type: "full" }
  | { type: "scene"; sceneId: string; prompt: "image" | "video" | "both" }
  | { type: "frame"; sceneId: string }
  | { type: "clip"; sceneId: string }
  | { type: "restore"; versionId: string | null }
  | null;

export type RebuildTarget = "all" | "image" | "video";

/** True while the given scene prompt is the one being regenerated. */
export function isRegenerating(busy: BusyState, sceneId: string, prompt: "image" | "video"): boolean {
  return busy?.type === "scene" && busy.sceneId === sceneId && (busy.prompt === prompt || busy.prompt === "both");
}

export interface PanelProps {
  project: Project;
  updateSettings: (patch: Partial<ProjectSettings>, options?: { rebuild?: RebuildTarget; immediate?: boolean }) => void;
  updateBlueprint: (updater: (bp: Blueprint) => Blueprint, immediate?: boolean) => void;
  callGenerate: (payload: GeneratePayload) => Promise<boolean>;
  busy: BusyState;
}

export interface HistoryPanelProps extends PanelProps {
  versions: ProjectVersionSummary[] | null;
  versionsError: string;
  canUndo: boolean;
  refreshVersions: () => Promise<void>;
  restoreVersion: (versionId: string) => Promise<boolean>;
  undoVersion: () => Promise<boolean>;
}

/** Name and setup state of the stock media provider (Pexels photos and videos). */
export interface StockProviderInfo {
  name: string;
  configured: boolean;
}

/** Name and setup state of the image provider that makes storyboard frames. */
export interface FrameProviderInfo {
  name: string;
  configured: boolean;
  stock?: StockProviderInfo;
}

/** Name and setup state of the video provider that makes storyboard clips. */
export interface ClipProviderInfo {
  name: string;
  configured: boolean;
  stock?: StockProviderInfo;
}

/** Where a storyboard frame or clip comes from. */
export type MediaSource = "ai" | "stock";

export interface StoryboardPanelProps extends PanelProps {
  frames: SceneFrame[] | null;
  framesError: string;
  frameProvider: FrameProviderInfo | null;
  frameProgress: { done: number; total: number } | null;
  refreshFrames: () => Promise<void>;
  generateFrame: (sceneId: string, source?: MediaSource) => Promise<boolean>;
  generateMissingFrames: () => Promise<void>;
  clips: SceneClip[] | null;
  clipsError: string;
  clipProvider: ClipProviderInfo | null;
  refreshClips: () => Promise<void>;
  generateClip: (sceneId: string, source?: MediaSource) => Promise<boolean>;
}
