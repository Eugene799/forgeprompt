import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  generateFrameImage,
  imageProviderConfigured,
  imageProviderInfo,
  ImageProviderError,
  sizeForAspectRatio,
  WAVESPEED_DEFAULT_MODEL,
} from "../src/lib/image.ts";

/**
 * Unit test for the WaveSpeedAI storyboard frame provider.
 * A local fake HTTP server stands in for WaveSpeedAI, so no API key or network call is needed.
 */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

type FailMode = "none" | "auth" | "rate" | "policy" | "server" | "failed-task" | "no-output" | "poll-transient" | "missing-task";

let imageServer: Server;
let baseUrl = "";
let failMode: FailMode = "none";
let delayMs = 0;
let pollCount = 0;
let lastSubmit: Record<string, unknown> | null = null;
let lastAuth = "";
let fileAuth = "";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => resolve(raw));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function expectImageError(prompt: string, check: (err: ImageProviderError) => void): Promise<void> {
  await assert.rejects(generateFrameImage({ prompt, aspectRatio: "16:9" }), (err: unknown) => {
    assert.ok(err instanceof ImageProviderError, `expected an ImageProviderError, got ${String(err)}`);
    check(err);
    return true;
  });
}

before(async () => {
  imageServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (req.destroyed || res.destroyed) return;
    }
    if (req.method === "POST" && url.pathname === "/api/v3/wavespeed-ai/z-image/turbo") {
      const raw = await readBody(req);
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = {};
      }
      lastSubmit = body;
      lastAuth = String(req.headers.authorization ?? "");
      if (failMode === "auth") {
        sendJson(res, 401, { code: 401, message: "Unauthorized" });
        return;
      }
      if (failMode === "rate") {
        sendJson(res, 429, { code: 429, message: "Too many requests" });
        return;
      }
      if (failMode === "policy") {
        sendJson(res, 400, { code: 400, message: "Your prompt violates the content policy." });
        return;
      }
      if (failMode === "server") {
        sendJson(res, 503, { code: 503, message: "Service unavailable" });
        return;
      }
      sendJson(res, 200, {
        code: 200,
        message: "success",
        data: { id: "task-1", status: "created", urls: { get: `${baseUrl}/api/v3/predictions/task-1/result` } },
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v3/predictions/task-1/result") {
      lastAuth = String(req.headers.authorization ?? "");
      pollCount += 1;
      if (failMode === "poll-transient" && pollCount <= 2) {
        sendJson(res, 503, { code: 503, message: "Temporarily unavailable" });
        return;
      }
      if (failMode === "missing-task") {
        sendJson(res, 404, { code: 404, message: "Task not found" });
        return;
      }
      if (pollCount < 2) {
        sendJson(res, 200, { code: 200, message: "success", data: { id: "task-1", status: "processing", outputs: [] } });
        return;
      }
      if (failMode === "failed-task") {
        sendJson(res, 200, {
          code: 200,
          message: "success",
          data: { id: "task-1", status: "failed", error: "The model ran out of memory" },
        });
        return;
      }
      if (failMode === "no-output") {
        sendJson(res, 200, { code: 200, message: "success", data: { id: "task-1", status: "completed", outputs: [] } });
        return;
      }
      sendJson(res, 200, {
        code: 200,
        message: "success",
        data: { id: "task-1", status: "completed", outputs: [`${baseUrl}/files/frame.png`] },
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/frame.png") {
      fileAuth = String(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG.byteLength) });
      res.end(PNG);
      return;
    }
    sendJson(res, 404, { code: 404, message: "Not found" });
  });
  await new Promise<void>((resolve) => imageServer.listen(0, "127.0.0.1", () => resolve()));
  const address = imageServer.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
  await new Promise<void>((resolve) => {
    imageServer.close(() => resolve());
    imageServer.closeAllConnections();
  });
});

beforeEach(() => {
  failMode = "none";
  delayMs = 0;
  pollCount = 0;
  lastSubmit = null;
  lastAuth = "";
  fileAuth = "";
  process.env.WAVESPEED_API_KEY = "test-key";
  process.env.WAVESPEED_BASE_URL = `${baseUrl}/api/v3`;
  process.env.WAVESPEED_POLL_MS = "5";
  process.env.IMAGE_TIMEOUT_MS = "5000";
  delete process.env.WAVESPEED_MODEL;
});

test("reports when the image provider is not set up", async () => {
  delete process.env.WAVESPEED_API_KEY;
  assert.equal(imageProviderConfigured(), false);
  assert.deepEqual(imageProviderInfo(), { name: "WaveSpeedAI", configured: false });
  await expectImageError("A lighthouse in a storm", (err) => {
    assert.equal(err.code, "not_configured");
    assert.equal(err.httpStatus, 503);
    assert.match(err.message, /WAVESPEED_API_KEY/);
  });
  assert.equal(lastSubmit, null, "no request is sent without a key");
});

test("maps each aspect ratio to a valid WaveSpeedAI size", () => {
  assert.equal(sizeForAspectRatio("16:9"), "1280*720");
  assert.equal(sizeForAspectRatio("9:16"), "720*1280");
  assert.equal(sizeForAspectRatio("1:1"), "1024*1024");
  assert.equal(sizeForAspectRatio("4:3"), "1280*720");
});

test("submits the scene image prompt, polls, and downloads the image bytes", async () => {
  const result = await generateFrameImage({
    prompt: "A lighthouse beam cuts through a storm at dusk.",
    aspectRatio: "9:16",
  });
  assert.equal(result.mimeType, "image/png");
  assert.equal(result.model, WAVESPEED_DEFAULT_MODEL);
  assert.equal(result.provider, "wavespeed");
  assert.ok(Buffer.from(result.bytes).equals(PNG));
  assert.ok(pollCount >= 2, "the provider is polled until the task completes");
  assert.deepEqual(lastSubmit, {
    prompt: "A lighthouse beam cuts through a storm at dusk.",
    size: "720*1280",
    output_format: "jpeg",
    enable_sync_mode: true,
  });
  assert.equal(lastAuth, "Bearer test-key");
  assert.equal(fileAuth, "", "the API key is not sent to the image download host");
});

test("rejects an empty scene image prompt before calling the provider", async () => {
  await expectImageError("   ", (err) => {
    assert.equal(err.code, "bad_request");
    assert.equal(err.httpStatus, 400);
    assert.match(err.message, /no image prompt/i);
  });
  assert.equal(lastSubmit, null);
});

test("turns an auth failure into a clear message that names the key setting", async () => {
  failMode = "auth";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "auth");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /WaveSpeedAI rejected the API key/);
    assert.match(err.message, /WAVESPEED_API_KEY/);
    assert.ok(!err.message.includes("test-key"));
  });
});

test("turns a rate limit into a clear retry message", async () => {
  failMode = "rate";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "rate_limit");
    assert.equal(err.httpStatus, 429);
    assert.match(err.message, /WaveSpeedAI usage limit reached/);
    assert.ok(!err.message.includes("test-key"));
  });
});

test("turns a content policy refusal into a clear prompt message", async () => {
  failMode = "policy";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "blocked");
    assert.equal(err.httpStatus, 422);
    assert.match(err.message, /WaveSpeedAI refused this prompt/);
  });
});

test("turns a provider server error into a clear message", async () => {
  failMode = "server";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "server");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /WaveSpeedAI had a server error \(HTTP 503\)/);
  });
});

test("reports a failed task with its task id and detail", async () => {
  failMode = "failed-task";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "server");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /WaveSpeedAI could not generate this frame \(task task-1\): The model ran out of memory/);
  });
});

test("reports a completed task that has no image", async () => {
  failMode = "no-output";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "bad_reply");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /finished without an image/);
  });
});

test("stops waiting with a clear timeout message", async () => {
  delayMs = 1000;
  process.env.IMAGE_TIMEOUT_MS = "200";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "timeout");
    assert.equal(err.httpStatus, 504);
    assert.match(err.message, /WaveSpeedAI did not finish in time/);
  });
});

test("keeps polling through temporary provider errors", async () => {
  failMode = "poll-transient";
  const result = await generateFrameImage({ prompt: "A stormy sea", aspectRatio: "16:9" });
  assert.ok(Buffer.from(result.bytes).equals(PNG));
  assert.equal(pollCount, 3, "two temporary errors are retried until the result arrives");
});

test("explains a missing result task instead of blaming the model name", async () => {
  failMode = "missing-task";
  await expectImageError("A stormy sea", (err) => {
    assert.equal(err.code, "bad_reply");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /could not find the result for task task-1/);
    assert.ok(!/image model/.test(err.message));
  });
});
