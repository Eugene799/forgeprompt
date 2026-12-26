export type AspectRatio = "16:9" | "9:16" | "1:1";
export type NarrationStyle = "cinematic" | "documentary" | "social";

export interface Character {
  id: string;
  name: string;
  role: string;
  description: string;
  appearance: string;
  wardrobe: string;
  voice: string;
}

export interface DialogueLine {
  speaker: string;
  line: string;
}

export interface ContinuityLocation {
  id: string;
  name: string;
  description: string;
}

/** Locked visual details that every scene prompt should keep the same. */
export interface ContinuityLock {
  style: string;
  locations: ContinuityLocation[];
}

export interface VideoDirection {
  subject: string;
  action: string;
  camera: string;
  environment: string;
  lighting: string;
  timing: string;
  transition: string;
  sound: string;
}

export interface Scene {
  id: string;
  title: string;
  description: string;
  durationSec: number;
  dialogue: DialogueLine[];
  narration: string;
  sfx: string;
  music: string;
  cameraMovement: string;
  imagePrompt: string;
  videoPrompt: string;
  videoDirection: VideoDirection;
  /** IDs of the locked characters who appear on screen in this scene. */
  characterIds?: string[];
}

export interface Blueprint {
  title: string;
  logline: string;
  concept: string;
  hook: string;
  plot: string[];
  characters: Character[];
  scenes: Scene[];
  generatedBy: "llm" | "local";
  continuity?: ContinuityLock;
}

export interface ProjectSettings {
  contentType: string;
  format: string;
  idea: string;
  style: string;
  mood: string;
  aspectRatio: AspectRatio;
  language: string;
  narrationStyle: NarrationStyle;
  targetImageModel: string;
  targetVideoModel: string;
  sceneCount: number;
  durationSec: number;
}

export interface Project extends ProjectSettings {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  blueprint: Blueprint | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
}

export type VersionKind = "initial" | "manual" | "before_rewrite" | "before_restore" | "before_undo";

/** The part of a project that version history saves and restores. */
export interface ProjectSnapshot {
  title: string;
  settings: ProjectSettings;
  blueprint: Blueprint;
}

export interface ProjectVersion {
  id: string;
  projectId: string;
  kind: VersionKind;
  label: string;
  title: string;
  settings: ProjectSettings;
  blueprint: Blueprint;
  createdAt: string;
}

export interface ProjectVersionSummary {
  id: string;
  kind: VersionKind;
  label: string;
  title: string;
  logline: string;
  sceneCount: number;
  createdAt: string;
}

/** One generated key image for a scene, stored in Supabase Storage. */
export interface SceneFrame {
  id: string;
  sceneId: string;
  /** Same-origin URL that streams the image for its signed-in owner. */
  url: string;
  /** The scene image prompt used to make this frame. */
  prompt: string;
  aspectRatio: string;
  model: string;
  /** Credit line for stock media (for example a Pexels photo). Empty for AI images. */
  credit: string;
  createdAt: string;
}

/** Background clip generation job states. */
export type ClipJobStatus = "queued" | "running" | "succeeded" | "failed";

/** One background clip generation job for a scene, used for status polling. */
export interface ClipJob {
  id: string;
  sceneId: string;
  status: ClipJobStatus;
  /** Safe error message when the job failed. Empty for other states. */
  error: string;
  /** Saved clip id when the job succeeded. Empty for other states. */
  clipId: string;
  createdAt: string;
  updatedAt: string;
}

/** One generated image-to-video clip for a scene, stored in Supabase Storage. */
export interface SceneClip {
  id: string;
  sceneId: string;
  /** Same-origin URL that streams the video for its signed-in owner. */
  url: string;
  /** The video prompt used to make this clip, including continuity locks. */
  prompt: string;
  aspectRatio: string;
  durationSec: number;
  resolution: string;
  model: string;
  /** The key frame that this clip was animated from. Empty for a stock video clip. */
  frameId: string;
  /** Credit line for stock media (for example a Pexels video). Empty for AI clips. */
  credit: string;
  createdAt: string;
}
