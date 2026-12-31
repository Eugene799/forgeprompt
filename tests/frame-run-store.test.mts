import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAME_RUN_RESUME_WINDOW_MS,
  parseStoredFrameRun,
  resumeFrameRunPlan,
} from "../src/lib/frame-run-store.ts";

test("parseStoredFrameRun reads a saved run and drops bad fields", () => {
  const run = parseStoredFrameRun(
    JSON.stringify({
      sceneIds: ["a", "b", 3, ""],
      mode: "missing",
      startedAt: "2026-12-31T06:00:00.000Z",
      failed: [{ sceneId: "c", error: "HTTP 500" }, { sceneId: "" }, null],
    }),
  );
  assert.deepEqual(run, {
    sceneIds: ["a", "b"],
    mode: "missing",
    startedAt: "2026-12-31T06:00:00.000Z",
    failed: [{ sceneId: "c", error: "HTTP 500" }],
  });
  assert.equal(parseStoredFrameRun(null), null);
  assert.equal(parseStoredFrameRun("not json"), null);
  assert.equal(parseStoredFrameRun(JSON.stringify({ sceneIds: [], mode: "all", startedAt: "2026-12-31T06:00:00.000Z" })), null);
  assert.equal(parseStoredFrameRun(JSON.stringify({ sceneIds: ["a"], mode: "all", startedAt: "bad" })), null);
  // Unknown modes fall back to "all".
  assert.equal(
    parseStoredFrameRun(JSON.stringify({ sceneIds: ["a"], mode: "weird", startedAt: "2026-12-31T06:00:00.000Z" }))?.mode,
    "all",
  );
});

test("resumeFrameRunPlan only resumes a fresh run with pending scenes", () => {
  const startedAt = "2026-12-31T06:00:00.000Z";
  const run = { sceneIds: ["a", "b"], mode: "all" as const, startedAt, failed: [] };
  const startMs = new Date(startedAt).getTime();
  assert.deepEqual(resumeFrameRunPlan(run, startMs + 1000), run);
  assert.equal(resumeFrameRunPlan(run, startMs + FRAME_RUN_RESUME_WINDOW_MS + 1), null);
  assert.equal(resumeFrameRunPlan(null, startMs), null);
  assert.equal(resumeFrameRunPlan({ ...run, sceneIds: [] }, startMs), null);
});
