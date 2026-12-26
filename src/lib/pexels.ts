import { resolutionLabel, shortDetail } from "./videogen.ts";

/**
 * Storyboard stock media provider: Pexels photos and videos.
 *
 * This module is server-only. It reads PEXELS_API_KEY from the server
 * environment and sends it only to https://api.pexels.com as an Authorization
 * header (no Bearer prefix, per the Pexels API docs).
 *
 * Stock photos can be used as scene key frames. Stock videos can be used as
 * scene clips when the scene does not need AI image-to-video. Stock media does
 * not use the continuity lock, because Pexels needs a short keyword query, not
 * a long prompt.
 * Every failure becomes a StockProviderError with a short, safe message.
 */

export type StockProvider = "pexels";

export type StockErrorCode =
  | "not_configured"
  | "auth"
  | "rate_limit"
  | "no_results"
  | "bad_request"
  | "timeout"
  | "network"
  | "bad_reply"
  | "server";

/** A failure from the stock media provider. The message is safe to show to the user. */
export class StockProviderError extends Error {
  readonly provider: StockProvider = "pexels";
  readonly code: StockErrorCode;
  readonly httpStatus: number;

  constructor(message: string, code: StockErrorCode, httpStatus = 502) {
    super(message);
    this.name = "StockProviderError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export const PEXELS_PROVIDER_NAME = "Pexels";
export const PEXELS_DEFAULT_BASE_URL = "https://api.pexels.com";
export const MAX_STOCK_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_STOCK_VIDEO_BYTES = 50 * 1024 * 1024;

function pexelsKey(): string | undefined {
  return (process.env.PEXELS_API_KEY || "").trim() || undefined;
}

function pexelsBase(): string {
  return ((process.env.PEXELS_BASE_URL || "").trim() || PEXELS_DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function timeoutMs(): number {
  const n = Number(process.env.STOCK_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 100 ? Math.floor(n) : 90_000;
}

/** True when Pexels stock photos and videos are configured. */
export function pexelsConfigured(): boolean {
  return Boolean(pexelsKey());
}

/** Provider label and setup state for the Storyboard tab. */
export function pexelsProviderInfo(): { name: string; configured: boolean } {
  return { name: PEXELS_PROVIDER_NAME, configured: pexelsConfigured() };
}

/** Turns a long scene prompt into a short Pexels keyword query. */
export function stockSearchQuery(text: string, fallback = ""): string {
  const clean = (value: string): string =>
    value
      .replace(/continuity\s*locks?:[\s\S]*$/i, " ")
      .replace(/aspect\s*ratio\s*\d+\s*:\s*\d+/gi, " ")
      .replace(/[^\p{L}\p{N}\s'-]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const pick = (value: string): string => value.split(" ").slice(0, 10).join(" ").slice(0, 100).trim();
  const fromText = pick(clean(text));
  if (fromText) return fromText;
  return pick(clean(fallback));
}

function orientationFor(aspectRatio: string): string {
  if (aspectRatio === "9:16") return "portrait";
  if (aspectRatio === "1:1") return "square";
  return "landscape";
}

function pexelsError(status: number, body: unknown): StockProviderError {
  const name = PEXELS_PROVIDER_NAME;
  let detail = "";
  if (body && typeof body === "object") {
    const value = (body as Record<string, unknown>).error ?? (body as Record<string, unknown>).message;
    if (typeof value === "string") detail = shortDetail(value);
  }
  if (status === 401 || status === 403) {
    return new StockProviderError(
      `${name} rejected the API key. Check PEXELS_API_KEY in your project secrets.`,
      "auth",
      502,
    );
  }
  if (status === 404) {
    return new StockProviderError(`${name} could not find that stock result. Try again.`, "bad_reply", 502);
  }
  if (status === 429) {
    return new StockProviderError(`${name} usage limit reached. Wait a moment, then try again.`, "rate_limit", 429);
  }
  if (status >= 500) {
    return new StockProviderError(`${name} had a server error (HTTP ${status}). Try again in a moment.`, "server", 502);
  }
  return new StockProviderError(
    `${name} request failed (HTTP ${status})${detail ? `: ${detail}` : "."}`,
    "server",
    502,
  );
}

async function sendPexels(
  url: string,
  headers: HeadersInit,
  signal: AbortSignal,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", headers, signal, cache: "no-store" });
  } catch {
    if (signal.aborted) throw timeoutError();
    throw new StockProviderError(
      `Could not reach ${PEXELS_PROVIDER_NAME}. Check your network connection and try again.`,
      "network",
      502,
    );
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) throw pexelsError(res.status, body);
  if (!body || typeof body !== "object") {
    throw new StockProviderError(`${PEXELS_PROVIDER_NAME} returned a reply that could not be read. Try again.`, "bad_reply", 502);
  }
  return body;
}

function timeoutError(): StockProviderError {
  return new StockProviderError(`${PEXELS_PROVIDER_NAME} did not finish in time. Try again.`, "timeout", 504);
}

const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const ALLOWED_VIDEO_MIME = new Set(["video/mp4", "video/webm"]);

function detectImageMime(contentType: string | null, bytes: Uint8Array): string | null {
  const fromHeader = (contentType || "").split(";")[0].trim().toLowerCase();
  const normalized = fromHeader === "image/jpg" ? "image/jpeg" : fromHeader;
  if (ALLOWED_IMAGE_MIME.has(normalized)) return normalized;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function detectVideoMime(contentType: string | null, bytes: Uint8Array): string | null {
  const fromHeader = (contentType || "").split(";")[0].trim().toLowerCase();
  if (ALLOWED_VIDEO_MIME.has(fromHeader)) return fromHeader;
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return "video/mp4";
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "video/webm";
  }
  return null;
}

async function downloadFile(
  url: string,
  signal: AbortSignal,
  kind: "image" | "video",
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  let res: Response;
  try {
    // Pexels file links are public, so the API key is not sent with the download.
    res = await fetch(url, { signal, cache: "no-store" });
  } catch {
    if (signal.aborted) throw timeoutError();
    throw new StockProviderError(
      `${PEXELS_PROVIDER_NAME} made the match, but it could not be downloaded. Try again.`,
      "network",
      502,
    );
  }
  if (!res.ok) {
    throw new StockProviderError(
      `${PEXELS_PROVIDER_NAME} could not download the stock ${kind} (HTTP ${res.status}). Try again.`,
      "bad_reply",
      502,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch {
    if (signal.aborted) throw timeoutError();
    throw new StockProviderError(
      `${PEXELS_PROVIDER_NAME} could not download the stock ${kind}. Try again.`,
      "network",
      502,
    );
  }
  if (bytes.byteLength === 0) {
    throw new StockProviderError(`${PEXELS_PROVIDER_NAME} returned an empty ${kind}. Try again.`, "bad_reply", 502);
  }
  if (kind === "image") {
    if (bytes.byteLength > MAX_STOCK_IMAGE_BYTES) {
      throw new StockProviderError("The stock photo is larger than 10 MB, so it was not saved. Try another scene or try again.", "bad_reply", 502);
    }
    const mimeType = detectImageMime(res.headers.get("content-type"), bytes);
    if (!mimeType) {
      throw new StockProviderError(`${PEXELS_PROVIDER_NAME} returned a file that is not a JPEG, PNG, or WebP image. Try again.`, "bad_reply", 502);
    }
    return { bytes, mimeType };
  }
  if (bytes.byteLength > MAX_STOCK_VIDEO_BYTES) {
    throw new StockProviderError("The stock video is larger than 50 MB, so it was not saved. Try again.", "bad_reply", 502);
  }
  const mimeType = detectVideoMime(res.headers.get("content-type"), bytes);
  if (!mimeType) {
    throw new StockProviderError(`${PEXELS_PROVIDER_NAME} returned a file that is not an MP4 or WebM video. Try again.`, "bad_reply", 502);
  }
  return { bytes, mimeType };
}

interface PexelsPhoto {
  id?: number;
  url?: string;
  photographer?: string;
  alt?: string;
  src?: Record<string, unknown>;
}

interface PexelsVideoFile {
  id?: number;
  quality?: string;
  file_type?: string;
  width?: number | null;
  height?: number | null;
  link?: string;
}

interface PexelsVideo {
  id?: number;
  url?: string;
  duration?: number;
  user?: { name?: string };
  video_files?: PexelsVideoFile[];
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

function photoDownloadUrl(photo: PexelsPhoto): string {
  const src = photo.src && typeof photo.src === "object" ? photo.src : {};
  for (const key of ["large2x", "large", "original"]) {
    const value = src[key];
    if (isHttpUrl(value)) return value;
  }
  return "";
}

function pickVideoFile(video: PexelsVideo): PexelsVideoFile | null {
  const files = (Array.isArray(video.video_files) ? video.video_files : []).filter(
    (file): file is PexelsVideoFile =>
      Boolean(file) &&
      isHttpUrl(file.link) &&
      typeof file.file_type === "string" &&
      file.file_type.toLowerCase() === "video/mp4" &&
      typeof file.width === "number" &&
      typeof file.height === "number" &&
      file.width > 0 &&
      file.height > 0,
  );
  if (files.length === 0) return null;
  const score = (file: PexelsVideoFile): number => {
    const shortSide = Math.min(file.width ?? 0, file.height ?? 0);
    if (shortSide <= 1080) return -Math.abs(shortSide - 720);
    return -10_000 - shortSide;
  };
  return [...files].sort((a, b) => score(b) - score(a))[0];
}

export interface StockImageInput {
  query: string;
  aspectRatio: string;
}

export interface StockImageResult {
  bytes: Uint8Array;
  mimeType: string;
  model: string;
  provider: StockProvider;
  credit: string;
}

/** Finds one Pexels stock photo for a scene and downloads its bytes. */
export async function generateStockImage(input: StockImageInput): Promise<StockImageResult> {
  const query = (input.query || "").trim();
  if (!query) {
    throw new StockProviderError("This scene has no image prompt. Write one before you find a stock photo.", "bad_request", 400);
  }
  const key = pexelsKey();
  if (!key) {
    throw new StockProviderError(
      "Stock photos are not set up yet. Add PEXELS_API_KEY to your project secrets, then try again.",
      "not_configured",
      503,
    );
  }
  const searchQuery = stockSearchQuery(query);
  if (!searchQuery) {
    throw new StockProviderError("This scene has no usable keywords for a stock photo. Write an image prompt first.", "bad_request", 400);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const params = new URLSearchParams({
      query: searchQuery,
      orientation: orientationFor(input.aspectRatio),
      per_page: "5",
    });
    const body = (await sendPexels(
      `${pexelsBase()}/v1/search?${params.toString()}`,
      { Authorization: key, Accept: "application/json" },
      controller.signal,
    )) as { photos?: PexelsPhoto[] };
    const photos = Array.isArray(body.photos) ? body.photos : [];
    const photo = photos.find((item) => photoDownloadUrl(item));
    if (!photo) {
      throw new StockProviderError(
        `${PEXELS_PROVIDER_NAME} found no stock photo for this scene. Change the image prompt and try again.`,
        "no_results",
        422,
      );
    }
    const url = photoDownloadUrl(photo);
    const downloaded = await downloadFile(url, controller.signal, "image");
    const by = typeof photo.photographer === "string" && photo.photographer ? photo.photographer : "Pexels";
    const page = isHttpUrl(photo.url) ? ` (${photo.url})` : "";
    return { ...downloaded, model: "pexels", provider: "pexels", credit: `Photo by ${by} on Pexels${page}` };
  } catch (err) {
    if (err instanceof StockProviderError) throw err;
    if (controller.signal.aborted) throw timeoutError();
    throw new StockProviderError(
      `${PEXELS_PROVIDER_NAME} request failed: ${err instanceof Error && err.message ? shortDetail(err.message) : "unknown error"}`,
      "server",
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface StockVideoInput {
  query: string;
  aspectRatio: string;
  targetDurationSec: number;
}

export interface StockVideoResult {
  bytes: Uint8Array;
  mimeType: string;
  model: string;
  provider: StockProvider;
  credit: string;
  durationSec: number;
  resolution: string;
}

/** Finds one Pexels stock video for a scene and downloads its bytes. */
export async function generateStockVideo(input: StockVideoInput): Promise<StockVideoResult> {
  const query = (input.query || "").trim();
  if (!query) {
    throw new StockProviderError("This scene has no video prompt. Write one before you find a stock video.", "bad_request", 400);
  }
  const key = pexelsKey();
  if (!key) {
    throw new StockProviderError(
      "Stock videos are not set up yet. Add PEXELS_API_KEY to your project secrets, then try again.",
      "not_configured",
      503,
    );
  }
  const searchQuery = stockSearchQuery(query);
  if (!searchQuery) {
    throw new StockProviderError("This scene has no usable keywords for a stock video. Write a video prompt first.", "bad_request", 400);
  }
  const target = Number.isFinite(input.targetDurationSec) && input.targetDurationSec > 0 ? input.targetDurationSec : 5;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const params = new URLSearchParams({
      query: searchQuery,
      orientation: orientationFor(input.aspectRatio),
      per_page: "8",
    });
    const body = (await sendPexels(
      `${pexelsBase()}/v1/videos/search?${params.toString()}`,
      { Authorization: key, Accept: "application/json" },
      controller.signal,
    )) as { videos?: PexelsVideo[] };
    const videos = (Array.isArray(body.videos) ? body.videos : []).filter((video) => pickVideoFile(video));
    if (videos.length === 0) {
      throw new StockProviderError(
        `${PEXELS_PROVIDER_NAME} found no stock video for this scene. Change the video prompt and try again.`,
        "no_results",
        422,
      );
    }
    const durationOf = (video: PexelsVideo): number =>
      typeof video.duration === "number" && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : target;
    // Prefer the shortest clip that still covers the scene, then the closest shorter clip.
    const score = (video: PexelsVideo): number => {
      const d = durationOf(video);
      return d >= target ? d - target : 1000 + (target - d);
    };
    const video = [...videos].sort((a, b) => score(a) - score(b))[0];
    const file = pickVideoFile(video);
    if (!file || !isHttpUrl(file.link)) {
      throw new StockProviderError(
        `${PEXELS_PROVIDER_NAME} found no usable stock video file for this scene. Try again.`,
        "no_results",
        422,
      );
    }
    const downloaded = await downloadFile(file.link, controller.signal, "video");
    const by = video.user && typeof video.user.name === "string" && video.user.name ? video.user.name : "Pexels";
    const page = isHttpUrl(video.url) ? ` (${video.url})` : "";
    // The clip table keeps clip length between 1 and 60 seconds.
    const durationSec = Math.min(60, Math.max(1, Math.round(durationOf(video))));
    return {
      ...downloaded,
      model: "pexels",
      provider: "pexels",
      credit: `Video by ${by} on Pexels${page}`,
      durationSec,
      resolution: resolutionLabel(file.width, file.height),
    };
  } catch (err) {
    if (err instanceof StockProviderError) throw err;
    if (controller.signal.aborted) throw timeoutError();
    throw new StockProviderError(
      `${PEXELS_PROVIDER_NAME} request failed: ${err instanceof Error && err.message ? shortDetail(err.message) : "unknown error"}`,
      "server",
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}

