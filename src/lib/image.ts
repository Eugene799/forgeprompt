import type { AspectRatio } from "./types";

/**
 * Storyboard frame image provider: WaveSpeedAI.
 *
 * This module is server-only. It reads WAVESPEED_API_KEY from the server
 * environment and sends it to https://api.wavespeed.ai as an Authorization header.
 * Never import this file from a "use client" component.
 *
 * Flow: submit one text-to-image task, wait for the result (sync reply or polling),
 * then download the image bytes so the app can save them in Supabase Storage.
 * Every failure becomes an ImageProviderError with a short, safe message for the user.
 */

export type ImageProvider = "wavespeed" | "cloudflare";

export type ImageErrorCode =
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

/** A failure from the image provider. The message is safe to show to the user. */
export class ImageProviderError extends Error {
  readonly provider: ImageProvider;
  readonly code: ImageErrorCode;
  readonly httpStatus: number;

  constructor(message: string, code: ImageErrorCode, httpStatus = 502, provider: ImageProvider = "wavespeed") {
    super(message);
    this.name = "ImageProviderError";
    this.provider = provider;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export const IMAGE_PROVIDER_NAME = "WaveSpeedAI";
export const CLOUDFLARE_IMAGE_PROVIDER_NAME = "Cloudflare Workers AI";
export const CLOUDFLARE_DEFAULT_MODEL = "@cf/black-forest-labs/flux-1-schnell";
export const CLOUDFLARE_DEFAULT_ACCOUNT_ID = "c90c05618514fcf4806369023473a1cc";
export const WAVESPEED_DEFAULT_MODEL = "wavespeed-ai/z-image/turbo";
export const WAVESPEED_DEFAULT_BASE_URL = "https://api.wavespeed.ai/api/v3";
export const MAX_FRAME_BYTES = 10 * 1024 * 1024;

interface WaveSpeedData {
  id?: string;
  status?: string;
  outputs?: unknown[];
  urls?: { get?: string };
  error?: string;
}

interface WaveSpeedEnvelope {
  code?: number;
  message?: string;
  data?: WaveSpeedData | null;
}

function apiKey(): string | undefined {
  return (process.env.WAVESPEED_API_KEY || "").trim() || undefined;
}

function imageModel(): string {
  return (process.env.WAVESPEED_MODEL || "").trim() || WAVESPEED_DEFAULT_MODEL;
}

function apiBase(): string {
  return ((process.env.WAVESPEED_BASE_URL || "").trim() || WAVESPEED_DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function pollMs(): number {
  const n = Number(process.env.WAVESPEED_POLL_MS);
  return Number.isFinite(n) && n >= 5 ? Math.floor(n) : 2000;
}

function overallTimeoutMs(): number {
  const n = Number(process.env.IMAGE_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 100 ? Math.floor(n) : 120_000;
}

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
  if (pref === "cloudflare" || pref === "wavespeed") return pref;
  if (apiKey()) return "wavespeed";
  return cloudflareToken() ? "cloudflare" : "wavespeed";
}

function activeProviderName(provider: ImageProvider): string {
  return provider === "cloudflare" ? CLOUDFLARE_IMAGE_PROVIDER_NAME : IMAGE_PROVIDER_NAME;
}

/** True when the active image provider is configured. */
export function imageProviderConfigured(): boolean {
  const provider = preferredProvider();
  if (provider === "cloudflare") return Boolean(cloudflareToken());
  return Boolean(apiKey());
}

/** Provider label and setup state for the Storyboard tab. */
export function imageProviderInfo(): { name: string; configured: boolean } {
  const provider = preferredProvider();
  return { name: activeProviderName(provider), configured: imageProviderConfigured() };
}

/** Maps a project aspect ratio to a WaveSpeedAI size string (width*height). */
export function sizeForAspectRatio(aspectRatio: AspectRatio | string): string {
  if (aspectRatio === "9:16") return "720*1280";
  if (aspectRatio === "1:1") return "1024*1024";
  return "1280*720";
}

function shortDetail(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

function hasPolicyWords(text: string): boolean {
  return /content\s*policy|safety|nsfw|sexual|violen|abusive|moderation|blocked|sensitive|prohibited|not allowed/i.test(text);
}

function timeoutError(provider: ImageProvider = "wavespeed"): ImageProviderError {
  const name = provider === "cloudflare" ? CLOUDFLARE_IMAGE_PROVIDER_NAME : IMAGE_PROVIDER_NAME;
  return new ImageProviderError(`${name} did not finish in time. Try again.`, "timeout", 504, provider);
}

function errorFor(status: number, body: WaveSpeedEnvelope | null, model: string): ImageProviderError {
  const name = IMAGE_PROVIDER_NAME;
  const detail = shortDetail(
    typeof body?.message === "string"
      ? body.message
      : typeof body?.data?.error === "string"
        ? body.data.error
        : "",
  );
  if (status === 400 || status === 422) {
    if (hasPolicyWords(detail)) {
      return new ImageProviderError(`${name} refused this prompt. Change the scene image prompt and try again.`, "blocked", 422);
    }
    return new ImageProviderError(
      detail
        ? `${name} rejected the frame request: ${detail}`
        : `${name} rejected the frame request. Shorten or change the scene image prompt, then try again.`,
      "bad_request",
      400,
    );
  }
  if (status === 401) {
    return new ImageProviderError(`${name} rejected the API key. Check WAVESPEED_API_KEY in your project secrets.`, "auth", 502);
  }
  if (status === 402) {
    return new ImageProviderError(
      `${name} says your account has no credit for this image. Add credit to your ${name} account, then try again.`,
      "plan",
      502,
    );
  }
  if (status === 403) {
    if (/credit|balance|plan|quota|subscription|billing/i.test(detail)) {
      return new ImageProviderError(
        `${name} says your account cannot pay for this image. Check your ${name} plan or credit, then try again.`,
        "plan",
        502,
      );
    }
    return new ImageProviderError(
      `${name} refused the request for this account. Check WAVESPEED_API_KEY and your ${name} account.`,
      "auth",
      502,
    );
  }
  if (status === 404) {
    return new ImageProviderError(
      `${name} could not find the image model "${model}". Check WAVESPEED_MODEL in your project secrets.`,
      "model_not_found",
      502,
    );
  }
  if (status === 429) {
    return new ImageProviderError(`${name} usage limit reached. Wait a moment, then try again.`, "rate_limit", 429);
  }
  if (status >= 500) {
    return new ImageProviderError(`${name} had a server error (HTTP ${status}). Try again in a moment.`, "server", 502);
  }
  return new ImageProviderError(
    `${name} request failed (HTTP ${status})${detail ? `: ${detail}` : "."}`,
    "server",
    502,
  );
}

async function readEnvelope(res: Response): Promise<WaveSpeedEnvelope | null> {
  try {
    return (await res.json()) as WaveSpeedEnvelope;
  } catch {
    return null;
  }
}

function readData(body: WaveSpeedEnvelope | null): WaveSpeedData {
  const data = body?.data;
  if (!data || typeof data !== "object") {
    throw new ImageProviderError(
      `${IMAGE_PROVIDER_NAME} returned a reply that could not be read. Try again.`,
      "bad_reply",
      502,
    );
  }
  return data;
}

/** One result poll. Temporary failures are reported, not thrown, so the poll loop can retry them. */
async function pollOnce(
  url: string,
  headers: HeadersInit,
  signal: AbortSignal,
): Promise<{ offline: true } | { offline: false; status: number; body: WaveSpeedEnvelope | null }> {
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", headers, signal, cache: "no-store" });
  } catch {
    if (signal.aborted) throw timeoutError();
    return { offline: true };
  }
  const body = await readEnvelope(res);
  return { offline: false, status: res.status, body };
}

/** Sends one request and turns transport and HTTP failures into clear provider errors. */
async function send(url: string, init: RequestInit, signal: AbortSignal): Promise<{ res: Response; body: WaveSpeedEnvelope | null }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal, cache: "no-store" });
  } catch {
    if (signal.aborted) throw timeoutError();
    throw new ImageProviderError(
      `Could not reach ${IMAGE_PROVIDER_NAME}. Check your network connection and try again.`,
      "network",
      502,
    );
  }
  const body = await readEnvelope(res);
  if (!res.ok) throw errorFor(res.status, body, imageModel());
  return { res, body };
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

function firstOutputUrl(outputs: unknown[]): string {
  for (const item of outputs) {
    if (typeof item === "string" && /^https?:\/\//i.test(item)) return item;
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      for (const key of ["url", "image", "output"]) {
        const value = obj[key];
        if (typeof value === "string" && /^https?:\/\//i.test(value)) return value;
      }
    }
  }
  return "";
}

function taskFailed(status: string, detail: string | undefined, taskId: string): ImageProviderError {
  const name = IMAGE_PROVIDER_NAME;
  const text = shortDetail(detail || "");
  if (hasPolicyWords(text)) {
    return new ImageProviderError(`${name} refused this prompt. Change the scene image prompt and try again.`, "blocked", 422);
  }
  const idText = taskId ? ` (task ${taskId})` : "";
  if (status === "timeout") {
    return new ImageProviderError(`${name} timed out while making this frame${idText}. Try again.`, "timeout", 504);
  }
  return new ImageProviderError(
    `${name} could not generate this frame${idText}${text ? `: ${text}` : ""}. Try again.`,
    "server",
    502,
  );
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), overallTimeoutMs());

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
      try { json = await res.json(); } catch { json = null; }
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
        try { binary = atob(b64); } catch { binary = ""; }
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

  const key = apiKey();
  if (!key) {
    throw new ImageProviderError(
      "Frame generation is not set up yet. Add WAVESPEED_API_KEY to your project secrets, then try again.",
      "not_configured",
      503,
      "wavespeed",
    );
  }

  const model = imageModel();
  const base = apiBase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), overallTimeoutMs());
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  try {
    const submit = await send(
      `${base}/${model}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          prompt,
          size: sizeForAspectRatio(input.aspectRatio),
          output_format: "jpeg",
          enable_sync_mode: true,
        }),
      },
      controller.signal,
    );

    let data = readData(submit.body);
    let status = typeof data.status === "string" ? data.status : "";
    let outputs = Array.isArray(data.outputs) ? data.outputs : [];
    const taskId = typeof data.id === "string" ? data.id : "";
    const resultUrl =
      typeof data.urls?.get === "string" && data.urls.get
        ? data.urls.get
        : taskId
          ? `${base}/predictions/${encodeURIComponent(taskId)}/result`
          : "";

    let delay = pollMs();
    while (status !== "completed") {
      if (status === "failed" || status === "cancelled" || status === "timeout" || status === "deleted") {
        throw taskFailed(status, data.error, taskId);
      }
      if (!resultUrl) {
        throw new ImageProviderError(`${IMAGE_PROVIDER_NAME} did not return a task ID. Try again.`, "bad_reply", 502);
      }
      await wait(delay, controller.signal);
      const poll = await pollOnce(resultUrl, headers, controller.signal);
      if (poll.offline || poll.status === 429 || poll.status >= 500) {
        // WaveSpeedAI asks clients to keep polling through rate limits, 5xx errors, and dropped connections.
        delay = Math.min(delay * 2, 10_000);
        continue;
      }
      if (poll.status < 200 || poll.status >= 300) {
        if (poll.status === 404) {
          throw new ImageProviderError(
            `${IMAGE_PROVIDER_NAME} could not find the result for task ${taskId || "(unknown)"}. Try generating the frame again.`,
            "bad_reply",
            502,
          );
        }
        throw errorFor(poll.status, poll.body, model);
      }
      data = readData(poll.body);
      status = typeof data.status === "string" ? data.status : "";
      outputs = Array.isArray(data.outputs) ? data.outputs : [];
      delay = pollMs();
    }

    const outputUrl = firstOutputUrl(outputs);
    if (!outputUrl) {
      throw new ImageProviderError(`${IMAGE_PROVIDER_NAME} finished without an image. Try again.`, "bad_reply", 502);
    }

    let res: Response;
    try {
      // The output link is pre-signed, so the API key is not sent to the file host.
      res = await fetch(outputUrl, { signal: controller.signal, cache: "no-store" });
    } catch {
      if (controller.signal.aborted) throw timeoutError();
      throw new ImageProviderError(
        `${IMAGE_PROVIDER_NAME} made the image, but it could not be downloaded. Try again.`,
        "network",
        502,
      );
    }
    if (!res.ok) {
      throw new ImageProviderError(
        `${IMAGE_PROVIDER_NAME} made the image, but it could not be downloaded (HTTP ${res.status}). Try again.`,
        "bad_reply",
        502,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      if (controller.signal.aborted) throw timeoutError();
      throw new ImageProviderError(
        `${IMAGE_PROVIDER_NAME} made the image, but it could not be downloaded. Try again.`,
        "network",
        502,
      );
    }
    return { ...readImageBytes(bytes, res.headers.get("content-type"), "wavespeed"), model, provider: "wavespeed" };
  } catch (err) {
    if (err instanceof ImageProviderError) throw err;
    if (controller.signal.aborted) throw timeoutError();
    throw new ImageProviderError(
      `${IMAGE_PROVIDER_NAME} request failed: ${err instanceof Error && err.message ? shortDetail(err.message) : "unknown error"}`,
      "server",
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}
