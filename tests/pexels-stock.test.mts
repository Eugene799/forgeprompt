import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  generateStockImage,
  generateStockVideo,
  pexelsConfigured,
  pexelsProviderInfo,
  StockProviderError,
  stockSearchQuery,
} from "../src/lib/pexels.ts";

/**
 * Unit tests for the Pexels stock photo and stock video provider.
 * A local fake HTTP server stands in for Pexels, so no API key or network call is needed.
 */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);
const MP4 = Buffer.from("000000186674797069736f6d0000020069736f6d", "hex");

type FailMode = "none" | "auth" | "rate" | "no-results" | "bad-file" | "server";

let stockServer: Server;
let baseUrl = "";
let failMode: FailMode = "none";
let lastPhotoAuth = "";
let lastPhotoQuery = "";
let lastVideoAuth = "";
let lastVideoQuery = "";
let photoDownloadAuth = "";
let videoDownloadAuth = "";
let videoDuration = 8;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function expectStockError(run: () => Promise<unknown>, check: (err: StockProviderError) => void): Promise<void> {
  await assert.rejects(run(), (err: unknown) => {
    assert.ok(err instanceof StockProviderError, `expected a StockProviderError, got ${String(err)}`);
    check(err);
    return true;
  });
}

before(async () => {
  stockServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/v1/search") {
      lastPhotoAuth = String(req.headers.authorization ?? "");
      lastPhotoQuery = url.searchParams.get("query") ?? "";
      if (failMode === "auth") return sendJson(res, 401, { error: "Invalid API key" });
      if (failMode === "rate") return sendJson(res, 429, { error: "Rate limit exceeded" });
      if (failMode === "server") return sendJson(res, 503, { error: "Service unavailable" });
      if (failMode === "no-results") return sendJson(res, 200, { photos: [], total_results: 0 });
      return sendJson(res, 200, {
        photos: [
          {
            id: 2014422,
            url: "https://www.pexels.com/photo/brown-rocks-during-golden-hour-2014422/",
            photographer: "Joey Farina",
            alt: "Brown rocks during golden hour",
            src: {
              original: `${baseUrl}/files/photo.jpg`,
              large2x: `${baseUrl}/files/photo.jpg`,
              large: `${baseUrl}/files/photo.jpg`,
            },
          },
        ],
        total_results: 1,
      });
    }
    if (req.method === "GET" && url.pathname === "/v1/videos/search") {
      lastVideoAuth = String(req.headers.authorization ?? "");
      lastVideoQuery = url.searchParams.get("query") ?? "";
      if (failMode === "auth") return sendJson(res, 401, { error: "Invalid API key" });
      if (failMode === "rate") return sendJson(res, 429, { error: "Rate limit exceeded" });
      if (failMode === "server") return sendJson(res, 503, { error: "Service unavailable" });
      if (failMode === "no-results") return sendJson(res, 200, { videos: [], total_results: 0 });
      return sendJson(res, 200, {
        videos: [
          {
            id: 1093662,
            url: "https://www.pexels.com/video/water-crashing-over-the-rocks-1093662/",
            duration: videoDuration,
            user: { name: "Peter Fowler" },
            video_files: [
              {
                id: 1,
                quality: "hd",
                file_type: "video/mp4",
                width: 3840,
                height: 2160,
                link: `${baseUrl}/files/clip-4k.mp4`,
              },
              {
                id: 2,
                quality: "hd",
                file_type: "video/mp4",
                width: 1280,
                height: 720,
                link: `${baseUrl}/files/clip.mp4`,
              },
              {
                id: 3,
                quality: "sd",
                file_type: "video/mp4",
                width: 640,
                height: 360,
                link: `${baseUrl}/files/clip-360.mp4`,
              },
            ],
          },
        ],
        total_results: 1,
      });
    }
    if (req.method === "GET" && url.pathname === "/files/photo.jpg") {
      photoDownloadAuth = String(req.headers.authorization ?? "");
      if (failMode === "bad-file") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("not an image");
        return;
      }
      res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG.byteLength) });
      res.end(PNG);
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      videoDownloadAuth = String(req.headers.authorization ?? "");
      if (failMode === "bad-file") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("not a video");
        return;
      }
      res.writeHead(200, { "content-type": "video/mp4", "content-length": String(MP4.byteLength) });
      res.end(MP4);
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  });
  await new Promise<void>((resolve) => stockServer.listen(0, "127.0.0.1", () => resolve()));
  const address = stockServer.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
  await new Promise<void>((resolve) => {
    stockServer.close(() => resolve());
    stockServer.closeAllConnections();
  });
});

beforeEach(() => {
  failMode = "none";
  lastPhotoAuth = "";
  lastPhotoQuery = "";
  lastVideoAuth = "";
  lastVideoQuery = "";
  photoDownloadAuth = "";
  videoDownloadAuth = "";
  videoDuration = 8;
  process.env.PEXELS_API_KEY = "test-pexels-key";
  process.env.PEXELS_BASE_URL = baseUrl;
  process.env.STOCK_TIMEOUT_MS = "5000";
});

test("turns a scene prompt into a short stock keyword query", () => {
  const prompt =
    "Slow push-in on Mara the detective in the rain. Continuity lock: Mara: red hair; yellow raincoat. Location — Harbor: wet docks at night. Style: cold blue film look.";
  assert.equal(stockSearchQuery(prompt), "Slow push-in on Mara the detective in the rain");
  assert.equal(stockSearchQuery("Aspect ratio 9:16, a lighthouse in a storm at dusk."), "a lighthouse in a storm at dusk");
  assert.equal(stockSearchQuery("   ", "Harbor at night"), "Harbor at night");
  assert.equal(stockSearchQuery(""), "");
});

test("reports when Pexels is not set up", async () => {
  delete process.env.PEXELS_API_KEY;
  assert.equal(pexelsConfigured(), false);
  assert.deepEqual(pexelsProviderInfo(), { name: "Pexels", configured: false });
  await expectStockError(() => generateStockImage({ query: "Harbor at night", aspectRatio: "16:9" }), (err) => {
    assert.equal(err.code, "not_configured");
    assert.equal(err.httpStatus, 503);
    assert.match(err.message, /PEXELS_API_KEY/);
  });
  await expectStockError(() => generateStockVideo({ query: "Harbor at night", aspectRatio: "16:9", targetDurationSec: 5 }), (err) => {
    assert.equal(err.code, "not_configured");
    assert.equal(err.httpStatus, 503);
    assert.match(err.message, /PEXELS_API_KEY/);
  });
});

test("finds and downloads a stock photo with a Pexels credit", async () => {
  const result = await generateStockImage({
    query: "A detective waits at the harbor. Continuity lock: Mara: yellow raincoat.",
    aspectRatio: "9:16",
  });
  assert.equal(result.mimeType, "image/png");
  assert.equal(result.model, "pexels");
  assert.equal(result.provider, "pexels");
  assert.ok(Buffer.from(result.bytes).equals(PNG));
  assert.match(result.credit, /Photo by Joey Farina on Pexels/);
  assert.match(result.credit, /pexels\.com\/photo\//);
  assert.equal(lastPhotoAuth, "test-pexels-key", "Pexels uses the raw key, not a Bearer token");
  assert.equal(lastPhotoQuery, "A detective waits at the harbor");
  assert.equal(photoDownloadAuth, "", "the API key is not sent to the image download host");
});

test("finds a 720p stock video near the scene length and downloads it", async () => {
  const result = await generateStockVideo({
    query: "Waves crash over rocks at sunset.",
    aspectRatio: "16:9",
    targetDurationSec: 5,
  });
  assert.equal(result.mimeType, "video/mp4");
  assert.equal(result.model, "pexels");
  assert.equal(result.provider, "pexels");
  assert.equal(result.resolution, "720p", "the 4K file is passed over for the 720p file");
  assert.equal(result.durationSec, 8);
  assert.ok(Buffer.from(result.bytes).equals(MP4));
  assert.match(result.credit, /Video by Peter Fowler on Pexels/);
  assert.equal(lastVideoAuth, "test-pexels-key");
  assert.equal(lastVideoQuery, "Waves crash over rocks at sunset");
  assert.equal(videoDownloadAuth, "", "the API key is not sent to the video download host");
});

test("turns Pexels auth, rate limit, and empty results into clear messages", async () => {
  failMode = "auth";
  await expectStockError(() => generateStockImage({ query: "Harbor", aspectRatio: "16:9" }), (err) => {
    assert.equal(err.code, "auth");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /Pexels rejected the API key/);
    assert.match(err.message, /PEXELS_API_KEY/);
    assert.ok(!err.message.includes("test-pexels-key"));
  });

  failMode = "rate";
  await expectStockError(() => generateStockImage({ query: "Harbor", aspectRatio: "16:9" }), (err) => {
    assert.equal(err.code, "rate_limit");
    assert.equal(err.httpStatus, 429);
    assert.match(err.message, /Pexels usage limit reached/);
  });

  failMode = "no-results";
  await expectStockError(() => generateStockVideo({ query: "Harbor", aspectRatio: "16:9", targetDurationSec: 5 }), (err) => {
    assert.equal(err.code, "no_results");
    assert.equal(err.httpStatus, 422);
    assert.match(err.message, /found no stock video/);
  });

  failMode = "server";
  await expectStockError(() => generateStockImage({ query: "Harbor", aspectRatio: "16:9" }), (err) => {
    assert.equal(err.code, "server");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /Pexels had a server error \(HTTP 503\)/);
  });
});

test("rejects a stock download that is not the expected media type", async () => {
  failMode = "bad-file";
  await expectStockError(() => generateStockImage({ query: "Harbor", aspectRatio: "16:9" }), (err) => {
    assert.equal(err.code, "bad_reply");
    assert.match(err.message, /not a JPEG, PNG, or WebP image/);
  });
  await expectStockError(() => generateStockVideo({ query: "Harbor", aspectRatio: "16:9", targetDurationSec: 5 }), (err) => {
    assert.equal(err.code, "bad_reply");
    assert.match(err.message, /not an MP4 or WebM video/);
  });
});

test("rejects an empty scene prompt before calling Pexels", async () => {
  await expectStockError(() => generateStockImage({ query: "  ", aspectRatio: "16:9" }), (err) => {
    assert.equal(err.code, "bad_request");
    assert.equal(err.httpStatus, 400);
  });
  assert.equal(lastPhotoAuth, "");
});
