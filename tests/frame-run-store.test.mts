import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAME_RUN_RESUME_WINDOW_MS,
  isFrameRunLocked,
  parseStoredFrameRun,
  resumeFrameRunPlan,
  withFrameRunLock,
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
    startedAt: "2026-12-31T06:00:00.000Z",
    failed: [{ sceneId: "c", error: "HTTP 500" }],
  });
  assert.equal(parseStoredFrameRun(null), null);
  assert.equal(parseStoredFrameRun("not json"), null);
  assert.equal(parseStoredFrameRun(JSON.stringify({ sceneIds: [], startedAt: "2026-12-31T06:00:00.000Z" })), null);
  assert.equal(parseStoredFrameRun(JSON.stringify({ sceneIds: ["a"], startedAt: "bad" })), null);
  // The old stored mode field is ignored, so saved runs from earlier builds still resume.
  assert.equal(
    parseStoredFrameRun(JSON.stringify({ sceneIds: ["a"], mode: "weird", startedAt: "2026-12-31T06:00:00.000Z" }))?.sceneIds[0],
    "a",
  );
});

test("resumeFrameRunPlan only resumes a fresh run with pending scenes", () => {
  const startedAt = "2026-12-31T06:00:00.000Z";
  const run = { sceneIds: ["a", "b"], startedAt, failed: [] };
  const startMs = new Date(startedAt).getTime();
  assert.deepEqual(resumeFrameRunPlan(run, startMs + 1000), run);
  assert.equal(resumeFrameRunPlan(run, startMs + FRAME_RUN_RESUME_WINDOW_MS + 1), null);
  assert.equal(resumeFrameRunPlan(null, startMs), null);
  assert.equal(resumeFrameRunPlan({ ...run, sceneIds: [] }, startMs), null);
});

function setGlobals(values: Record<string, unknown>): () => void {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries(values)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  };
}

function fakeLocks() {
  const held = new Set<string>();
  return {
    async request(name: string, options: { ifAvailable?: boolean }, callback: (lock: { name: string } | null) => Promise<unknown>) {
      if (held.has(name)) {
        if (options?.ifAvailable) return callback(null);
        return;
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
    async query() {
      return { held: [...held].map((name) => ({ name })), pending: [] };
    },
  };
}

test("withFrameRunLock lets only one tab run a bulk frame run for a project", async () => {
  const restore = setGlobals({ navigator: { locks: fakeLocks() } });
  try {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const order: string[] = [];
    const first = withFrameRunLock("p1", async () => {
      order.push("first-start");
      markStarted();
      await gate;
      order.push("first-end");
    });
    await started;
    assert.equal(await isFrameRunLocked("p1"), true);
    assert.equal(await isFrameRunLocked("p2"), false);
    // A second tab cannot start the same project run while the first tab holds the lock.
    let secondRan = false;
    const second = await withFrameRunLock("p1", async () => {
      secondRan = true;
    });
    assert.equal(second, false);
    assert.equal(secondRan, false);
    // Another project can run at the same time.
    assert.equal(await withFrameRunLock("p2", async () => {
      order.push("other");
    }), true);
    openGate();
    assert.equal(await first, true);
    assert.equal(await isFrameRunLocked("p1"), false);
    assert.equal(await withFrameRunLock("p1", async () => {
      order.push("third");
    }), true);
    assert.deepEqual(order, ["first-start", "other", "first-end", "third"]);
  } finally {
    restore();
  }
});

test("withFrameRunLock falls back to a browser storage lease", async () => {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  const restore = setGlobals({ navigator: {}, window: { localStorage } });
  try {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const first = withFrameRunLock("p1", async () => {
      markStarted();
      await gate;
    });
    await started;
    assert.equal(await isFrameRunLocked("p1"), true);
    let secondRan = false;
    assert.equal(
      await withFrameRunLock("p1", async () => {
        secondRan = true;
      }),
      false,
    );
    assert.equal(secondRan, false);
    openGate();
    assert.equal(await first, true);
    assert.equal(await isFrameRunLocked("p1"), false);
    assert.equal(await withFrameRunLock("p1", async () => {}), true);
    // A claim left behind by a closed tab stops counting after it expires.
    data.set("promptforge:frame-run-lock:p1", JSON.stringify({ token: "old", expiresAt: Date.now() - 1 }));
    assert.equal(await isFrameRunLocked("p1"), false);
    assert.equal(await withFrameRunLock("p1", async () => {}), true);
  } finally {
    restore();
  }
});

test("withFrameRunLock uses the lease lock when the Web Lock request fails", async () => {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  const navigator = {
    locks: {
      async request() {
        throw new Error("lock manager unavailable");
      },
      async query() {
        throw new Error("lock manager unavailable");
      },
    },
  };
  const restore = setGlobals({ navigator, window: { localStorage } });
  try {
    let ran = false;
    assert.equal(
      await withFrameRunLock("p1", async () => {
        ran = true;
      }),
      true,
    );
    assert.equal(ran, true);
    assert.equal(await isFrameRunLocked("p1"), false);
  } finally {
    restore();
  }
});
