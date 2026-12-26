import { test } from "node:test";
import assert from "node:assert/strict";
import { bulkClipCreditEstimate, planBulkRun } from "../src/lib/bulk-plan.ts";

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

test("bulkClipCreditEstimate adds the VideoGen credits for all clips in a run", () => {
  assert.equal(bulkClipCreditEstimate([5, 5, 5], "STANDARD"), 150);
  assert.equal(bulkClipCreditEstimate([5, 10], "LOW"), 75);
  assert.equal(bulkClipCreditEstimate([4, 6], "HIGH"), 500);
  assert.equal(bulkClipCreditEstimate([], "MAX"), 0);
});
