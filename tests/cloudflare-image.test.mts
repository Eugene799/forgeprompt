import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  CLOUDFLARE_DEFAULT_ACCOUNT_ID,
  CLOUDFLARE_DEFAULT_MODEL,
  CLOUDFLARE_IMAGE_PROVIDER_NAME,
  generateFrameImage,
  ImageProviderError,
  imageProviderInfo,
} from "../src/lib/image.ts";

/**
 * Unit tests for the Cloudflare Workers AI storyboard frame provider.
 * A mocked fetch stands in for the Cloudflare API, so no token or network call is needed.
 */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const realFetch = globalThis.fetch;
let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mockJsonError(status: number, message: string): void {
  mockFetch(() => jsonResponse({ errors: [{ message }] }, status));
}

async function expectCloudflareError(check: (err: ImageProviderError) => void): Promise<void> {
  await assert.rejects(generateFrameImage({ prompt: "A stormy sea", aspectRatio: "16:9" }), (err: unknown) => {
    assert.ok(err instanceof ImageProviderError, `expected an ImageProviderError, got ${String(err)}`);
    assert.equal(err.provider, "cloudflare");
    check(err);
    return true;
  });
}

beforeEach(() => {
  process.env.IMAGE_PROVIDER = "cloudflare";
  process.env.CLOUDFLARE_API_TOKEN = "test-cloudflare-token";
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_IMAGE_MODEL;
  delete process.env.VIDEOGEN_API_KEY;
  fetchCalls = [];
  globalThis.fetch = realFetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("sends the Cloudflare request and reads a base64 image", async () => {
  assert.deepEqual(imageProviderInfo(), { name: CLOUDFLARE_IMAGE_PROVIDER_NAME, configured: true });
  mockFetch(() => jsonResponse({ result: { image: PNG.toString("base64") } }));

  const result = await generateFrameImage({ prompt: "A lighthouse in a storm", aspectRatio: "9:16" });

  assert.equal(result.provider, "cloudflare");
  assert.equal(result.model, CLOUDFLARE_DEFAULT_MODEL);
  assert.equal(result.mimeType, "image/png");
  assert.ok(Buffer.from(result.bytes).equals(PNG));

  assert.equal(fetchCalls.length, 1);
  assert.equal(
    fetchCalls[0].url,
    `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_DEFAULT_ACCOUNT_ID}/ai/run/${CLOUDFLARE_DEFAULT_MODEL}`,
  );
  const init = fetchCalls[0].init;
  assert.equal(init?.method, "POST");
  assert.equal((init?.headers as Record<string, string>)?.Authorization, "Bearer test-cloudflare-token");
  assert.deepEqual(JSON.parse(String(init?.body)), { prompt: "A lighthouse in a storm" });
});

test("auto-selects Cloudflare when only its token is set", () => {
  delete process.env.IMAGE_PROVIDER;
  delete process.env.VIDEOGEN_API_KEY;
  assert.deepEqual(imageProviderInfo(), { name: CLOUDFLARE_IMAGE_PROVIDER_NAME, configured: true });
});

test("accepts a binary JPEG response", async () => {
  mockFetch(() => new Response(new Uint8Array(JPEG), { status: 200, headers: { "content-type": "image/jpeg" } }));

  const result = await generateFrameImage({ prompt: "A quiet harbor", aspectRatio: "16:9" });

  assert.equal(result.mimeType, "image/jpeg");
  assert.ok(Buffer.from(result.bytes).equals(JPEG));
});

test("maps Cloudflare auth, rate-limit, and policy errors", async () => {
  mockJsonError(401, "Invalid API token");
  await expectCloudflareError((err) => {
    assert.equal(err.code, "auth");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /CLOUDFLARE_API_TOKEN/);
    assert.ok(!err.message.includes("test-cloudflare-token"));
  });

  mockJsonError(429, "Too many requests");
  await expectCloudflareError((err) => {
    assert.equal(err.code, "rate_limit");
    assert.equal(err.httpStatus, 429);
  });

  mockJsonError(400, "NSFW content blocked");
  await expectCloudflareError((err) => {
    assert.equal(err.code, "blocked");
    assert.equal(err.httpStatus, 422);
    assert.match(err.message, /refused this prompt/);
  });
});

test("rejects an empty or non-image response", async () => {
  mockFetch(() => new Response(new Uint8Array(), { status: 200, headers: { "content-type": "image/png" } }));
  await expectCloudflareError((err) => {
    assert.equal(err.code, "bad_reply");
    assert.equal(err.httpStatus, 502);
    assert.match(err.message, /empty image/);
  });

  mockFetch(() => new Response("not an image", { status: 200, headers: { "content-type": "text/plain" } }));
  await expectCloudflareError((err) => {
    assert.equal(err.code, "bad_reply");
    assert.match(err.message, /not a JPEG, PNG, or WebP image/);
  });
});

test("reports a missing Cloudflare token", async () => {
  delete process.env.CLOUDFLARE_API_TOKEN;

  assert.deepEqual(imageProviderInfo(), { name: CLOUDFLARE_IMAGE_PROVIDER_NAME, configured: false });

  await expectCloudflareError((err) => {
    assert.equal(err.code, "not_configured");
    assert.equal(err.httpStatus, 503);
    assert.match(err.message, /CLOUDFLARE_API_TOKEN/);
  });
  assert.equal(fetchCalls.length, 0);
});
