import { clipDurationForScene } from "./clip-prompt.ts";
import {
  VIDEOGEN_PROVIDER_NAME,
  aspectRatioForVideogen,
  executionDownloadUrl,
  executionErrorMessage,
  hasPolicyWords,
  isVideogenQuality,
  mapVideoGenHttpError,
  mp4VideoDimensions,
  resolutionLabel,
  shortDetail,
  videogenApiKey,
  videogenBaseUrl,
  videogenPollMs,
  videogenQuality,
  videogenTimeoutMs,
  type VideoGenErrorBody,
  type VideoGenQuality,
  type VideoGenExecution,
  type VideoGenFailureCode,
  type VideoGenFileInfo,
  type VideoGenFileSource,
} from "./videogen.ts";

/**
 * Storyboard video clip provider: VideoGen image-to-video.
 *
 * This module is server-only. It reads VIDEOGEN_API_KEY from the server
 * environment and sends it only to https://api.videogen.io.
 *
 * Flow: upload the scene key frame to VideoGen, submit a generate-video-clip
 * tool call with the scene's continuity-locked video prompt, poll the tool
 * execution until it finishes, then download the MP4 so the app can save it in
 * Supabase Storage. Every failure becomes a VideoProviderError with a short,
 * safe message.
 */

export { clipDurationForScene, clipPromptForScene } from "./clip-prompt.ts";

export type VideoProvider = "videogen";

export type VideoErrorCode = VideoGenFailureCode;

/** A failure from the video provider. The message is safe to show to the user. */
export class VideoProviderError extends Error {
  readonly provider: VideoProvider = "videogen";
  readonly code: VideoErrorCode;
  readonly httpStatus: number;

  constructor(message: string, code: VideoErrorCode, httpStatus = 502) {
    super(message);
    this.name = "VideoProviderError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export const VIDEO_PROVIDER_NAME = VIDEOGEN_PROVIDER_NAME;
export const MAX_CLIP_BYTES = 50 * 1024 * 1024;

const SOURCE_KEYS: (keyof VideoGenFileInfo)[] = [
  "downloadSource",
  "previewSource",
  "thumbnailSource",
  "hlsSource",
];

const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const ALLOWED_VIDEO_MIME = new Set(["video/mp4", "video/webm"]);

function apiKey(): string | undefined {
  return videogenApiKey();
}

function pollMs(): number {
  return videogenPollMs("VIDEOGEN_VIDEO_POLL_MS", 3000);
}

function overallTimeoutMs(): number {
  return videogenTimeoutMs("VIDEO_TIMEOUT_MS", 300_000);
}

/** True when the video clip provider is configured. VideoGen makes the clips. */
export function videoProviderConfigured(): boolean {
  return Boolean(apiKey());
}

/** Provider label and setup state for the Storyboard tab. */
export function videoProviderInfo(): { name: string; configured: boolean } {
  return { name: VIDEO_PROVIDER_NAME, configured: videoProviderConfigured() };
}

function timeoutError(): VideoProviderError {
  return new VideoProviderError(`${VIDEO_PROVIDER_NAME} did not finish in time. Try again.`, "timeout", 504);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function imageExtension(mimeType: string): string {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpg";
}

function detectVideoMimeType(contentType: string | null, bytes: Uint8Array): string | null {
  const fromHeader = (contentType || "").split(";")[0].trim().toLowerCase();
  if (ALLOWED_VIDEO_MIME.has(fromHeader)) return fromHeader;
  // Fall back to magic bytes when the download host sends a generic content type.
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return "video/mp4";
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "video/webm";
  }
  return null;
}

function readClipBytes(
  bytes: Uint8Array,
  contentType: string | null,
): { bytes: Uint8Array; mimeType: string } {
  const name = VIDEO_PROVIDER_NAME;
  if (bytes.byteLength === 0) {
    throw new VideoProviderError(`${name} returned an empty video. Try again.`, "bad_reply", 502);
  }
  if (bytes.byteLength > MAX_CLIP_BYTES) {
    throw new VideoProviderError(
      "The generated clip is larger than 50 MB, so it was not saved. Try again.",
      "bad_reply",
      502,
    );
  }
  const mimeType = detectVideoMimeType(contentType, bytes);
  if (!mimeType) {
    throw new VideoProviderError(
      `${name} returned a file that is not an MP4 or WebM video. Try again.`,
      "bad_reply",
      502,
    );
  }
  return { bytes, mimeType };
}

function sourceStatus(file: VideoGenFileInfo | null, key: keyof VideoGenFileInfo): string {
  const source = file ? (file[key] as VideoGenFileSource | null | undefined) : null;
  return source && typeof source.status === "string" ? source.status : "";
}

function hasReadySource(file: VideoGenFileInfo | null): boolean {
  return SOURCE_KEYS.some((key) => sourceStatus(file, key) === "ready");
}

function hasFailedSource(file: VideoGenFileInfo | null): boolean {
  return SOURCE_KEYS.some((key) => sourceStatus(file, key) === "failed");
}

export interface VideoClipInput {
  imageBytes: Uint8Array;
  imageMimeType: string;
  prompt: string;
  durationSec: number;
  aspectRatio?: string;
  /** Quality tier for this clip. Falls back to VIDEOGEN_VIDEO_QUALITY when omitted. */
  quality?: VideoGenQuality;
}

export interface VideoClipResult {
  bytes: Uint8Array;
  mimeType: string;
  model: string;
  provider: VideoProvider;
  durationSec: number;
  resolution: string;
}

/**
 * Makes one image-to-video clip from a scene key frame and video prompt.
 * The caller saves the video bytes in Supabase Storage. No key is ever put in an error message.
 */
export async function generateVideoClip(input: VideoClipInput): Promise<VideoClipResult> {
  const prompt = (input.prompt || "").trim();
  if (!prompt) {
    throw new VideoProviderError(
      "This scene has no video prompt. Write one before you generate a clip.",
      "bad_request",
      400,
    );
  }
  if (!input.imageBytes || input.imageBytes.byteLength === 0) {
    throw new VideoProviderError(
      "This scene has no key frame image. Generate a key frame first.",
      "bad_request",
      400,
    );
  }
  const imageMimeType = (input.imageMimeType || "").toLowerCase();
  if (!ALLOWED_IMAGE_MIME.has(imageMimeType)) {
    throw new VideoProviderError(
      "The key frame must be a JPEG, PNG, or WebP image. Generate the key frame again.",
      "bad_request",
      400,
    );
  }

  const key = apiKey();
  if (!key) {
    throw new VideoProviderError(
      "Video clip generation is not set up yet. Add VIDEOGEN_API_KEY to your project secrets, then try again.",
      "not_configured",
      503,
    );
  }

  const base = videogenBaseUrl();
  const quality =
    input.quality && isVideogenQuality(input.quality)
      ? input.quality
      : videogenQuality("VIDEOGEN_VIDEO_QUALITY");
  const model = `videogen:${quality.toLowerCase()}`;
  const durationSec = clipDurationForScene(input.durationSec);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), overallTimeoutMs());
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const name = VIDEO_PROVIDER_NAME;

  const readBody = async (res: Response): Promise<VideoGenErrorBody | null> => {
    try {
      return (await res.json()) as VideoGenErrorBody;
    } catch {
      return null;
    }
  };

  const send = async (
    url: string,
    init: RequestInit,
  ): Promise<{ status: number; ok: boolean; body: (VideoGenErrorBody & VideoGenExecution & VideoGenFileInfo) | null }> => {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    } catch {
      if (controller.signal.aborted) throw timeoutError();
      throw new VideoProviderError(
        `Could not reach ${name}. Check your network connection and try again.`,
        "network",
        502,
      );
    }
    const body = (await readBody(res)) as (VideoGenErrorBody & VideoGenExecution & VideoGenFileInfo) | null;
    return { status: res.status, ok: res.ok, body };
  };

  try {
    // 1. Ask VideoGen for an upload ticket, then PUT the exact key frame bytes.
    const ticket = await send(`${base}/v1/files/upload`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        displayName: `key-frame.${imageExtension(imageMimeType)}`,
        type: "IMAGE",
        isTemporary: true,
      }),
    });
    if (!ticket.ok) {
      const failure = mapVideoGenHttpError(ticket.status, ticket.body, "video");
      throw new VideoProviderError(failure.message, failure.code, failure.httpStatus);
    }
    const fileId = ticket.body && typeof ticket.body.fileId === "string" ? ticket.body.fileId : "";
    const uploadUrl = ticket.body && typeof ticket.body.uploadUrl === "string" ? ticket.body.uploadUrl : "";
    if (!fileId || !uploadUrl) {
      throw new VideoProviderError(`${name} did not return an upload ticket for the key frame. Try again.`, "bad_reply", 502);
    }

    // Copy into an exact-size ArrayBuffer. A Uint8Array view can sit inside a larger
    // buffer (for example a pooled Buffer), and the upload must match the exact bytes.
    const uploadBody = new ArrayBuffer(input.imageBytes.byteLength);
    new Uint8Array(uploadBody).set(input.imageBytes);

    let putRes: Response;
    try {
      // The ticket URL is pre-signed, so the API key is not sent with the bytes.
      putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": imageMimeType },
        body: uploadBody,
        signal: controller.signal,
        cache: "no-store",
      });
    } catch {
      if (controller.signal.aborted) throw timeoutError();
      throw new VideoProviderError(
        `${name} could not be reached to upload the key frame. Check your network connection and try again.`,
        "network",
        502,
      );
    }
    if (!putRes.ok) {
      let detail = "";
      try {
        detail = shortDetail(await putRes.text());
      } catch {
        // ignore
      }
      throw new VideoProviderError(
        detail
          ? `${name} could not accept the key frame for clip generation: ${detail}`
          : `${name} could not accept the key frame for clip generation (HTTP ${putRes.status}). Try again.`,
        "server",
        502,
      );
    }

    // 2. Poll the file until VideoGen finishes processing it. Hydrate attaches the
    // signed sources, so readiness is only visible through the hydrate endpoint.
    let delay = pollMs();
    for (;;) {
      const hydrate = await send(`${base}/v1/files/${encodeURIComponent(fileId)}/hydrate`, {
        method: "POST",
        headers,
      });
      if (!hydrate.ok) {
        if (hydrate.status === 429 || hydrate.status >= 500) {
          delay = Math.min(delay * 2, 15_000);
          continue;
        }
        const failure = mapVideoGenHttpError(hydrate.status, hydrate.body, "video");
        throw new VideoProviderError(failure.message, failure.code, failure.httpStatus);
      }
      const file = hydrate.body as VideoGenFileInfo | null;
      if (hasReadySource(file)) break;
      if (hasFailedSource(file)) {
        throw new VideoProviderError(
          `${name} could not process the key frame. Generate the key frame again, then try again.`,
          "server",
          502,
        );
      }
      await wait(delay, controller.signal);
      delay = pollMs();
    }

    // 3. Submit the image-to-video clip with the key frame as the opening frame.
    const submit = await send(`${base}/v1/tools/generate-video-clip`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt,
        startFrameFileId: fileId,
        durationSeconds: durationSec,
        aspectRatio: aspectRatioForVideogen(input.aspectRatio ?? "16:9"),
        quality,
        generateAudio: false,
      }),
    });
    if (!submit.ok) {
      const failure = mapVideoGenHttpError(submit.status, submit.body, "video");
      throw new VideoProviderError(failure.message, failure.code, failure.httpStatus);
    }
    const executionId =
      submit.body && typeof submit.body.toolExecutionId === "string" ? submit.body.toolExecutionId : "";
    if (!executionId) {
      throw new VideoProviderError(`${name} did not return a task ID. Try again.`, "bad_reply", 502);
    }

    // 4. Poll the tool execution until it succeeds or fails.
    let execution: VideoGenExecution | null = submit.body;
    delay = pollMs();
    for (;;) {
      const status = typeof execution?.status === "string" ? execution.status : "";
      if (status === "succeeded") break;
      if (status === "failed" || status === "cancelled") {
        const detail = executionErrorMessage(execution);
        if (hasPolicyWords(detail)) {
          throw new VideoProviderError(
            `${name} refused this prompt. Change the scene video prompt and try again.`,
            "blocked",
            422,
          );
        }
        throw new VideoProviderError(
          `${name} could not generate this clip${detail ? `: ${detail}` : "."} Try again.`,
          "server",
          502,
        );
      }
      await wait(delay, controller.signal);
      const poll = await send(`${base}/v1/tools/executions/${encodeURIComponent(executionId)}`, {
        method: "GET",
        headers,
      });
      if (!poll.ok) {
        if (poll.status === 429 || poll.status >= 500) {
          // Keep polling through rate limits and server hiccups.
          delay = Math.min(delay * 2, 15_000);
          continue;
        }
        if (poll.status === 404) {
          throw new VideoProviderError(
            `${name} could not find the result for clip task ${executionId}. Try generating the clip again.`,
            "bad_reply",
            502,
          );
        }
        const failure = mapVideoGenHttpError(poll.status, poll.body, "video");
        throw new VideoProviderError(failure.message, failure.code, failure.httpStatus);
      }
      execution = poll.body;
      delay = pollMs();
    }

    const { url: outputUrl, width: apiWidth, height: apiHeight } = executionDownloadUrl(execution);
    if (!outputUrl) {
      throw new VideoProviderError(`${name} finished without a video. Try again.`, "bad_reply", 502);
    }

    let res: Response;
    try {
      // The output link is signed, so the API key is not sent to the file host.
      res = await fetch(outputUrl, { signal: controller.signal, cache: "no-store" });
    } catch {
      if (controller.signal.aborted) throw timeoutError();
      throw new VideoProviderError(
        `${name} made the clip, but it could not be downloaded. Try again.`,
        "network",
        502,
      );
    }
    if (!res.ok) {
      throw new VideoProviderError(
        `${name} made the clip, but it could not be downloaded (HTTP ${res.status}). Try again.`,
        "bad_reply",
        502,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      if (controller.signal.aborted) throw timeoutError();
      throw new VideoProviderError(
        `${name} made the clip, but it could not be downloaded. Try again.`,
        "network",
        502,
      );
    }
    const checked = readClipBytes(bytes, res.headers.get("content-type"));
    // VideoGen often returns null width/height for generated video sources.
    // Read the real size from the downloaded MP4 track header instead.
    const size = apiWidth && apiHeight ? { width: apiWidth, height: apiHeight } : mp4VideoDimensions(checked.bytes);
    return {
      ...checked,
      model,
      provider: "videogen",
      durationSec,
      resolution: resolutionLabel(size.width, size.height),
    };
  } catch (err) {
    if (err instanceof VideoProviderError) throw err;
    if (controller.signal.aborted) throw timeoutError();
    throw new VideoProviderError(
      `${name} request failed: ${err instanceof Error && err.message ? shortDetail(err.message) : "unknown error"}`,
      "server",
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}
