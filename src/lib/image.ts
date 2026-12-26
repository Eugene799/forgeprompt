import type { AspectRatio } from "./types";
import {
  VIDEOGEN_PROVIDER_NAME,
  aspectRatioForVideogen,
  executionDownloadUrl,
  executionErrorMessage,
  hasPolicyWords,
  mapVideoGenHttpError,
  readVideoGenErrorDetail,
  shortDetail,
  videogenApiKey,
  videogenBaseUrl,
  videogenPollMs,
  videogenQuality,
  videogenTimeoutMs,
  type VideoGenErrorBody,
  type VideoGenExecution,
  type VideoGenFailureCode,
} from "./videogen.ts";

/**
 * Storyboard frame image provider: VideoGen (AI) or Cloudflare Workers AI.
 *
 * This module is server-only. It reads VIDEOGEN_API_KEY from the server
 * environment and sends it only to https://api.videogen.io as an Authorization header.
 * Never import this file from a "use client" component.
 *
 * Flow: submit one generate-image tool call, poll the tool execution until it
 * finishes, then download the image bytes so the app can save them in Supabase
 * Storage. Every failure becomes an ImageProviderError with a short, safe message.
 */

export type ImageProvider = "videogen" | "cloudflare";

export type ImageErrorCode = VideoGenFailureCode;

/** A failure from the image provider. The message is safe to show to the user. */
export class ImageProviderError extends Error {
  readonly provider: ImageProvider;
  readonly code: ImageErrorCode;
  readonly httpStatus: number;

  constructor(message: string, code: ImageErrorCode, httpStatus = 502, provider: ImageProvider = "videogen") {
    super(message);
    this.name = "ImageProviderError";
    this.provider = provider;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export const IMAGE_PROVIDER_NAME = VIDEOGEN_PROVIDER_NAME;
export const CLOUDFLARE_IMAGE_PROVIDER_NAME = "Cloudflare Workers AI";
export const CLOUDFLARE_DEFAULT_MODEL = "@cf/black-forest-labs/flux-1-schnell";
export const CLOUDFLARE_DEFAULT_ACCOUNT_ID = "c90c05618514fcf4806369023473a1cc";
export const MAX_FRAME_BYTES = 10 * 1024 * 1024;

function cloudflareToken(): string | undefined {
  return (process.env.CLOUDFLARE_API_TOKEN || "").trim() || undefined;
}

function cloudflareAccountId(): string {
  return (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim() || CLOUDFLARE_DEFAULT_ACCOUNT_ID;
}

function cloudflareModel(): string {
  return (process.env.CLOUDFLARE_IMAGE_MODEL || "").trim() || CLOUDFLARE_DEFAULT_MODEL;
}

function preferredProvider(): ImageProvider {
  const pref = (process.env.IMAGE_PROVIDER || "").trim().toLowerCase();
  if (pref === "cloudflare" || pref === "videogen") return pref;
  if (videogenApiKey()) return "videogen";
  return cloudflareToken() ? "cloudflare" : "videogen";
}

function activeProviderName(provider: ImageProvider): string {
  return provider === "cloudflare" ? CLOUDFLARE_IMAGE_PROVIDER_NAME : IMAGE_PROVIDER_NAME;
}

/** True when the active image provider is configured. */
export function imageProviderConfigured(): boolean {
  const provider = preferredProvider();
  if (provider === "cloudflare") return Boolean(cloudflareToken());
  return Boolean(videogenApiKey());
}

/** Provider label and setup state for the Storyboard tab. */
export function imageProviderInfo(): { name: string; configured: boolean } {
  const provider = preferredProvider();
  return { name: activeProviderName(provider), configured: imageProviderConfigured() };
}

function timeoutError(provider: ImageProvider = "videogen"): ImageProviderError {
  const name = activeProviderName(provider);
  return new ImageProviderError(`${name} did not finish in time. Try again.`, "timeout", 504, provider);
}

function cloudflareError(status: number, detail: string): ImageProviderError {
  if (status === 401 || status === 403) {
    return new ImageProviderError(
      `${CLOUDFLARE_IMAGE_PROVIDER_NAME} rejected the API token. Check CLOUDFLARE_API_TOKEN in your project secrets.`,
      "auth",
      502,
      "cloudflare",
    );
  }
  if (status === 429) {
    return new ImageProviderError(
      `${CLOUDFLARE_IMAGE_PROVIDER_NAME} usage limit reached. Wait a moment, then try again.`,
      "rate_limit",
      429,
      "cloudflare",
    );
  }
  if (/nsfw|safety|content.?policy|blocked/i.test(detail)) {
    return new ImageProviderError(
      `${CLOUDFLARE_IMAGE_PROVIDER_NAME} refused this prompt. Change the scene image prompt and try again.`,
      "blocked",
      422,
      "cloudflare",
    );
  }
  return new ImageProviderError(
    detail
      ? `${CLOUDFLARE_IMAGE_PROVIDER_NAME} request failed: ${detail}`
      : `${CLOUDFLARE_IMAGE_PROVIDER_NAME} request failed (HTTP ${status}). Try again.`,
    "server",
    502,
    "cloudflare",
  );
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

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

function detectMimeType(contentType: string | null, bytes: Uint8Array): string | null {
  const fromHeader = (contentType || "").split(";")[0].trim().toLowerCase();
  const normalized = fromHeader === "image/jpg" ? "image/jpeg" : fromHeader;
  if (ALLOWED_MIME.has(normalized)) return normalized;
  // Fall back to magic bytes when the download host sends a generic content type.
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

function readImageBytes(
  bytes: Uint8Array,
  contentType: string | null,
  provider: ImageProvider,
): { bytes: Uint8Array; mimeType: string } {
  const name = activeProviderName(provider);
  if (bytes.byteLength === 0) {
    throw new ImageProviderError(`${name} returned an empty image. Try again.`, "bad_reply", 502, provider);
  }
  if (bytes.byteLength > MAX_FRAME_BYTES) {
    throw new ImageProviderError(
      "The generated image is larger than 10 MB, so it was not saved. Try again.",
      "bad_reply",
      502,
      provider,
    );
  }
  const mimeType = detectMimeType(contentType, bytes);
  if (!mimeType) {
    throw new ImageProviderError(
      `${name} returned a file that is not a JPEG, PNG, or WebP image. Try again.`,
      "bad_reply",
      502,
      provider,
    );
  }
  return { bytes, mimeType };
}

function responseDetail(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const data = body as Record<string, unknown>;
  const first = Array.isArray(data.errors) ? data.errors[0] : undefined;
  const firstMessage = first && typeof first === "object" ? (first as Record<string, unknown>).message : undefined;
  for (const value of [firstMessage, data.error, data.message]) {
    if (typeof value === "string" && value) return value;
  }
  return "";
}

export interface FrameImageInput {
  prompt: string;
  aspectRatio: AspectRatio | string;
}

export interface FrameImageResult {
  bytes: Uint8Array;
  mimeType: string;
  model: string;
  provider: ImageProvider;
}

async function generateFrameImageCloudflare(input: FrameImageInput, prompt: string): Promise<FrameImageResult> {
  const token = cloudflareToken();
  if (!token) {
    throw new ImageProviderError(
      "Frame generation is not set up yet. Add CLOUDFLARE_API_TOKEN to your project secrets, then try again.",
      "not_configured",
      503,
      "cloudflare",
    );
  }
  const accountId = cloudflareAccountId();
  const model = cloudflareModel();
  const timeoutMs = videogenTimeoutMs("IMAGE_TIMEOUT_MS", 120_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "image/*,application/json",
        },
        body: JSON.stringify({ prompt }),
        signal: controller.signal,
        cache: "no-store",
      });
    } catch {
      if (controller.signal.aborted) throw timeoutError("cloudflare");
      throw new ImageProviderError(
        `${CLOUDFLARE_IMAGE_PROVIDER_NAME} could not be reached. Check your network connection and try again.`,
        "network",
        502,
        "cloudflare",
      );
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();

    // Some Cloudflare endpoints (and the integration wrapper) return base64 JSON.
    if (contentType.includes("application/json")) {
      let json: any = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (!res.ok) {
        throw cloudflareError(res.status, responseDetail(json));
      }
      const b64 =
        (typeof json?.result?.image === "string" && json.result.image) ||
        (Array.isArray(json?.result?.images) && typeof json.result.images[0] === "string" && json.result.images[0]) ||
        (typeof json?.image === "string" && json.image) ||
        "";
      if (b64) {
        let binary: string;
        try {
          binary = atob(b64);
        } catch {
          binary = "";
        }
        if (binary) {
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          return { ...readImageBytes(bytes, "", "cloudflare"), model, provider: "cloudflare" };
        }
      }
      throw new ImageProviderError(
        `${CLOUDFLARE_IMAGE_PROVIDER_NAME} returned a reply that could not be read. Try again.`,
        "bad_reply",
        502,
        "cloudflare",
      );
    }

    if (!res.ok) {
      let detail = "";
      try {
        detail = responseDetail(await res.json());
      } catch {
        // ignore
      }
      throw cloudflareError(res.status, detail);
    }

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      if (controller.signal.aborted) throw timeoutError("cloudflare");
      throw new ImageProviderError(
        `${CLOUDFLARE_IMAGE_PROVIDER_NAME} made the image, but it could not be downloaded. Try again.`,
        "network",
        502,
        "cloudflare",
      );
    }
    return { ...readImageBytes(bytes, contentType, "cloudflare"), model, provider: "cloudflare" };
  } catch (err) {
    if (err instanceof ImageProviderError) throw err;
    if (controller.signal.aborted) throw timeoutError("cloudflare");
    throw new ImageProviderError(
      `${CLOUDFLARE_IMAGE_PROVIDER_NAME} request failed: ${err instanceof Error && err.message ? err.message : "unknown error"}`,
      "server",
      502,
      "cloudflare",
    );
  } finally {
    clearTimeout(timer);
  }
}

async function generateFrameImageVideoGen(input: FrameImageInput, prompt: string): Promise<FrameImageResult> {
  const key = videogenApiKey();
  if (!key) {
    throw new ImageProviderError(
      "Frame generation is not set up yet. Add VIDEOGEN_API_KEY to your project secrets, then try again.",
      "not_configured",
      503,
      "videogen",
    );
  }
  const base = videogenBaseUrl();
  const quality = videogenQuality("VIDEOGEN_IMAGE_QUALITY");
  const model = `videogen:${quality.toLowerCase()}`;
  const pollMs = videogenPollMs("VIDEOGEN_IMAGE_POLL_MS", 2500);
  const timeoutMs = videogenTimeoutMs("IMAGE_TIMEOUT_MS", 180_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const name = VIDEOGEN_PROVIDER_NAME;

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
  ): Promise<{ status: number; ok: boolean; body: (VideoGenErrorBody & VideoGenExecution) | null }> => {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    } catch {
      if (controller.signal.aborted) throw timeoutError("videogen");
      throw new ImageProviderError(
        `Could not reach ${name}. Check your network connection and try again.`,
        "network",
        502,
        "videogen",
      );
    }
    const body = (await readBody(res)) as (VideoGenErrorBody & VideoGenExecution) | null;
    return { status: res.status, ok: res.ok, body };
  };

  try {
    const submit = await send(`${base}/v1/tools/generate-image`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt,
        aspectRatio: aspectRatioForVideogen(input.aspectRatio),
        quality,
      }),
    });
    if (!submit.ok) {
      const failure = mapVideoGenHttpError(submit.status, submit.body, "image");
      throw new ImageProviderError(failure.message, failure.code, failure.httpStatus, "videogen");
    }
    const executionId =
      submit.body && typeof submit.body.toolExecutionId === "string" ? submit.body.toolExecutionId : "";
    if (!executionId) {
      throw new ImageProviderError(`${name} did not return a task ID. Try again.`, "bad_reply", 502, "videogen");
    }

    let execution: VideoGenExecution | null = submit.body;
    let delay = pollMs;
    for (;;) {
      const status = typeof execution?.status === "string" ? execution.status : "";
      if (status === "succeeded") break;
      if (status === "failed" || status === "cancelled") {
        const detail = executionErrorMessage(execution);
        if (hasPolicyWords(detail)) {
          throw new ImageProviderError(
            `${name} refused this prompt. Change the scene image prompt and try again.`,
            "blocked",
            422,
            "videogen",
          );
        }
        throw new ImageProviderError(
          `${name} could not generate this frame${detail ? `: ${detail}` : "."} Try again.`,
          "server",
          502,
          "videogen",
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
          throw new ImageProviderError(
            `${name} could not find the result for task ${executionId}. Try generating the frame again.`,
            "bad_reply",
            502,
            "videogen",
          );
        }
        const failure = mapVideoGenHttpError(poll.status, poll.body, "image");
        throw new ImageProviderError(failure.message, failure.code, failure.httpStatus, "videogen");
      }
      execution = poll.body;
      delay = pollMs;
    }

    const { url: outputUrl } = executionDownloadUrl(execution);
    if (!outputUrl) {
      throw new ImageProviderError(`${name} finished without an image. Try again.`, "bad_reply", 502, "videogen");
    }

    let res: Response;
    try {
      // The output link is signed, so the API key is not sent to the file host.
      res = await fetch(outputUrl, { signal: controller.signal, cache: "no-store" });
    } catch {
      if (controller.signal.aborted) throw timeoutError("videogen");
      throw new ImageProviderError(
        `${name} made the image, but it could not be downloaded. Try again.`,
        "network",
        502,
        "videogen",
      );
    }
    if (!res.ok) {
      throw new ImageProviderError(
        `${name} made the image, but it could not be downloaded (HTTP ${res.status}). Try again.`,
        "bad_reply",
        502,
        "videogen",
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      if (controller.signal.aborted) throw timeoutError("videogen");
      throw new ImageProviderError(
        `${name} made the image, but it could not be downloaded. Try again.`,
        "network",
        502,
        "videogen",
      );
    }
    return { ...readImageBytes(bytes, res.headers.get("content-type"), "videogen"), model, provider: "videogen" };
  } catch (err) {
    if (err instanceof ImageProviderError) throw err;
    if (controller.signal.aborted) throw timeoutError("videogen");
    throw new ImageProviderError(
      `${name} request failed: ${err instanceof Error && err.message ? shortDetail(err.message) : "unknown error"}`,
      "server",
      502,
      "videogen",
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Makes one image from a scene image prompt and returns the bytes.
 * The caller saves the bytes in Supabase Storage. No key is ever put in an error message.
 */
export async function generateFrameImage(input: FrameImageInput): Promise<FrameImageResult> {
  const provider = preferredProvider();
  const prompt = (input.prompt || "").trim();
  if (!prompt) {
    throw new ImageProviderError("This scene has no image prompt. Write one before you generate a frame.", "bad_request", 400);
  }

  if (provider === "cloudflare") {
    return generateFrameImageCloudflare(input, prompt);
  }
  return generateFrameImageVideoGen(input, prompt);
}

// Re-exported for tests and callers that still read the error detail helper.
export { readVideoGenErrorDetail };
