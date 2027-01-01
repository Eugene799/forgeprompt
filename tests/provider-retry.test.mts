import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isRetryableProviderFailure,
  retryDelayMs,
  withProviderRetry,
} from "../src/lib/provider-retry.ts";

class ProviderError extends Error {
  code: string;
  constructor(code: string) {
    super(`provider failed: ${code}`);
    this.code = code;
  }
}

test("retryDelayMs doubles the wait and caps it", () => {
  assert.equal(retryDelayMs(1, 100), 100);
  assert.equal(retryDelayMs(2, 100), 200);
  assert.equal(retryDelayMs(3, 100), 400);
  assert.equal(retryDelayMs(10, 1000), 5000);
  assert.equal(retryDelayMs(1, Number.NaN), 0);
});

test("only rate limit, server, and network provider failures are retryable", () => {
  assert.equal(isRetryableProviderFailure(new ProviderError("rate_limit")), true);
  assert.equal(isRetryableProviderFailure(new ProviderError("server")), true);
  assert.equal(isRetryableProviderFailure(new ProviderError("network")), true);
  assert.equal(isRetryableProviderFailure(new ProviderError("auth")), false);
  assert.equal(isRetryableProviderFailure(new ProviderError("blocked")), false);
  assert.equal(isRetryableProviderFailure(new ProviderError("timeout")), false);
  assert.equal(isRetryableProviderFailure(new Error("boom")), false);
  assert.equal(isRetryableProviderFailure(null), false);
});

test("retries short provider failures with a short wait, then succeeds", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const value = await withProviderRetry(
    async () => {
      calls += 1;
      if (calls === 1) throw new ProviderError("rate_limit");
      if (calls === 2) throw new ProviderError("server");
      return "done";
    },
    {
      baseDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  assert.equal(value, "done");
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [100, 200]);
});

test("does not retry auth or blocked provider failures", async () => {
  let calls = 0;
  await assert.rejects(
    withProviderRetry(
      async () => {
        calls += 1;
        throw new ProviderError("auth");
      },
      { sleep: async () => {} },
    ),
    /provider failed: auth/,
  );
  assert.equal(calls, 1);
});

test("stops after the last attempt and throws the last error", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  await assert.rejects(
    withProviderRetry(
      async () => {
        calls += 1;
        throw new ProviderError(`server`);
      },
      {
        attempts: 3,
        baseDelayMs: 50,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    ),
    /provider failed: server/,
  );
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [50, 100]);
});
