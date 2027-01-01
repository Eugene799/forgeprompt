import type { Blueprint, Project, ProjectSettings, ProjectVersionSummary, SceneClip, SceneFrame } from "@/lib/types";
import type { UsageSummary } from "@/lib/usage-client";
import type { ClipQuality } from "@/lib/clip-quality";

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
  | { type: "bulk-frames"; sceneId: string | null }
  | { type: "bulk-clips"; sceneId: string | null }
  | { type: "restore"; versionId: string | null }
  | null;

/** Progress of a Generate all run: how many items are done, how many in total, and whether Stop was pressed. */
export interface BulkProgress {
  done: number;
  total: number;
  stopping: boolean;
}

import type { BulkFailure, BulkResult } from "@/lib/bulk-plan";
export type { BulkFailure, BulkResult };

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
  /** Plan and monthly usage for the note next to the Generate buttons. */
  usage: UsageSummary | null;
}

/** Export panel: the project, plus the saved storyboard media to add to the pack. */
export interface ExportPanelProps extends PanelProps {
  frames: SceneFrame[] | null;
  clips: SceneClip[] | null;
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
  frameProgress: BulkProgress | null;
  frameResult: BulkResult | null;
  refreshFrames: () => Promise<void>;
  generateFrame: (sceneId: string, source?: MediaSource) => Promise<boolean>;
  generateMissingFrames: () => Promise<void>;
  generateAllFrames: (sceneIds: string[]) => Promise<void>;
  retryFailedFrames: () => Promise<void>;
  dismissFrameResult: () => void;
  stopFrames: () => void;
  clips: SceneClip[] | null;
  clipsError: string;
  clipProvider: ClipProviderInfo | null;
  clipProgress: BulkProgress | null;
  clipResult: BulkResult | null;
  refreshClips: () => Promise<void>;
  generateClip: (sceneId: string, source?: MediaSource, quality?: ClipQuality) => Promise<boolean>;
  generateAllClips: (sceneIds: string[], quality?: ClipQuality) => Promise<void>;
  retryFailedClips: () => Promise<void>;
  dismissClipResult: () => void;
  stopClips: () => void;
}
