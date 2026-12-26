/**
 * Shared VideoGen API settings, reply shapes, and error mapping.
 *
 * This module is server-only. It reads VIDEOGEN_API_KEY from the server
 * environment and sends it only to https://api.videogen.io (or VIDEOGEN_BASE_URL).
 */

export const VIDEOGEN_PROVIDER_NAME = "VideoGen";
export const VIDEOGEN_DEFAULT_BASE_URL = "https://api.videogen.io";
export const VIDEOGEN_QUALITY_TIERS = ["LOW", "STANDARD", "HIGH", "MAX"] as const;
export type VideoGenQuality = (typeof VIDEOGEN_QUALITY_TIERS)[number];
export const VIDEOGEN_DEFAULT_QUALITY: VideoGenQuality = "STANDARD";

export type VideoGenFailureCode =
  | "not_configured"
  | "auth"
  | "plan"
  | "model_not_found"
  | "rate_limit"
  | "blocked"
  | "bad_request"
  | "timeout"
  | "network"
  | "bad_reply"
  | "server";

export interface VideoGenFailure {
  code: VideoGenFailureCode;
  httpStatus: number;
  message: string;
}

export interface VideoGenErrorBody {
  message?: unknown;
  error?: unknown;
  code?: unknown;
  requirement?: unknown;
}

export interface VideoGenFileSource {
  status?: string;
  url?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface VideoGenFileInfo {
  fileId?: string;
  /** Pre-signed upload URL returned by POST /v1/files/upload. */
  uploadUrl?: string;
  type?: string | null;
  downloadUrl?: string | null;
  downloadSource?: VideoGenFileSource | null;
  previewSource?: VideoGenFileSource | null;
  thumbnailSource?: VideoGenFileSource | null;
  hlsSource?: VideoGenFileSource | null;
  durationSeconds?: number | null;
}

export interface VideoGenToolResult {
  fileId?: string;
  type?: string;
  downloadUrl?: string | null;
  file?: VideoGenFileInfo | null;
}

export interface VideoGenExecution {
  toolExecutionId?: string;
  status?: string;
  results?: VideoGenToolResult[];
  error?: { message?: string; code?: string } | string | null;
}

export function videogenApiKey(): string | undefined {
  return (process.env.VIDEOGEN_API_KEY || "").trim() || undefined;
}

export function videogenBaseUrl(): string {
  return ((process.env.VIDEOGEN_BASE_URL || "").trim() || VIDEOGEN_DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export function isVideogenQuality(value: unknown): value is VideoGenQuality {
  return typeof value === "string" && (VIDEOGEN_QUALITY_TIERS as readonly string[]).includes(value);
}

export function videogenQuality(envName: string): VideoGenQuality {
  const raw = (process.env[envName] || "").trim().toUpperCase();
  return isVideogenQuality(raw) ? raw : VIDEOGEN_DEFAULT_QUALITY;
}

export function videogenPollMs(envName: string, fallback: number): number {
  const n = Number(process.env[envName]);
  return Number.isFinite(n) && n >= 5 ? Math.floor(n) : fallback;
}

export function videogenTimeoutMs(envName: string, fallback: number): number {
  const n = Number(process.env[envName]);
  return Number.isFinite(n) && n >= 100 ? Math.floor(n) : fallback;
}

/** Maps a project aspect ratio to the VideoGen width:height pair. */
export function aspectRatioForVideogen(aspectRatio: string): { width: number; height: number } {
  if (aspectRatio === "9:16") return { width: 9, height: 16 };
  if (aspectRatio === "1:1") return { width: 1, height: 1 };
  return { width: 16, height: 9 };
}

/** Short label such as "720p" for a known pixel size. */
export function resolutionLabel(width: number | null | undefined, height: number | null | undefined): string {
  if (!width || !height || width <= 0 || height <= 0) return "auto";
  const shortSide = Math.min(width, height);
  if (shortSide >= 2160) return "4K";
  if (shortSide >= 1080) return "1080p";
  return `${shortSide}p`;
}

export function shortDetail(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

export function hasPolicyWords(text: string): boolean {
  return /content\s*policy|safety|nsfw|sexual|violen|abusive|moderation|blocked|sensitive|prohibited|not allowed|policy/i.test(
    text,
  );
}

export function readVideoGenErrorDetail(body: VideoGenErrorBody | null): string {
  if (!body || typeof body !== "object") return "";
  const values = [
    body.message,
    body.error && typeof body.error === "object" ? (body.error as { message?: unknown }).message : body.error,
  ];
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return shortDetail(value);
  }
  return "";
}

function readErrorCode(body: VideoGenErrorBody | null): string {
  if (!body || typeof body !== "object") return "";
  if (typeof body.code === "string") return body.code;
  if (body.error && typeof body.error === "object") {
    const code = (body.error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

/** Turns a VideoGen HTTP failure into a short, safe message for the user. */
export function mapVideoGenHttpError(
  status: number,
  body: VideoGenErrorBody | null,
  kind: "image" | "video",
): VideoGenFailure {
  const name = VIDEOGEN_PROVIDER_NAME;
  const subject = kind === "image" ? "frame" : "clip";
  const promptLabel = kind === "image" ? "image prompt" : "video prompt";
  const detail = readVideoGenErrorDetail(body);
  const code = readErrorCode(body);
  const requirement = body && typeof body === "object" && body.requirement != null;

  if (status === 400 || status === 422) {
    if (hasPolicyWords(`${code} ${detail}`)) {
      return {
        code: "blocked",
        httpStatus: 422,
        message: `${name} refused this prompt. Change the scene ${promptLabel} and try again.`,
      };
    }
    return {
      code: "bad_request",
      httpStatus: 400,
      message: detail
        ? `${name} rejected the ${subject} request: ${detail}`
        : `${name} rejected the ${subject} request. Shorten or change the scene ${promptLabel}, then try again.`,
    };
  }
  if (status === 401) {
    return {
      code: "auth",
      httpStatus: 502,
      message: `${name} rejected the API key. Check VIDEOGEN_API_KEY in your project secrets.`,
    };
  }
  if (status === 402) {
    return {
      code: "plan",
      httpStatus: 502,
      message: `${name} says your account has no credit for this ${subject}. Add credit to your ${name} account, then try again.`,
    };
  }
  if (status === 403) {
    if (requirement || /credit|balance|plan|quota|subscription|billing|add-on|upgrade|not_authorized/i.test(`${code} ${detail}`)) {
      return {
        code: "plan",
        httpStatus: 502,
        message: `${name} says your account cannot pay for this ${subject}. Check your ${name} plan or credit, then try again.`,
      };
    }
    return {
      code: "auth",
      httpStatus: 502,
      message: `${name} refused the request for this account. Check VIDEOGEN_API_KEY and your ${name} account.`,
    };
  }
  if (status === 404) {
    return {
      code: "model_not_found",
      httpStatus: 502,
      message: `${name} could not find the ${subject} tool. Check VIDEOGEN_BASE_URL in your project secrets.`,
    };
  }
  if (status === 429) {
    if (code === "insufficient_credits" || /credit|balance/i.test(`${code} ${detail}`)) {
      return {
        code: "plan",
        httpStatus: 502,
        message: `${name} says your account has no credit for this ${subject}. Add credit to your ${name} account, then try again.`,
      };
    }
    return {
      code: "rate_limit",
      httpStatus: 429,
      message: `${name} usage limit reached. Wait a moment, then try again.`,
    };
  }
  if (status >= 500) {
    return {
      code: "server",
      httpStatus: 502,
      message: `${name} had a server error (HTTP ${status}). Try again in a moment.`,
    };
  }
  return {
    code: "server",
    httpStatus: 502,
    message: `${name} request failed (HTTP ${status})${detail ? `: ${detail}` : "."}`,
  };
}

/**
 * Reads the download URL and pixel size from a succeeded tool execution.
 * Results may carry the signed URL at the top level or inside the hydrated file.
 */
export function executionDownloadUrl(execution: VideoGenExecution | null): {
  url: string;
  width: number | null;
  height: number | null;
} {
  const results = Array.isArray(execution?.results) ? execution.results : [];
  for (const result of results) {
    if (!result || typeof result !== "object") continue;
    const file = result.file && typeof result.file === "object" ? result.file : null;
    const source = file?.downloadSource && typeof file.downloadSource === "object" ? file.downloadSource : null;
    const candidates = [result.downloadUrl, file?.downloadUrl, source?.url];
    for (const value of candidates) {
      if (typeof value === "string" && /^https?:\/\//i.test(value)) {
        return {
          url: value,
          width: typeof source?.width === "number" ? source.width : null,
          height: typeof source?.height === "number" ? source.height : null,
        };
      }
    }
  }
  return { url: "", width: null, height: null };
}

/**
 * Reads the display size from the first video track header (tkhd) in an MP4.
 * VideoGen can return null dimensions for generated video sources, so the
 * downloaded file is the reliable source of the clip size.
 */
export function mp4VideoDimensions(bytes: Uint8Array): { width: number | null; height: number | null } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const typeAt = (offset: number): string =>
    String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);

  interface Box {
    type: string;
    start: number;
    end: number;
  }

  const readBox = (offset: number, limit: number): Box | null => {
    if (offset + 8 > limit) return null;
    let size = view.getUint32(offset);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > limit) return null;
      size = view.getUint32(offset + 8) * 4294967296 + view.getUint32(offset + 12);
      headerSize = 16;
    } else if (size === 0) {
      size = limit - offset;
    }
    if (size < headerSize || offset + size > limit) return null;
    return { type: typeAt(offset + 4), start: offset + headerSize, end: offset + size };
  };

  const listBoxes = (start: number, limit: number): Box[] => {
    const boxes: Box[] = [];
    let offset = start;
    while (offset + 8 <= limit) {
      const box = readBox(offset, limit);
      if (!box) break;
      boxes.push(box);
      offset = box.end;
    }
    return boxes;
  };

  const moov = listBoxes(0, bytes.byteLength).find((box) => box.type === "moov");
  if (!moov) return { width: null, height: null };
  for (const trak of listBoxes(moov.start, moov.end)) {
    if (trak.type !== "trak") continue;
    const tkhd = listBoxes(trak.start, trak.end).find((box) => box.type === "tkhd");
    if (!tkhd || tkhd.end - tkhd.start < 8) continue;
    const width = Math.round(view.getUint32(tkhd.end - 8) / 65536);
    const height = Math.round(view.getUint32(tkhd.end - 4) / 65536);
    if (width > 0 && height > 0) return { width, height };
  }
  return { width: null, height: null };
}

export function executionErrorMessage(execution: VideoGenExecution | null): string {
  const error = execution?.error;
  if (typeof error === "string") return shortDetail(error);
  if (error && typeof error === "object" && typeof error.message === "string") return shortDetail(error.message);
  return "";
}
