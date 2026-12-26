import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  clipDurationForScene,
  clipPromptForScene,
  generateVideoClip,
  VideoProviderError,
  videoProviderConfigured,
  videoProviderInfo,
} from "../src/lib/video.ts";
import type { Blueprint, ProjectSettings, Scene } from "../src/lib/types.ts";
import {
  CLIP_QUALITIES,
  clipCreditEstimate,
  clipQualityInfo,
  isClipQuality,
} from "../src/lib/clip-quality.ts";

/**
 * Unit tests for the VideoGen image-to-video clip provider.
 * A local fake HTTP server stands in for VideoGen, so no API key or network call is needed.
 */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);
// Minimal MP4 header: size + "ftyp" + brand.
const MP4 = Buffer.from("000000186674797069736f6d0000020069736f6d", "hex");

// MP4 with a single video track whose tkhd box carries the pixel size.
function makeMp4(width: number, height: number): Buffer {
  const tkhdPayload = Buffer.alloc(84);
  tkhdPayload.writeUInt32BE(width * 65536, 76);
  tkhdPayload.writeUInt32BE(height * 65536, 80);
  const tkhd = Buffer.alloc(8 + tkhdPayload.length);
  tkhd.writeUInt32BE(tkhd.length, 0);
  tkhd.write("tkhd", 4, "latin1");
  tkhdPayload.copy(tkhd, 8);
  const trak = Buffer.alloc(8 + tkhd.length);
  trak.writeUInt32BE(trak.length, 0);
  trak.write("trak", 4, "latin1");
  tkhd.copy(trak, 8);
  const moov = Buffer.alloc(8 + trak.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write("moov", 4, "latin1");
  trak.copy(moov, 8);
  const ftyp = Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex");
  return Buffer.concat([ftyp, moov]);
}

type FailMode =
  | "none"
  | "auth"
  | "rate"
  | "credits"
  | "policy"
  | "server"
  | "upload-ticket-fail"
  | "upload-put-fail"
  | "hydrate-failed"
  | "failed-task"
  | "no-output"
  | "poll-transient"
  | "missing-task"
  | "bad-video"
  | "download-fail";

let videoServer: Server;
let baseUrl = "";
let failMode: FailMode = "none";
let delayMs = 0;
let hydrateCount = 0;
let pollCount = 0;
let ticketBody: Record<string, unknown> | null = null;
let ticketAuth = "";
let putAuth = "";
let putHeaders: Record<string, string | string[] | undefined> = {};
let putBody: Buffer | null = null;
let hydrateAuth = "";
let submitBody: Record<string, unknown> | null = null;
let submitAuth = "";
let fileAuth = "";
let resultDims: { width: number | null; height: number | null } = { width: 1280, height: 720 };
let clipBytes: Uint8Array = MP4;

function readBodyBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function expectVideoError(input: Parameters<typeof generateVideoClip>[0], check: (err: VideoProviderError) => void): Promise<void> {
  await assert.rejects(generateVideoClip(input), (err: unknown) => {
    assert.ok(err instanceof VideoProviderError, `expected a VideoProviderError, got ${String(err)}`);
    check(err);
    return true;
  });
}

const clipInput = {
  imageBytes: PNG,
  imageMimeType: "image/png",
  prompt: "Slow push-in on the detective in the rain.",
  durationSec: 5,
  aspectRatio: "16:9",
};

before(async () => {
  videoServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (req.destroyed || res.destroyed) return;
    }

    if (req.method === "POST" && url.pathname === "/v1/files/upload") {
      const raw = await readBodyBuffer(req);
      try {
        ticketBody = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        ticketBody = null;
      }
      ticketAuth = String(req.headers.authorization ?? "");
      if (failMode === "auth") {
        sendJson(res, 401, { message: "Invalid API key", code: "invalid_api_key" });
        return;
      }
      if (failMode === "upload-ticket-fail") {
        sendJson(res, 503, { message: "Upload service unavailable" });
        return;
      }
      sendJson(res, 200, {
        fileId: "vg_file_1",
        uploadUrl: `${baseUrl}/upload/file-1`,
      });
      return;
    }

    if (req.method === "PUT" && url.pathname === "/upload/file-1") {
      putBody = await readBodyBuffer(req);
      putAuth = String(req.headers.authorization ?? "");
      putHeaders = req.headers;
      if (failMode === "upload-put-fail") {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Upload ticket expired");
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/files/vg_file_1/hydrate") {
      hydrateAuth = String(req.headers.authorization ?? "");
      hydrateCount += 1;
      if (failMode === "hydrate-failed") {
        sendJson(res, 200, {
          fileId: "vg_file_1",
          type: "IMAGE",
          downloadSource: { status: "failed" },
        });
        return;
      }
      if (failMode === "none" && hydrateCount < 2) {
        sendJson(res, 200, { fileId: "vg_file_1", downloadSource: { status: "pending" } });
        return;
      }
      sendJson(res, 200, {
        fileId: "vg_file_1",
        type: "IMAGE",
        downloadSource: { status: "ready", url: `${baseUrl}/files/key-frame.png`, width: 1280, height: 720 },
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/tools/generate-video-clip") {
      const raw = await readBodyBuffer(req);
      try {
        submitBody = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        submitBody = null;
      }
      submitAuth = String(req.headers.authorization ?? "");
      if (failMode === "rate") {
        sendJson(res, 429, { message: "Too many requests", code: "rate_limited" });
        return;
      }
      if (failMode === "credits") {
        sendJson(res, 429, { message: "Not enough credits", code: "insufficient_credits" });
        return;
      }
      if (failMode === "policy") {
        sendJson(res, 400, { message: "Your prompt violates the content policy.", code: "moderation_blocked" });
        return;
      }
      if (failMode === "server") {
        sendJson(res, 503, { message: "Service unavailable", code: "internal_error" });
        return;
      }
      sendJson(res, 202, { toolExecutionId: "vg_tool_1" });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/tools/executions/vg_tool_1") {
      pollCount += 1;
      if (failMode === "poll-transient" && pollCount <= 2) {
        sendJson(res, 503, { message: "Temporarily unavailable" });
        return;
      }
      if (failMode === "missing-task") {
        sendJson(res, 404, { message: "Not found", code: "not_found" });
        return;
      }
      if (pollCount < 2) {
        sendJson(res, 200, { toolExecutionId: "vg_tool_1", status: "running", results: [] });
        return;
      }
      if (failMode === "failed-task") {
        sendJson(res, 200, {
          toolExecutionId: "vg_tool_1",
          status: "failed",
          results: [],
          error: { message: "The model ran out of memory" },
        });
        return;
      }
      if (failMode === "no-output") {
        sendJson(res, 200, { toolExecutionId: "vg_tool_1", status: "succeeded", results: [] });
        return;
      }
      sendJson(res, 200, {
        toolExecutionId: "vg_tool_1",
        status: "succeeded",
        results: [
          {
            fileId: "vg_file_clip_1",
            type: "VIDEO",
            downloadUrl: `${baseUrl}/files/clip.mp4`,
            file: {
              fileId: "vg_file_clip_1",
              downloadSource: { status: "ready", url: `${baseUrl}/files/clip.mp4`, width: resultDims.width, height: resultDims.height },
            },
          },
        ],
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      fileAuth = String(req.headers.authorization ?? "");
      if (failMode === "download-fail") {
        sendJson(res, 500, { error: "File host failed" });
        return;
      }
      if (failMode === "bad-video") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("not a video");
        return;
      }
      res.writeHead(200, { "content-type": "video/mp4", "content-length": String(clipBytes.byteLength) });
      res.end(clipBytes);
      return;
    }

    sendJson(res, 404, { message: "Not found" });
  });
  await new Promise<void>((resolve) => videoServer.listen(0, "127.0.0.1", () => resolve()));
  const address = videoServer.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
  await new Promise<void>((resolve) => {
    videoServer.close(() => resolve());
    videoServer.closeAllConnections();
  });
});

beforeEach(() => {
  failMode = "none";
  delayMs = 0;
  hydrateCount = 0;
  pollCount = 0;
  ticketBody = null;
  ticketAuth = "";
  putAuth = "";
  putHeaders = {};
  putBody = null;
  hydrateAuth = "";
  submitBody = null;
  submitAuth = "";
  fileAuth = "";
  resultDims = { width: 1280, height: 720 };
  clipBytes = MP4;
  process.env.VIDEOGEN_API_KEY = "test-key";
  process.env.VIDEOGEN_BASE_URL = baseUrl;
  process.env.VIDEOGEN_VIDEO_POLL_MS = "5";
  process.env.VIDEO_TIMEOUT_MS = "5000";
  delete process.env.VIDEOGEN_VIDEO_QUALITY;
});

test("reports when the video clip provider is not set up", async () => {
  delete process.env.VIDEOGEN_API_KEY;
  assert.equal(videoProviderConfigured(), false);
  assert.deepEqual(videoProviderInfo(), { name: "VideoGen", configured: false });
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "not_configured");
    assert.equal(err.httpStatus, 503);
    assert.match(err.message, /VIDEOGEN_API_KEY/);
  });
  assert.equal(ticketBody, null, "no request is sent without a key");
});

test("uploads the key frame, submits image-to-video, polls, and downloads the clip", async () => {
  const result = await generateVideoClip(clipInput);

  assert.equal(result.mimeType, "video/mp4");
  assert.equal(result.model, "videogen:standard");
  assert.equal(result.provider, "videogen");
  assert.equal(result.durationSec, 5);
  assert.equal(result.resolution, "720p");
  assert.ok(Buffer.from(result.bytes).equals(MP4));
  assert.ok(hydrateCount >= 2, "the uploaded file is polled until it is ready");
  assert.ok(pollCount >= 2, "the tool execution is polled until it completes");

  assert.deepEqual(ticketBody, {
    displayName: "key-frame.png",
    type: "IMAGE",
    isTemporary: true,
  });
  assert.equal(ticketAuth, "Bearer test-key");
  assert.equal(putAuth, "", "the API key is not sent to the pre-signed upload URL");
  assert.ok(putBody && putBody.equals(PNG), "the exact key frame bytes are uploaded");
  assert.equal(putHeaders["content-type"], "image/png");
  assert.equal(hydrateAuth, "Bearer test-key");

  assert.equal(submitAuth, "Bearer test-key");
  assert.deepEqual(submitBody, {
    prompt: "Slow push-in on the detective in the rain.",
    startFrameFileId: "vg_file_1",
    durationSeconds: 5,
    aspectRatio: { width: 16, height: 9 },
    quality: "STANDARD",
    generateAudio: false,
  });
  assert.equal(fileAuth, "", "the API key is not sent to the video download host");
});

test("uses the chosen clip quality and falls back to the server setting", async () => {
  process.env.VIDEOGEN_VIDEO_QUALITY = "LOW";
  const fromEnv = await generateVideoClip(clipInput);
  assert.equal(submitBody?.quality, "LOW");
  assert.equal(fromEnv.model, "videogen:low");

  const chosen = await generateVideoClip({ ...clipInput, quality: "HIGH" });
  assert.equal(submitBody?.quality, "HIGH");
  assert.equal(chosen.model, "videogen:high");
});

test("estimates VideoGen credits for each clip quality", () => {
  assert.deepEqual(
    CLIP_QUALITIES.map((tier) => [tier.value, tier.creditsPerSecond]),
    [
      ["LOW", 5],
      ["STANDARD", 10],
      ["HIGH", 50],
      ["MAX", 100],
    ],
  );
  assert.equal(clipCreditEstimate("LOW", 5), 25);
  assert.equal(clipCreditEstimate("STANDARD", 5), 50);
  assert.equal(clipCreditEstimate("HIGH", 5), 250);
  assert.equal(clipCreditEstimate("MAX", 10), 1000);
  assert.equal(clipQualityInfo("HIGH").label, "High");
  assert.equal(clipQualityInfo("STANDARD").creditsPerSecond, 10);
  assert.equal(isClipQuality("HIGH"), true);
  assert.equal(isClipQuality("ULTRA"), false);
  assert.equal(isClipQuality("high"), false);
});

test("reads the clip resolution from the MP4 when VideoGen returns no size", async () => {
  resultDims = { width: null, height: null };
  clipBytes = makeMp4(1920, 1080);
  const hd = await generateVideoClip(clipInput);
  assert.equal(hd.resolution, "1080p");

  clipBytes = makeMp4(1344, 768);
  const standard = await generateVideoClip(clipInput);
  assert.equal(standard.resolution, "768p");
});

test("keeps clip durations near the scene length and inside provider limits", () => {
  assert.equal(clipDurationForScene(3.6), 4);
  assert.equal(clipDurationForScene(5), 5);
  assert.equal(clipDurationForScene(30), 15);
  assert.equal(clipDurationForScene(1), 2);
  assert.equal(clipDurationForScene(0), 5);
  assert.equal(clipDurationForScene(Number.NaN), 5);
});

test("clip prompt includes locked characters, locations, and style", () => {
  const settings: ProjectSettings = {
    contentType: "short-form",
    format: "30s",
    idea: "A detective waits at the harbor.",
    style: "Cinematic",
    mood: "Dramatic",
    aspectRatio: "16:9",
    language: "English",
    narrationStyle: "cinematic",
    targetImageModel: "universal",
    targetVideoModel: "universal",
    sceneCount: 1,
    durationSec: 30,
  };
  const scene: Scene = {
    id: "scn_1",
    title: "Harbor stakeout",
    description: "Mara waits at the harbor.",
    durationSec: 5,
    dialogue: [],
    narration: "",
    sfx: "",
    music: "",
    cameraMovement: "Slow push-in",
    imagePrompt: "A detective waits at the harbor.",
    videoPrompt: "Slow push-in on the detective in the rain.",
    videoDirection: {
      subject: "Mara",
      action: "waits",
      camera: "Slow push-in",
      environment: "Rain on wet docks",
      lighting: "Cold street lamps",
      timing: "5 seconds",
      transition: "Cut",
      sound: "Rain",
    },
    characterIds: ["chr_1"],
  };
  const blueprint: Pick<Blueprint, "characters" | "continuity"> = {
    characters: [
      {
        id: "chr_1",
        name: "Mara",
        role: "Detective",
        description: "",
        appearance: "red hair",
        wardrobe: "yellow raincoat",
        voice: "",
      },
    ],
    continuity: {
      style: "cold blue film look",
      locations: [{ id: "loc_1", name: "Harbor", description: "wet docks at night" }],
    },
  };

  const prompt = clipPromptForScene(scene, settings, blueprint);
  assert.match(prompt, /Slow push-in on the detective in the rain/);
  assert.match(prompt, /Continuity lock:/);
  assert.match(prompt, /Mara: red hair; yellow raincoat/);
  assert.match(prompt, /Location — Harbor: wet docks at night/);
  assert.match(prompt, /Style: cold blue film look/);
  assert.equal(clipPromptForScene(scene, settings, { ...blueprint, continuity: undefined }), scene.videoPrompt.trim());
  // The lock is added once, so a second call does not duplicate it.
  assert.equal(
    clipPromptForScene({ ...scene, videoPrompt: prompt }, settings, blueprint),
    prompt,
  );
});

test("rejects a missing prompt, missing key frame, or bad image type before calling the provider", async () => {
  await expectVideoError({ ...clipInput, prompt: "   " }, (err) => {
    assert.equal(err.code, "bad_request");
    assert.equal(err.httpStatus, 400);
    assert.match(err.message, /no video prompt/i);
  });
  await expectVideoError({ ...clipInput, imageBytes: new Uint8Array() }, (err) => {
    assert.equal(err.code, "bad_request");
    assert.match(err.message, /no key frame image/i);
  });
  await expectVideoError({ ...clipInput, imageMimeType: "image/gif" }, (err) => {
    assert.equal(err.code, "bad_request");
    assert.match(err.message, /JPEG, PNG, or WebP/);
  });
  assert.equal(ticketBody, null);
});

test("turns auth, rate limit, policy, and credit failures into clear messages", async () => {
  failMode = "auth";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "auth");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /VideoGen rejected the API key/);
    assert.match(err.message, /VIDEOGEN_API_KEY/);
    assert.ok(!err.message.includes("test-key"));
  });

  failMode = "rate";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "rate_limit");
    assert.equal(err.httpStatus, 429);
    assert.match(err.message, /VideoGen usage limit reached/);
  });

  failMode = "credits";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "plan");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /no credit for this clip/);
  });

  failMode = "policy";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "blocked");
    assert.equal(err.httpStatus, 422);
    assert.match(err.message, /VideoGen refused this prompt/);
  });
});

test("reports upload failures without leaking the API key", async () => {
  failMode = "upload-put-fail";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "server");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /could not accept the key frame/);
    assert.ok(!err.message.includes("test-key"));
  });
  assert.equal(submitBody, null, "no video task is submitted when the key frame upload fails");
});

test("reports a key frame that VideoGen cannot process", async () => {
  failMode = "hydrate-failed";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "server");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /could not process the key frame/);
  });
  assert.equal(submitBody, null);
});

test("reports failed tasks, missing outputs, and bad result tasks", async () => {
  failMode = "failed-task";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "server");
    assert.match(err.message, /VideoGen could not generate this clip: The model ran out of memory/);
  });

  pollCount = 0;
  failMode = "no-output";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "bad_reply");
    assert.match(err.message, /finished without a video/);
  });

  pollCount = 0;
  failMode = "missing-task";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "bad_reply");
    assert.match(err.message, /could not find the result for clip task vg_tool_1/);
  });
});

test("rejects a downloaded file that is not a video and retries temporary poll errors", async () => {
  failMode = "bad-video";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "bad_reply");
    assert.match(err.message, /not an MP4 or WebM video/);
  });

  pollCount = 0;
  failMode = "poll-transient";
  const result = await generateVideoClip(clipInput);
  assert.ok(Buffer.from(result.bytes).equals(MP4));
  assert.equal(pollCount, 3, "two temporary errors are retried until the result arrives");
});

test("stops waiting with a clear timeout message", async () => {
  delayMs = 1000;
  process.env.VIDEO_TIMEOUT_MS = "150";
  await expectVideoError(clipInput, (err) => {
    assert.equal(err.code, "timeout");
    assert.equal(err.httpStatus, 504);
    assert.match(err.message, /VideoGen did not finish in time/);
  });
});
