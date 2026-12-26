import { test } from "node:test";
import assert from "node:assert/strict";
import { bulkClipCreditEstimate, bulkFailureFor, planBulkRun, summarizeBulkFailureRun } from "../src/lib/bulk-plan.ts";

test("planBulkRun previews how many items fit in the monthly plan", () => {
  assert.deepEqual(planBulkRun({ planned: 5, existing: 2, remaining: 3 }), {
    planned: 5,
    existing: 2,
    willGenerate: 3,
    overLimit: 2,
    planKnown: true,
    canStart: true,
  });
  assert.deepEqual(planBulkRun({ planned: 4, existing: 0, remaining: 10 }), {
    planned: 4,
    existing: 0,
    willGenerate: 4,
    overLimit: 0,
    planKnown: true,
    canStart: true,
  });
  assert.deepEqual(planBulkRun({ planned: 4, existing: 6, remaining: 0 }), {
    planned: 4,
    existing: 4,
    willGenerate: 0,
    overLimit: 4,
    planKnown: true,
    canStart: false,
  });
});

test("planBulkRun handles unknown usage, negative numbers, and empty runs", () => {
  assert.deepEqual(planBulkRun({ planned: 3, existing: 1, remaining: null }), {
    planned: 3,
    existing: 1,
    willGenerate: 3,
    overLimit: 0,
    planKnown: false,
    canStart: true,
  });
  assert.equal(planBulkRun({ planned: 0, existing: 0, remaining: 5 }).canStart, false);
  assert.equal(planBulkRun({ planned: -2, existing: 1, remaining: 5 }).planned, 0);
  assert.equal(planBulkRun({ planned: 2, existing: -1, remaining: 5 }).existing, 0);
  assert.equal(planBulkRun({ planned: 2, existing: 1, remaining: -4 }).willGenerate, 0);
  assert.equal(planBulkRun({ planned: Number.NaN, existing: 1, remaining: 5 }).planned, 0);
  assert.equal(planBulkRun({ planned: 2, existing: 1, remaining: Number.POSITIVE_INFINITY }).planKnown, false);
});

test("summarizeBulkFailureRun describes failed items in a Generate all run", () => {
  assert.equal(
    summarizeBulkFailureRun({ kind: "frames", planned: 4, made: 2, failed: 2, stopped: false, retry: false }),
    "2 of 4 key frames were saved. 2 failed.",
  );
  assert.equal(
    summarizeBulkFailureRun({ kind: "frames", planned: 1, made: 0, failed: 1, stopped: false, retry: false }),
    "0 of 1 key frame was saved. 1 failed.",
  );
  assert.equal(
    summarizeBulkFailureRun({ kind: "clips", planned: 2, made: 1, failed: 1, stopped: false, retry: true }),
    "1 of 2 retried video clips was saved. 1 failed.",
  );
  assert.equal(
    summarizeBulkFailureRun({ kind: "frames", planned: 4, made: 1, failed: 1, stopped: true, retry: false }),
    "Stopped after 2 of 4 key frames. 1 was saved and 1 failed.",
  );
  assert.equal(
    summarizeBulkFailureRun({ kind: "clips", planned: 3, made: 0, failed: 2, stopped: true, retry: true }),
    "Stopped after 2 of 3 retried video clips. 0 were saved and 2 failed.",
  );
});

test("bulkFailureFor finds the scene number and title, or leaves them empty when the scene is gone", () => {
  const scenes = [{ id: "a", title: "Hook" }, { id: "b", title: "Setup" }] as Parameters<typeof bulkFailureFor>[0];
  assert.deepEqual(bulkFailureFor(scenes, "b", "HTTP 500"), { sceneId: "b", sceneNumber: 2, title: "Setup", error: "HTTP 500" });
  assert.deepEqual(bulkFailureFor(scenes, "gone", "HTTP 500"), { sceneId: "gone", sceneNumber: 0, title: "", error: "HTTP 500" });
  assert.deepEqual(bulkFailureFor(null, "a", "x"), { sceneId: "a", sceneNumber: 0, title: "", error: "x" });
});

test("bulkClipCreditEstimate adds the VideoGen credits for all clips in a run", () => {
  assert.equal(bulkClipCreditEstimate([5, 5, 5], "STANDARD"), 150);
  assert.equal(bulkClipCreditEstimate([5, 10], "LOW"), 75);
  assert.equal(bulkClipCreditEstimate([4, 6], "HIGH"), 500);
  assert.equal(bulkClipCreditEstimate([], "MAX"), 0);
});
