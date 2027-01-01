import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage as HttpRequest,
  type Server as HttpServer,
} from "node:http";
import { createServer as createNetServer } from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * API test against the real Next.js server, Supabase Auth, and Supabase Postgres.
 *
 * It starts a production server on a free port with LLM_PROVIDER=local, so project
 * creation writes the built-in template blueprint and needs no AI key. Auth and
 * project rows use the project from NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
 * (.env.local, .env, or process env). Confirm email must be off in Supabase Auth
 * for sign-up to return a session.
 *
 * Each run creates throwaway Auth users with random emails and deletes every
 * project it creates. The owner and intruder accounts stay in the Supabase project
 * because the publishable key cannot delete Auth users. Delete them in the dashboard
 * if needed. The auth test user is removed when SUPABASE_SERVICE_ROLE_KEY is set.
 *
 * Run it with `npm run test:api` (which builds first) or `npm test`.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");

let server: ChildProcess | null = null;
let baseUrl = "";
// A unique client address per run keeps shared rate limits from carrying over between runs.
const testClientIp = `2001:db8::${randomUUID().slice(0, 8)}`;
let owner: Session | null = null;
let intruder: Session | null = null;
let authTestUser: { id: string } | null = null;
let imageApi: HttpServer | null = null;
let imageApiBase = "";
const framePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);
// Minimal MP4 header: size + "ftyp" + brand. Enough for the video type check.
const clipMp4 = Buffer.from("000000186674797069736f6d0000020069736f6d", "hex");
const imageRequests: Array<{ prompt: string; aspectRatio: unknown; quality: string; auth: string }> = [];
const clipExecutions = new Map<string, { prompt: string; startedAt: number }>();
let clipVideoToolCount = 0;
let failedClipToolCount = 0;
let clipUploadCount = 0;
let lastClipQuality = "";

function readRequestText(req: HttpRequest): Promise<string> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => resolve(raw));
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForServer(url: string, child: ChildProcess, logs: string[]): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Next.js server exited early (${child.exitCode}):\n${logs.join("")}`);
    }
    try {
      const res = await fetch(`${url}/login`, { redirect: "manual" });
      if (res.status === 200) return;
    } catch {
      // The server is not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Next.js server did not become ready in time:\n${logs.join("")}`);
}

function newestMtimeMs(target: string): number {
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    newest = Math.max(newest, newestMtimeMs(path.join(target, entry.name)));
  }
  return newest;
}

function signalServer(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to signaling the direct child only.
    }
  }
  child.kill(signal);
}

function envFileText(): string {
  return [".env.local", ".env"]
    .map((name) => path.join(root, name))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
}

/** Reads an env value from the process or from .env.local/.env. */
function envValue(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  const match = envFileText().match(new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, "m"));
  return match ? match[1].replace(/^['"]|['"]$/g, "") : undefined;
}

async function deleteAllProjects(session: Session): Promise<void> {
  if (!session.hasAuthCookie()) return;
  try {
    const list = await session.request("/api/projects");
    if (list.status !== 200) return;
    for (const project of (list.body?.projects ?? []) as Array<{ id: string }>) {
      await session.request(`/api/projects/${project.id}`, { method: "DELETE" });
    }
  } catch {
    // Best-effort cleanup only.
  }
}

before(async () => {
  const buildId = path.join(root, ".next", "BUILD_ID");
  assert.ok(
    fs.existsSync(buildId),
    "No production build found. Run `npm run test:api` (it builds first) or `npm run build`.",
  );
  const newestSource = Math.max(
    newestMtimeMs(path.join(root, "src")),
    newestMtimeMs(path.join(root, "next.config.ts")),
  );
  assert.ok(
    newestSource <= fs.statSync(buildId).mtimeMs,
    "The production build is older than the source. Run `npm run test:api` (it builds first) or `npm run build`.",
  );

  const envText = envFileText();
  assert.ok(
    process.env.NEXT_PUBLIC_SUPABASE_URL || envText.includes("NEXT_PUBLIC_SUPABASE_URL"),
    "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).",
  );
  assert.ok(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      /NEXT_PUBLIC_SUPABASE_(PUBLISHABLE|ANON)_KEY/.test(envText),
    "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).",
  );

  // Local fake VideoGen server: the frame and clip tests need no real key or network call.
  imageApi = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/v1/files/upload") {
      await readRequestText(req);
      const fileId = `vg_upload_${++clipUploadCount}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ fileId, uploadUrl: `${imageApiBase}/upload/${fileId}` }));
      return;
    }
    if (req.method === "PUT" && url.pathname.startsWith("/upload/")) {
      await readRequestText(req);
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }
    const hydrateMatch = /^\/v1\/files\/([^/]+)\/hydrate$/.exec(url.pathname);
    if (req.method === "POST" && hydrateMatch) {
      await readRequestText(req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          fileId: decodeURIComponent(hydrateMatch[1]),
          type: "IMAGE",
          downloadSource: { status: "ready", url: `${imageApiBase}/files/frame.png`, width: 1, height: 1 },
        }),
      );
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/tools/generate-video-clip") {
      const raw = await readRequestText(req);
      let prompt = "";
      let quality = "";
      try {
        const parsed = JSON.parse(raw) as { prompt?: unknown; quality?: unknown };
        prompt = String(parsed.prompt ?? "");
        quality = String(parsed.quality ?? "");
      } catch {
        prompt = "";
        quality = "";
      }
      lastClipQuality = quality;
      if (prompt.includes("TRIGGER_VIDEO_FAIL")) {
        failedClipToolCount += 1;
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Service unavailable", code: "internal_error" }));
        return;
      }
      const toolExecutionId = `vg_video_tool_${++clipVideoToolCount}`;
      clipExecutions.set(toolExecutionId, { prompt, startedAt: Date.now() });
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ toolExecutionId }));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/v1/tools/executions/vg_video_tool_")) {
      const toolExecutionId = url.pathname.split("/").pop() ?? "";
      const execution = clipExecutions.get(toolExecutionId);
      const elapsed = execution ? Date.now() - execution.startedAt : 0;
      const prompt = execution?.prompt ?? "";
      const slow = prompt.includes("TRIGGER_VIDEO_SLOW") || prompt.includes("TRIGGER_VIDEO_HANG");
      const hang = prompt.includes("TRIGGER_VIDEO_HANG");
      if (slow && elapsed < (hang ? 7500 : 3500)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ toolExecutionId, status: "running", results: [] }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          toolExecutionId,
          status: "succeeded",
          results: [
            {
              fileId: "vg_file_clip",
              type: "VIDEO",
              downloadUrl: `${imageApiBase}/files/clip.mp4`,
              file: {
                fileId: "vg_file_clip",
                downloadSource: { status: "ready", url: `${imageApiBase}/files/clip.mp4`, width: 1280, height: 720 },
              },
            },
          ],
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/clip.mp4") {
      res.writeHead(200, { "content-type": "video/mp4", "content-length": String(clipMp4.byteLength) });
      res.end(clipMp4);
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/tools/generate-image") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          // Keep the empty body.
        }
        const prompt = String(body.prompt ?? "");
        imageRequests.push({
          prompt,
          aspectRatio: body.aspectRatio,
          quality: String(body.quality ?? ""),
          auth: String(req.headers.authorization ?? ""),
        });
        if (prompt.includes("TRIGGER_RATE_LIMIT")) {
          res.writeHead(429, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "Too many requests", code: "rate_limited" }));
          return;
        }
        if (prompt.includes("TRIGGER_POLICY")) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "The prompt violates the content policy.", code: "moderation_blocked" }));
          return;
        }
        res.writeHead(202, { "content-type": "application/json" });
        res.end(JSON.stringify({ toolExecutionId: `vg_tool_${imageRequests.length}` }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/v1/tools/executions/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          toolExecutionId: url.pathname.split("/").pop(),
          status: "succeeded",
          results: [
            {
              fileId: "vg_file_frame",
              type: "IMAGE",
              downloadUrl: `${imageApiBase}/files/frame.png`,
              file: { fileId: "vg_file_frame", downloadSource: { status: "ready", width: 720, height: 1280 } },
            },
          ],
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/files/frame.png") {
      res.writeHead(200, { "content-type": "image/png", "content-length": String(framePng.byteLength) });
      res.end(framePng);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) => imageApi!.listen(0, "127.0.0.1", () => resolve()));
  const imageAddress = imageApi.address();
  const imagePort = typeof imageAddress === "object" && imageAddress ? imageAddress.port : 0;
  imageApiBase = `http://127.0.0.1:${imagePort}`;

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const logs: string[] = [];
  server = spawn(process.execPath, [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: root,
    env: {
      ...process.env,
      LLM_PROVIDER: "local",
      OLLAMA_API_KEY: "",
      OPENAI_API_KEY: "",
      LLM_API_KEY: "",
      NEXT_TELEMETRY_DISABLED: "1",
      // Keep manual checkpoints throttled for the whole test run so the quick second edit stays out of history.
      VERSION_CHECKPOINT_COOLDOWN_MS: "600000",
      // Storyboard frames use the local fake VideoGen server. Stock media stays off.
      VIDEOGEN_API_KEY: "test-videogen-key",
      VIDEOGEN_BASE_URL: imageApiBase,
      VIDEOGEN_IMAGE_POLL_MS: "5",
      VIDEOGEN_VIDEO_POLL_MS: "25",
      IMAGE_TIMEOUT_MS: "5000",
      // Shorten the stale-job window so the tests can check the refund path.
      CLIP_JOB_STALE_MS: "5000",
      PEXELS_API_KEY: "",
      PEXELS_BASE_URL: "",
      // Billing stays off in tests; the webhook secret lets the signature guard run.
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "test-webhook-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  server.stdout?.on("data", (chunk) => logs.push(String(chunk)));
  server.stderr?.on("data", (chunk) => logs.push(String(chunk)));
  await waitForServer(baseUrl, server, logs);
});

after(async () => {
  // Remove projects from failed runs too (the owner and intruder sessions are reusable).
  if (owner) await deleteAllProjects(owner);
  if (intruder) await deleteAllProjects(intruder);

  const serviceKey = envValue("SUPABASE_SERVICE_ROLE_KEY");
  const supabaseUrl = envValue("NEXT_PUBLIC_SUPABASE_URL");
  if (authTestUser && serviceKey && supabaseUrl) {
    await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/admin/users/${authTestUser.id}`, {
      method: "DELETE",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    }).catch(() => {});
  }

  const child = server;
  server = null;
  if (child && child.exitCode === null) {
    signalServer(child, "SIGTERM");
    await Promise.race([
      new Promise<void>((resolve) => child.once("exit", () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 4000)),
    ]);
    if (child.exitCode === null) signalServer(child, "SIGKILL");
  }

  if (imageApi) {
    const api = imageApi;
    imageApi = null;
    await new Promise<void>((resolve) => {
      api.close(() => resolve());
      api.closeAllConnections();
    });
  }
});

function setCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

/** A minimal cookie jar: keeps every Supabase Auth cookie for one test user. */
class Session {
  private cookies = new Map<string, string>();

  hasAuthCookie(): boolean {
    return [...this.cookies.keys()].some((name) => name.startsWith("sb-"));
  }

  async request(
    pathname: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: any }> {
    const headers = new Headers();
    headers.set("x-forwarded-for", testClientIp);
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    let payload: string | undefined;
    if (init.body !== undefined) {
      headers.set("content-type", "application/json");
      payload = JSON.stringify(init.body);
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: init.method ?? (payload ? "POST" : "GET"),
      headers,
      body: payload,
      redirect: "manual",
    });
    for (const raw of setCookies(res)) {
      const [pair, ...attributes] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  }

  /** Sends one signed Stripe webhook to the app. */
  async webhook(event: Record<string, unknown>, secret = "test-webhook-secret"): Promise<{ status: number; body: any }> {
    const payload = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
    const res = await fetch(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${timestamp},v1=${signature}`,
        "x-forwarded-for": testClientIp,
      },
      body: payload,
    });
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  }

  /** GET a binary response (for frame images) with the session cookies. */
  async rawGet(pathname: string): Promise<{ status: number; contentType: string; bytes: Buffer }> {
    const headers = new Headers();
    headers.set("x-forwarded-for", testClientIp);
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const res = await fetch(`${baseUrl}${pathname}`, { headers, redirect: "manual" });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, contentType: res.headers.get("content-type") ?? "", bytes };
  }
}

test("project creation and access guards", { timeout: 180_000 }, async (t) => {
  const projectIdea = "A lighthouse keeper finds a message in a bottle that predicts tomorrows storm.";
  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const password = `Pf-${randomUUID()}`;

  await t.test("guards reject requests without a session", async () => {
    const anonymous = new Session();
    assert.equal((await anonymous.request("/api/projects")).status, 401);
    assert.equal((await anonymous.request("/api/projects/prj_missing")).status, 401);
    assert.equal((await anonymous.request("/api/projects/prj_missing", { method: "DELETE" })).status, 401);
    assert.equal(
      (await anonymous.request("/api/projects/prj_missing/generate", { method: "POST", body: { action: "full" } }))
        .status,
      401,
    );
    assert.equal((await anonymous.request("/api/projects/prj_missing/versions")).status, 401);
    assert.equal(
      (await anonymous.request("/api/projects/prj_missing/versions", {
        method: "POST",
        body: { action: "restore", versionId: "ver_missing" },
      })).status,
      401,
    );
    const create = await anonymous.request("/api/projects", { method: "POST", body: { idea: projectIdea } });
    assert.equal(create.status, 401);
    assert.equal(create.body.error, "Not signed in.");
    const urlPrompt = await anonymous.request("/api/url-to-prompt", {
      method: "POST",
      body: { url: "https://example.com/article" },
    });
    assert.equal(urlPrompt.status, 401);
    assert.equal(urlPrompt.body.error, "Not signed in.");
    assert.equal((await anonymous.request("/api/billing")).status, 401);
    assert.equal(
      (await anonymous.request("/api/billing/checkout", { method: "POST", body: { plan: "pro" } })).status,
      401,
    );
    assert.equal((await anonymous.request("/api/billing/portal", { method: "POST" })).status, 401);
  });

  const ownerSession = new Session();
  owner = ownerSession;
  let projectId = "";
  let projectTitle = "";

  await t.test("an owner can create, list and read a project", async () => {
    const signup = await ownerSession.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Owner One", email: `pf-api-owner-${suffix}@example.com`, password },
    });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    assert.equal(signup.body.user.name, "Owner One");
    assert.ok(ownerSession.hasAuthCookie(), "signup sets the Supabase Auth session cookie");

    const tooShort = await ownerSession.request("/api/projects", { method: "POST", body: { idea: "short" } });
    assert.equal(tooShort.status, 400);
    const malformed = await ownerSession.request("/api/projects", { method: "POST", body: null });
    assert.equal(malformed.status, 400);

    const created = await ownerSession.request("/api/projects", {
      method: "POST",
      body: {
        idea: projectIdea,
        contentType: "short-form",
        format: "30s",
        style: "Cinematic",
        mood: "Mysterious",
        aspectRatio: "9:16",
        language: "English",
        narrationStyle: "cinematic",
        targetImageModel: "midjourney",
        targetVideoModel: "wan",
        sceneCount: 2,
        durationSec: 30,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const project = created.body.project;
    projectId = project.id;
    projectTitle = project.title;
    assert.match(projectId, /^prj_/);
    assert.ok(projectTitle.length > 0);
    assert.equal(project.blueprint.generatedBy, "local");
    assert.equal(project.blueprint.scenes.length, 2);
    assert.equal(project.sceneCount, 2);
    assert.equal(project.durationSec, 30);

    const scenes = project.blueprint.scenes as Array<{
      id: string;
      description: string;
      durationSec: number;
      imagePrompt: string;
      videoPrompt: string;
    }>;
    assert.equal(scenes.reduce((sum, s) => sum + s.durationSec, 0), 30);
    for (const scene of scenes) {
      assert.ok(scene.description.length > 0);
      assert.match(scene.imagePrompt, /--ar 9:16 --style raw$/);
      assert.match(scene.videoPrompt, /Motion notes:/);
    }

    const list = await ownerSession.request("/api/projects");
    assert.equal(list.status, 200);
    assert.deepEqual(
      (list.body.projects as Array<{ id: string }>).map((p) => p.id),
      [projectId],
    );

    const fetched = await ownerSession.request(`/api/projects/${projectId}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.project.id, projectId);
    assert.equal(fetched.body.project.title, projectTitle);

    const badPatch = await ownerSession.request(`/api/projects/${projectId}`, { method: "PATCH", body: null });
    assert.equal(badPatch.status, 400);
    const badGenerate = await ownerSession.request(`/api/projects/${projectId}/generate`, {
      method: "POST",
      body: null,
    });
    assert.equal(badGenerate.status, 400);
  });

  await t.test("url to prompt refuses private addresses", async () => {
    for (const url of [
      "http://127.0.0.1:3000/login",
      "http://localhost/",
      "http://10.0.0.5/",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      const res = await ownerSession.request("/api/url-to-prompt", { method: "POST", body: { url } });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.error, "This link points to a private address.");
    }
    const missing = await ownerSession.request("/api/url-to-prompt", { method: "POST", body: { url: "  " } });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error, "Enter a web link.");
  });

  await t.test("another signed-in user cannot read or change the project", async () => {
    const other = new Session();
    intruder = other;
    const signup = await other.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Other User", email: `pf-api-other-${suffix}@example.com`, password },
    });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    assert.ok(other.hasAuthCookie(), "signup sets the Supabase Auth session cookie");

    assert.equal((await other.request(`/api/projects/${projectId}`)).status, 404);
    assert.equal(
      (await other.request(`/api/projects/${projectId}`, { method: "PATCH", body: { title: "Stolen title" } })).status,
      404,
    );
    assert.equal(
      (await other.request(`/api/projects/${projectId}/generate`, { method: "POST", body: { action: "full" } }))
        .status,
      404,
    );
    assert.equal((await other.request(`/api/projects/${projectId}/versions`)).status, 404);
    assert.equal(
      (await other.request(`/api/projects/${projectId}/versions`, {
        method: "POST",
        body: { action: "restore", versionId: "ver_any" },
      })).status,
      404,
    );
    assert.equal(
      (await other.request(`/api/projects/${projectId}/versions`, { method: "POST", body: { action: "undo" } })).status,
      404,
    );
    assert.equal((await other.request(`/api/projects/${projectId}`, { method: "DELETE" })).status, 404);

    const otherList = await other.request("/api/projects");
    assert.equal(otherList.status, 200);
    assert.equal(otherList.body.projects.length, 0);

    // The owner's project is unchanged after the blocked requests.
    const stillThere = await ownerSession.request(`/api/projects/${projectId}`);
    assert.equal(stillThere.status, 200);
    assert.equal(stillThere.body.project.title, projectTitle);
  });

  await t.test("guided rewrites, version history, restore and undo", { timeout: 90_000 }, async () => {
    type VersionRow = {
      id: string;
      kind: string;
      label: string;
      title: string;
      logline: string;
      sceneCount: number;
      createdAt: string;
    };
    const listVersions = async () => {
      const res = await ownerSession.request(`/api/projects/${projectId}/versions`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.versions as VersionRow[];
    };

    // Project creation saves the first blueprint as the initial version; nothing is older, so Undo is off.
    const initialVersionsRes = await ownerSession.request(`/api/projects/${projectId}/versions`);
    assert.equal(initialVersionsRes.status, 200);
    assert.equal(initialVersionsRes.body.canUndo, false);
    const initialVersions = initialVersionsRes.body.versions as VersionRow[];
    assert.equal(initialVersions.length, 1);
    assert.equal(initialVersions[0].kind, "initial");
    assert.equal(initialVersions[0].label, "Initial blueprint");
    assert.equal(initialVersions[0].sceneCount, 2);
    assert.equal(initialVersions[0].title, projectTitle);

    // A manual edit is saved as a checkpoint in history.
    const beforeEdit = await ownerSession.request(`/api/projects/${projectId}`);
    const edited = structuredClone(beforeEdit.body.project.blueprint);
    edited.scenes[0].title = "Edited by hand";
    edited.scenes[0].imagePrompt = "A hand-written image prompt.";
    edited.scenes[0].videoPrompt = "A hand-written video prompt.";
    edited.concept = "A short mystery about a message from the sea. It follows one keeper.";
    const patch = await ownerSession.request(`/api/projects/${projectId}`, {
      method: "PATCH",
      body: { blueprint: edited },
    });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    const editedBlueprint = patch.body.project.blueprint;
    assert.equal(editedBlueprint.scenes[0].title, "Edited by hand");
    const afterEditVersions = await listVersions();
    assert.equal(afterEditVersions.length, 2);
    assert.equal(afterEditVersions[0].kind, "manual");
    assert.equal(afterEditVersions[0].label, "Manual edit");
    const manualVersionId = afterEditVersions[0].id;

    // A quick second edit stays out of history while the manual checkpoint cooldown runs.
    const quick = structuredClone(editedBlueprint);
    quick.scenes[0].narration = "A quick second manual edit.";
    const quickPatch = await ownerSession.request(`/api/projects/${projectId}`, {
      method: "PATCH",
      body: { blueprint: quick },
    });
    assert.equal(quickPatch.status, 200, JSON.stringify(quickPatch.body));
    assert.equal((await listVersions()).length, 2, "manual checkpoints are throttled");
    const quickBlueprint = quickPatch.body.project.blueprint;

    // A structural checkpoint save records the state that is about to be replaced,
    // even when settings change in the same request.
    const rebuilt = structuredClone(quickBlueprint);
    rebuilt.scenes[0].imagePrompt = "Rebuilt image prompt.";
    const rebuildPatch = await ownerSession.request(`/api/projects/${projectId}`, {
      method: "PATCH",
      body: {
        blueprint: rebuilt,
        settings: {
          style: "Animated",
          aspectRatio: "16:9",
          targetImageModel: "stable-diffusion",
          targetVideoModel: "universal",
          language: "Spanish",
        },
        checkpoint: true,
        checkpointLabel: "Before prompt rebuild",
      },
    });
    assert.equal(rebuildPatch.status, 200, JSON.stringify(rebuildPatch.body));
    assert.equal(rebuildPatch.body.project.style, "Animated");
    assert.equal(rebuildPatch.body.project.aspectRatio, "16:9");
    assert.equal(rebuildPatch.body.project.targetImageModel, "stable-diffusion");
    assert.equal(rebuildPatch.body.project.language, "Spanish");
    const afterRebuildVersions = await listVersions();
    assert.equal(afterRebuildVersions.length, 3);
    assert.equal(afterRebuildVersions[0].kind, "manual");
    assert.equal(afterRebuildVersions[0].label, "Before prompt rebuild");
    const beforeRebuildVersionId = afterRebuildVersions[0].id;

    // Restoring the checkpoint brings back the hand-edited prompts and the old settings together.
    const restoreEdited = await ownerSession.request(`/api/projects/${projectId}/versions`, {
      method: "POST",
      body: { action: "restore", versionId: beforeRebuildVersionId },
    });
    assert.equal(restoreEdited.status, 200, JSON.stringify(restoreEdited.body));
    assert.deepEqual(restoreEdited.body.project.blueprint, quickBlueprint);
    assert.equal(restoreEdited.body.project.style, "Cinematic");
    assert.equal(restoreEdited.body.project.aspectRatio, "9:16");
    assert.equal(restoreEdited.body.project.targetImageModel, "midjourney");
    assert.equal(restoreEdited.body.project.targetVideoModel, "wan");
    assert.equal(restoreEdited.body.project.language, "English");
    assert.equal(restoreEdited.body.project.title, projectTitle);
    assert.equal(restoreEdited.body.canUndo, true);

    // Put the first hand-edited blueprint back for the rewrite tests.
    const restoreFirst = await ownerSession.request(`/api/projects/${projectId}/versions`, {
      method: "POST",
      body: { action: "restore", versionId: manualVersionId },
    });
    assert.equal(restoreFirst.status, 200, JSON.stringify(restoreFirst.body));
    assert.deepEqual(restoreFirst.body.project.blueprint, editedBlueprint);

    // Guidance validation.
    const sceneId = edited.scenes[0].id as string;
    for (const body of [
      { action: "scene-prompts", sceneId, kind: "image", guidance: 12 },
      { action: "scene-prompts", sceneId, kind: "image", guidance: "x".repeat(501) },
      { action: "full", guidance: { text: "darker" } },
    ]) {
      const bad = await ownerSession.request(`/api/projects/${projectId}/generate`, { method: "POST", body });
      assert.equal(bad.status, 400, JSON.stringify(bad.body));
    }

    // Guided image prompt rewrite.
    const imageRes = await ownerSession.request(`/api/projects/${projectId}/generate`, {
      method: "POST",
      body: { action: "scene-prompts", sceneId, kind: "image", guidance: "Make it darker and use a closer shot" },
    });
    assert.equal(imageRes.status, 200, JSON.stringify(imageRes.body));
    assert.equal(imageRes.body.guided, true);
    assert.equal(imageRes.body.usedAi, false);
    const afterImage = imageRes.body.project.blueprint;
    assert.notEqual(afterImage.scenes[0].imagePrompt, "A hand-written image prompt.");
    assert.match(afterImage.scenes[0].imagePrompt, /Lighting: low-key dramatic lighting with deep shadows/);
    assert.match(afterImage.scenes[0].imagePrompt, /Composition: tight framing with negative space/);
    assert.match(afterImage.scenes[0].imagePrompt, /Darker, tense mood with low-key lighting, closer framing\./);
    assert.match(afterImage.scenes[0].imagePrompt, /--ar 9:16 --style raw$/);
    assert.equal(afterImage.scenes[0].videoPrompt, "A hand-written video prompt.");
    assert.equal(afterImage.scenes[1].imagePrompt, editedBlueprint.scenes[1].imagePrompt);
    const afterImageVersions = await listVersions();
    assert.equal(afterImageVersions[0].kind, "before_rewrite");
    assert.match(afterImageVersions[0].label, /guided scene prompt rewrite/i);
    assert.match(afterImageVersions[0].label, /Scene 1 \(image\)/);
    assert.match(afterImageVersions[0].label, /Make it darker and use a closer shot/);

    // Guided video prompt rewrite updates direction fields and camera movement.
    const videoRes = await ownerSession.request(`/api/projects/${projectId}/generate`, {
      method: "POST",
      body: { action: "scene-prompts", sceneId, kind: "video", guidance: "Use a closer camera and add rain" },
    });
    assert.equal(videoRes.status, 200, JSON.stringify(videoRes.body));
    const afterVideo = videoRes.body.project.blueprint;
    assert.notEqual(afterVideo.scenes[0].videoPrompt, "A hand-written video prompt.");
    assert.equal(afterVideo.scenes[0].videoDirection.camera, "Slow push-in to a tight close-up");
    assert.equal(afterVideo.scenes[0].cameraMovement, "Slow push-in to a tight close-up");
    assert.match(afterVideo.scenes[0].videoDirection.environment, /steady rain falls through the scene/);
    assert.match(afterVideo.scenes[0].videoPrompt, /steady rain falls through the scene/);
    assert.equal(afterVideo.scenes[1].videoPrompt, editedBlueprint.scenes[1].videoPrompt);

    // Guided blueprint rewrite keeps manual edits that the guidance does not touch.
    const fullRes = await ownerSession.request(`/api/projects/${projectId}/generate`, {
      method: "POST",
      body: { action: "full", guidance: "Make it darker and add a twist" },
    });
    assert.equal(fullRes.status, 200, JSON.stringify(fullRes.body));
    assert.equal(fullRes.body.guided, true);
    const guidedBlueprint = fullRes.body.project.blueprint;
    assert.equal(guidedBlueprint.scenes[0].title, "Edited by hand");
    assert.equal(guidedBlueprint.scenes[0].id, sceneId);
    assert.match(guidedBlueprint.concept, /Creative direction: Darker, tense mood with low-key lighting/);
    assert.ok(guidedBlueprint.plot.some((line: string) => /^Twist:/.test(line)));
    for (const scene of guidedBlueprint.scenes as Array<{ videoDirection: { lighting: string }; imagePrompt: string }>) {
      assert.match(scene.videoDirection.lighting, /low-key dramatic lighting/);
      assert.match(scene.imagePrompt, /Darker, tense mood with low-key lighting/);
    }
    const afterFullVersions = await listVersions();
    assert.match(afterFullVersions[0].label, /guided blueprint rewrite/i);
    assert.match(afterFullVersions[0].label, /Make it darker and add a twist/);
    assert.equal(afterFullVersions[0].kind, "before_rewrite");

    // Shortening guidance trims the text fields and keeps the scene prompts from the last rewrite.
    const preShort = fullRes.body.project.blueprint;
    const shortRes = await ownerSession.request(`/api/projects/${projectId}/generate`, {
      method: "POST",
      body: { action: "full", guidance: "Shorten the logline and concept" },
    });
    assert.equal(shortRes.status, 200, JSON.stringify(shortRes.body));
    const shortBlueprint = shortRes.body.project.blueprint;
    assert.equal(shortBlueprint.concept, "A short mystery about a message from the sea.");
    assert.ok(!shortBlueprint.concept.includes("Creative direction:"));
    assert.equal(shortBlueprint.scenes[0].imagePrompt, preShort.scenes[0].imagePrompt);
    assert.equal(shortBlueprint.scenes[0].videoPrompt, preShort.scenes[0].videoPrompt);

    // Restore a saved version with the manual edits, then undo and walk further back.
    const preRestore = shortBlueprint;
    const restoreRes = await ownerSession.request(`/api/projects/${projectId}/versions`, {
      method: "POST",
      body: { action: "restore", versionId: manualVersionId },
    });
    assert.equal(restoreRes.status, 200, JSON.stringify(restoreRes.body));
    assert.deepEqual(restoreRes.body.project.blueprint, editedBlueprint);
    assert.equal(restoreRes.body.restoredVersionId, manualVersionId);
    assert.equal(restoreRes.body.canUndo, true);
    assert.ok(typeof restoreRes.body.undoVersionId === "string" && restoreRes.body.undoVersionId.length > 0);
    const undoVersionId = restoreRes.body.undoVersionId as string;
    const restoredVersions = restoreRes.body.versions as VersionRow[];
    const undoRow = restoredVersions.find((v) => v.id === undoVersionId);
    assert.ok(undoRow, "restore saves the previous state as a version");
    assert.equal(undoRow.kind, "before_restore");
    assert.match(undoRow.label, /Before restoring version from/);

    // Undo puts the pre-restore state back.
    const undoRes = await ownerSession.request(`/api/projects/${projectId}/versions`, {
      method: "POST",
      body: { action: "undo" },
    });
    assert.equal(undoRes.status, 200, JSON.stringify(undoRes.body));
    assert.deepEqual(undoRes.body.project.blueprint, preRestore);
    assert.equal(undoRes.body.restoredVersionId, undoVersionId);
    assert.equal(undoRes.body.canUndo, true);
    const secondUndoVersionId = undoRes.body.undoVersionId as string;
    assert.ok(typeof secondUndoVersionId === "string" && secondUndoVersionId.length > 0);
    const secondUndoRow = (undoRes.body.versions as VersionRow[]).find((v) => v.id === secondUndoVersionId);
    assert.equal(secondUndoRow?.kind, "before_undo");

    // A second undo steps further back instead of toggling to the restored version.
    const undoAgain = await ownerSession.request(`/api/projects/${projectId}/versions`, {
      method: "POST",
      body: { action: "undo" },
    });
    assert.equal(undoAgain.status, 200, JSON.stringify(undoAgain.body));
    assert.deepEqual(undoAgain.body.project.blueprint, preShort);
    assert.notEqual(undoAgain.body.restoredVersionId, secondUndoVersionId);
    assert.equal(undoAgain.body.canUndo, true);

    // Restoring the undo snapshot brings the manual edits back again.
    const redoRes = await ownerSession.request(`/api/projects/${projectId}/versions`, {
      method: "POST",
      body: { action: "restore", versionId: secondUndoVersionId },
    });
    assert.equal(redoRes.status, 200, JSON.stringify(redoRes.body));
    assert.deepEqual(redoRes.body.project.blueprint, editedBlueprint);
    assert.equal(redoRes.body.project.style, "Cinematic");
    assert.equal(redoRes.body.project.aspectRatio, "9:16");

    // Validation and missing version guards.
    assert.equal(
      (await ownerSession.request(`/api/projects/${projectId}/versions`, { method: "POST", body: null })).status,
      400,
    );
    assert.equal(
      (await ownerSession.request(`/api/projects/${projectId}/versions`, { method: "POST", body: { action: "nope" } }))
        .status,
      400,
    );
    assert.equal(
      (await ownerSession.request(`/api/projects/${projectId}/versions`, { method: "POST", body: { action: "restore" } }))
        .status,
      400,
    );
    assert.equal(
      (
        await ownerSession.request(`/api/projects/${projectId}/versions`, {
          method: "POST",
          body: { action: "restore", versionId: "ver_missing" },
        })
      ).status,
      404,
    );

    // Versions belong to one project: another project cannot restore them, and a fresh project has nothing to undo.
    const otherProject = await ownerSession.request("/api/projects", {
      method: "POST",
      body: {
        idea: "A baker waits in the rain while a stray cat guards the shop.",
        contentType: "short-form",
        format: "15s",
        sceneCount: 1,
        durationSec: 15,
        targetImageModel: "midjourney",
      },
    });
    assert.equal(otherProject.status, 201, JSON.stringify(otherProject.body));
    const otherId = otherProject.body.project.id as string;
    const otherVersions = await ownerSession.request(`/api/projects/${otherId}/versions`);
    assert.equal(otherVersions.status, 200);
    assert.equal(otherVersions.body.versions.length, 1);
    assert.equal(otherVersions.body.canUndo, false);
    assert.equal(
      (
        await ownerSession.request(`/api/projects/${otherId}/versions`, {
          method: "POST",
          body: { action: "restore", versionId: manualVersionId },
        })
      ).status,
      404,
    );

    // After a manual edit, undo returns to the initial version; a second undo has nothing older to restore.
    const otherEdit = structuredClone(otherProject.body.project.blueprint);
    otherEdit.logline = "A baker waits in the rain.";
    const otherPatch = await ownerSession.request(`/api/projects/${otherId}`, {
      method: "PATCH",
      body: { blueprint: otherEdit },
    });
    assert.equal(otherPatch.status, 200, JSON.stringify(otherPatch.body));
    const otherAfterEdit = await ownerSession.request(`/api/projects/${otherId}/versions`);
    assert.equal(otherAfterEdit.body.canUndo, true);
    assert.equal(otherAfterEdit.body.versions.length, 2);
    const otherUndo = await ownerSession.request(`/api/projects/${otherId}/versions`, {
      method: "POST",
      body: { action: "undo" },
    });
    assert.equal(otherUndo.status, 200, JSON.stringify(otherUndo.body));
    assert.deepEqual(otherUndo.body.project.blueprint, otherProject.body.project.blueprint);
    assert.equal(otherUndo.body.canUndo, false);
    const otherUndoAgain = await ownerSession.request(`/api/projects/${otherId}/versions`, {
      method: "POST",
      body: { action: "undo" },
    });
    assert.equal(otherUndoAgain.status, 400);
    assert.equal((await ownerSession.request(`/api/projects/${otherId}`, { method: "DELETE" })).status, 200);

    // The owner can delete the project; its routes are gone afterwards.
    assert.equal((await ownerSession.request(`/api/projects/${projectId}`, { method: "DELETE" })).status, 200);
    assert.equal((await ownerSession.request(`/api/projects/${projectId}`)).status, 404);
    assert.equal((await ownerSession.request(`/api/projects/${projectId}/versions`)).status, 404);
  });

  await t.test("storyboard frames are generated from scene image prompts, stored, and served", { timeout: 60_000 }, async () => {
    const other = intruder;
    if (!other) throw new Error("the second test user was not created");
    imageRequests.length = 0;

    const created = await ownerSession.request("/api/projects", {
      method: "POST",
      body: {
        idea: "A lighthouse keeper finds a glowing map that predicts the storm.",
        contentType: "short-form",
        format: "15s",
        style: "Cinematic",
        mood: "Mysterious",
        aspectRatio: "9:16",
        language: "English",
        narrationStyle: "cinematic",
        targetImageModel: "midjourney",
        targetVideoModel: "wan",
        sceneCount: 2,
        durationSec: 15,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const frameProject = created.body.project;
    const frameProjectId = frameProject.id as string;
    const [sceneOne, sceneTwo] = frameProject.blueprint.scenes as Array<{ id: string; imagePrompt: string }>;

    // Guards: signed-out visitors and other signed-in users cannot read or make frames.
    const anonymous = new Session();
    assert.equal((await anonymous.request(`/api/projects/${frameProjectId}/frames`)).status, 401);
    assert.equal(
      (await anonymous.request(`/api/projects/${frameProjectId}/frames`, { method: "POST", body: { sceneId: sceneOne.id } }))
        .status,
      401,
    );
    assert.equal((await anonymous.rawGet(`/api/projects/${frameProjectId}/frames/frm_missing/image`)).status, 401);
    assert.equal((await other.request(`/api/projects/${frameProjectId}/frames`)).status, 404);
    assert.equal(
      (await other.request(`/api/projects/${frameProjectId}/frames`, { method: "POST", body: { sceneId: sceneOne.id } }))
        .status,
      404,
    );
    assert.equal((await other.rawGet(`/api/projects/${frameProjectId}/frames/frm_missing/image`)).status, 404);

    // A new project has no frames yet, and the VideoGen provider is set up.
    const empty = await ownerSession.request(`/api/projects/${frameProjectId}/frames`);
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body.frames, []);
    assert.deepEqual(empty.body.imageProvider, {
      name: "VideoGen",
      configured: true,
      stock: { name: "Pexels", configured: false },
    });

    // Request validation.
    assert.equal(
      (await ownerSession.request(`/api/projects/${frameProjectId}/frames`, { method: "POST", body: null })).status,
      400,
    );
    assert.equal((await ownerSession.request(`/api/projects/${frameProjectId}/frames`, { method: "POST", body: {} })).status, 400);
    const missingScene = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: "scn_missing" },
    });
    assert.equal(missingScene.status, 404);
    assert.equal(missingScene.body.error, "Scene not found.");

    // Save a hand-written image prompt for scene 1 and clear scene 2 for the empty-prompt check.
    const promptOne = "A lighthouse beam cuts through a storm at dusk, 35mm film still. Aspect ratio 9:16.";
    const prepared = structuredClone(frameProject.blueprint);
    prepared.scenes[0].imagePrompt = promptOne;
    prepared.scenes[1].imagePrompt = "";
    const preparedPatch = await ownerSession.request(`/api/projects/${frameProjectId}`, {
      method: "PATCH",
      body: { blueprint: prepared },
    });
    assert.equal(preparedPatch.status, 200, JSON.stringify(preparedPatch.body));

    const emptyPrompt = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: sceneTwo.id },
    });
    assert.equal(emptyPrompt.status, 400);
    assert.match(emptyPrompt.body.error, /no image prompt/i);

    // Scene 1: one image is generated from its image prompt and saved in Supabase Storage.
    const generated = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: sceneOne.id },
    });
    assert.equal(generated.status, 200, JSON.stringify(generated.body));
    const frameOne = generated.body.frame;
    assert.match(frameOne.id, /^frm_/);
    assert.equal(frameOne.sceneId, sceneOne.id);
    assert.equal(frameOne.prompt, promptOne);
    assert.equal(frameOne.aspectRatio, "9:16");
    assert.equal(frameOne.model, "videogen:standard");
    assert.equal(frameOne.url, `/api/projects/${frameProjectId}/frames/${frameOne.id}/image`);
    assert.equal(generated.body.frames.length, 1);
    assert.equal(imageRequests.length, 1);
    assert.equal(imageRequests[0].prompt, promptOne);
    assert.deepEqual(imageRequests[0].aspectRatio, { width: 9, height: 16 });
    assert.equal(imageRequests[0].quality, "STANDARD");
    assert.equal(imageRequests[0].auth, "Bearer test-videogen-key");

    const imageOne = await ownerSession.rawGet(frameOne.url);
    assert.equal(imageOne.status, 200);
    assert.equal(imageOne.contentType, "image/png");
    assert.ok(imageOne.bytes.equals(framePng), "the served image matches the stored bytes");

    // The frame and its image come back after a reload.
    const reloaded = await ownerSession.request(`/api/projects/${frameProjectId}/frames`);
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.body.frames.length, 1);
    assert.equal(reloaded.body.frames[0].id, frameOne.id);
    const imageReloaded = await ownerSession.rawGet(reloaded.body.frames[0].url);
    assert.equal(imageReloaded.status, 200);
    assert.ok(imageReloaded.bytes.equals(framePng));

    // Clear provider errors come back to the user, and a failed generation saves nothing.
    const rateBlueprint = structuredClone(preparedPatch.body.project.blueprint);
    rateBlueprint.scenes[1].imagePrompt = "TRIGGER_RATE_LIMIT cinematic storm over the harbor.";
    const ratePatch = await ownerSession.request(`/api/projects/${frameProjectId}`, {
      method: "PATCH",
      body: { blueprint: rateBlueprint },
    });
    assert.equal(ratePatch.status, 200, JSON.stringify(ratePatch.body));
    const imageCallsBeforeRateLimit = imageRequests.length;
    const rateLimited = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: sceneTwo.id },
    });
    assert.equal(rateLimited.status, 429, JSON.stringify(rateLimited.body));
    assert.equal(rateLimited.body.code, "rate_limit");
    assert.match(rateLimited.body.error, /VideoGen usage limit reached/);
    assert.ok(!String(rateLimited.body.error).includes("test-videogen-key"));
    assert.equal(
      imageRequests.length - imageCallsBeforeRateLimit,
      3,
      "a short provider rate limit is retried before the frame fails",
    );

    const policyBlueprint = structuredClone(ratePatch.body.project.blueprint);
    policyBlueprint.scenes[1].imagePrompt = "TRIGGER_POLICY cinematic storm over the harbor.";
    const policyPatch = await ownerSession.request(`/api/projects/${frameProjectId}`, {
      method: "PATCH",
      body: { blueprint: policyBlueprint },
    });
    assert.equal(policyPatch.status, 200, JSON.stringify(policyPatch.body));
    const refused = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: sceneTwo.id },
    });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.code, "blocked");
    assert.match(refused.body.error, /VideoGen refused this prompt/);
    assert.equal((await ownerSession.request(`/api/projects/${frameProjectId}/frames`)).body.frames.length, 1);

    // Scene 2 gets its own frame; scene 1 keeps the same one.
    const promptTwo = "A wide establishing shot of a quiet harbor before the storm. Aspect ratio 9:16.";
    const readyBlueprint = structuredClone(policyPatch.body.project.blueprint);
    readyBlueprint.scenes[1].imagePrompt = promptTwo;
    const readyPatch = await ownerSession.request(`/api/projects/${frameProjectId}`, {
      method: "PATCH",
      body: { blueprint: readyBlueprint },
    });
    assert.equal(readyPatch.status, 200, JSON.stringify(readyPatch.body));
    const generatedTwo = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: sceneTwo.id },
    });
    assert.equal(generatedTwo.status, 200, JSON.stringify(generatedTwo.body));
    assert.equal(generatedTwo.body.frames.length, 2);
    const keptFrame = (generatedTwo.body.frames as Array<{ id: string; sceneId: string }>).find(
      (frame) => frame.sceneId === sceneOne.id,
    );
    assert.equal(keptFrame?.id, frameOne.id);
    const imageOneAfterSceneTwo = await ownerSession.rawGet(frameOne.url);
    assert.equal(imageOneAfterSceneTwo.status, 200, "scene 1 keeps its image after scene 2 gets a frame");
    assert.ok(imageOneAfterSceneTwo.bytes.equals(framePng));

    // Regenerating a scene replaces its one frame and removes the old stored image.
    const regenBlueprint = structuredClone(readyPatch.body.project.blueprint);
    const regenPrompt = "A lighthouse beam cuts through a storm at dusk, tighter close shot.";
    regenBlueprint.scenes[0].imagePrompt = regenPrompt;
    const regenPatch = await ownerSession.request(`/api/projects/${frameProjectId}`, {
      method: "PATCH",
      body: { blueprint: regenBlueprint },
    });
    assert.equal(regenPatch.status, 200, JSON.stringify(regenPatch.body));
    const regenerated = await ownerSession.request(`/api/projects/${frameProjectId}/frames`, {
      method: "POST",
      body: { sceneId: sceneOne.id },
    });
    assert.equal(regenerated.status, 200, JSON.stringify(regenerated.body));
    const frameOneNew = regenerated.body.frame;
    assert.notEqual(frameOneNew.id, frameOne.id);
    assert.equal(frameOneNew.prompt, regenPrompt);
    assert.equal(regenerated.body.frames.length, 2, "each scene keeps one key frame");
    const imageNew = await ownerSession.rawGet(frameOneNew.url);
    assert.equal(imageNew.status, 200);
    const imageTwoAfterRegen = await ownerSession.rawGet(generatedTwo.body.frame.url);
    assert.equal(imageTwoAfterRegen.status, 200, "scene 2 keeps its image after scene 1 is regenerated");
    assert.ok(imageTwoAfterRegen.bytes.equals(framePng));
    const imageOld = await ownerSession.rawGet(frameOne.url);
    assert.equal(imageOld.status, 404, "the replaced frame image is no longer served");

    // Deleting a scene removes only that scene's frame and stored image.
    const oneSceneBlueprint = structuredClone(regenPatch.body.project.blueprint);
    oneSceneBlueprint.scenes = oneSceneBlueprint.scenes.filter((scene: { id: string }) => scene.id === sceneOne.id);
    const prunedPatch = await ownerSession.request(`/api/projects/${frameProjectId}`, {
      method: "PATCH",
      body: { blueprint: oneSceneBlueprint },
    });
    assert.equal(prunedPatch.status, 200, JSON.stringify(prunedPatch.body));
    const afterPrune = await ownerSession.request(`/api/projects/${frameProjectId}/frames`);
    assert.equal(afterPrune.status, 200);
    assert.equal(afterPrune.body.frames.length, 1, "the removed scene's frame row is deleted");
    assert.equal(afterPrune.body.frames[0].id, frameOneNew.id);
    assert.equal((await ownerSession.rawGet(frameOneNew.url)).status, 200, "the kept scene keeps its image");
    assert.equal(
      (await ownerSession.rawGet(generatedTwo.body.frame.url)).status,
      404,
      "the removed scene's stored image is deleted",
    );

    // Deleting the project removes its frames.
    assert.equal((await ownerSession.request(`/api/projects/${frameProjectId}`, { method: "DELETE" })).status, 200);
    assert.equal((await ownerSession.request(`/api/projects/${frameProjectId}/frames`)).status, 404);
    assert.equal((await ownerSession.rawGet(frameOneNew.url)).status, 404);
  });

  await t.test("clip jobs run in the background, can be polled and resumed, and refund on failure", { timeout: 120_000 }, async () => {
    const other = intruder;
    if (!other) throw new Error("the second test user was not created");
    const session = new Session();
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const password = `Pf-${randomUUID()}`;
    const projectIds: string[] = [];

    try {
      const signup = await session.request("/api/auth/signup", {
        method: "POST",
        body: { name: "Clip Tester", email: `pf-api-clips-${suffix}@example.com`, password },
      });
      assert.equal(signup.status, 200, JSON.stringify(signup.body));
      assert.ok(session.hasAuthCookie(), "signup sets the Supabase Auth session cookie");

      const created = await session.request("/api/projects", {
        method: "POST",
        body: {
          idea: "A lighthouse keeper finds a glowing map that predicts the storm.",
          contentType: "short-form",
          format: "15s",
          style: "Cinematic",
          mood: "Mysterious",
          aspectRatio: "16:9",
          language: "English",
          narrationStyle: "cinematic",
          targetImageModel: "midjourney",
          targetVideoModel: "wan",
          sceneCount: 2,
          durationSec: 15,
        },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const projectId = created.body.project.id as string;
      projectIds.push(projectId);
      const [sceneOne, sceneTwo] = created.body.project.blueprint.scenes as Array<{ id: string }>;

      // Guards: signed-out visitors and other users cannot read or start clip jobs.
      const anonymous = new Session();
      assert.equal((await anonymous.request(`/api/projects/${projectId}/clips/jobs/job_missing`)).status, 401);
      assert.equal(
        (await anonymous.request(`/api/projects/${projectId}/clips`, { method: "POST", body: { sceneId: sceneOne.id } })).status,
        401,
      );
      assert.equal((await other.request(`/api/projects/${projectId}/clips/jobs/job_missing`)).status, 404);
      assert.equal(
        (await other.request(`/api/projects/${projectId}/clips`, { method: "POST", body: { sceneId: sceneOne.id } })).status,
        404,
      );

      // Key frames for both scenes. A missing job id and a fresh project have no jobs.
      for (const scene of [sceneOne, sceneTwo]) {
        const frame = await session.request(`/api/projects/${projectId}/frames`, {
          method: "POST",
          body: { sceneId: scene.id },
        });
        assert.equal(frame.status, 200, JSON.stringify(frame.body));
      }
      assert.equal((await session.request(`/api/projects/${projectId}/clips/jobs/job_missing`)).status, 404);
      const initialClips = await session.request(`/api/projects/${projectId}/clips`);
      assert.equal(initialClips.status, 200, JSON.stringify(initialClips.body));
      assert.deepEqual(initialClips.body.clips, []);
      assert.deepEqual(initialClips.body.jobs, []);
      const initialBilling = await session.request("/api/billing");
      assert.equal(initialBilling.status, 200, JSON.stringify(initialBilling.body));
      assert.equal(initialBilling.body.usage.clip.used, 0);

      const setVideoPrompt = async (sceneId: string, prompt: string) => {
        const current = await session.request(`/api/projects/${projectId}`);
        assert.equal(current.status, 200);
        const blueprint = structuredClone(current.body.project.blueprint);
        const scene = blueprint.scenes.find((item: { id: string }) => item.id === sceneId);
        scene.videoPrompt = prompt;
        const patch = await session.request(`/api/projects/${projectId}`, {
          method: "PATCH",
          body: { blueprint },
        });
        assert.equal(patch.status, 200, JSON.stringify(patch.body));
      };

      const waitForJob = async (jobId: string, status: "succeeded" | "failed") => {
        const deadline = Date.now() + 10_000;
        let last: any = null;
        while (Date.now() < deadline) {
          const res = await session.request(`/api/projects/${projectId}/clips/jobs/${jobId}`);
          assert.equal(res.status, 200, JSON.stringify(res.body));
          last = res.body;
          if (last.job?.status === status) return last;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.fail(`clip job ${jobId} did not become ${status}: ${JSON.stringify(last)}`);
      };

      const clipUsage = async (): Promise<number> => {
        const billing = await session.request("/api/billing");
        assert.equal(billing.status, 200, JSON.stringify(billing.body));
        return billing.body.usage.clip.used as number;
      };

      // An invalid quality is rejected before any usage is reserved.
      const badQuality = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneOne.id, quality: "ULTRA" },
      });
      assert.equal(badQuality.status, 400, JSON.stringify(badQuality.body));
      assert.equal(badQuality.body.code, "bad_request");
      assert.equal(await clipUsage(), 0, "a bad quality does not reserve a clip");

      // 1. A failed provider call marks the job failed and gives the reserved clip back.
      await setVideoPrompt(sceneOne.id, "TRIGGER_VIDEO_FAIL slow push-in on the harbor.");
      const clipCallsBeforeFail = failedClipToolCount;
      const failedStart = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneOne.id },
      });
      assert.equal(failedStart.status, 202, JSON.stringify(failedStart.body));
      assert.match(failedStart.body.job.id, /^job_/);
      assert.equal(failedStart.body.job.sceneId, sceneOne.id);
      assert.ok(["queued", "running"].includes(failedStart.body.job.status));
      assert.equal(failedStart.body.clip, undefined, "the request returns before the clip is made");
      const failedJob = await waitForJob(failedStart.body.job.id, "failed");
      assert.match(failedJob.job.error, /VideoGen/);
      assert.equal(failedJob.job.clipId, "");
      assert.equal(await clipUsage(), 0, "the failed job refunds the reserved clip");
      assert.equal(failedJob.clips.length, 0);
      assert.equal(
        failedClipToolCount - clipCallsBeforeFail,
        3,
        "a short provider server error is retried before the clip job fails",
      );

      // 2. A slow job runs in the background. Polling shows progress, a refresh
      //    lists the active job, and a repeated start reuses it without extra usage.
      await setVideoPrompt(sceneOne.id, "TRIGGER_VIDEO_SLOW slow push-in on the harbor.");
      const slowStart = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneOne.id, quality: "HIGH" },
      });
      assert.equal(slowStart.status, 202, JSON.stringify(slowStart.body));
      const jobId = slowStart.body.job.id as string;
      const duplicate = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneOne.id },
      });
      assert.equal(duplicate.status, 202, JSON.stringify(duplicate.body));
      assert.equal(duplicate.body.existing, true);
      assert.equal(duplicate.body.job.id, jobId, "one active job serves repeated start requests");
      assert.equal(await clipUsage(), 1, "a repeated start does not reserve another clip");

      const duringRun = await session.request(`/api/projects/${projectId}/clips`);
      assert.equal(duringRun.status, 200, JSON.stringify(duringRun.body));
      assert.ok(
        (duringRun.body.jobs as Array<{ id: string; status: string }>).some(
          (job) => job.id === jobId && (job.status === "queued" || job.status === "running"),
        ),
        "a reload finds the active job for polling",
      );
      const otherSceneWhileBusy = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneTwo.id },
      });
      assert.equal(otherSceneWhileBusy.status, 409, JSON.stringify(otherSceneWhileBusy.body));
      assert.equal(otherSceneWhileBusy.body.code, "clip_job_active");

      const succeeded = await waitForJob(jobId, "succeeded");
      assert.match(succeeded.job.clipId, /^clp_/);
      assert.equal(succeeded.job.error, "");
      const clipOne = (
        succeeded.clips as Array<{ id: string; sceneId: string; frameId: string; url: string; model: string; resolution: string }>
      ).find((clip) => clip.sceneId === sceneOne.id);
      assert.ok(clipOne, "the finished job saves a clip for the scene");
      assert.equal(clipOne.id, succeeded.job.clipId);
      assert.ok(clipOne.frameId.length > 0, "the clip records the key frame it came from");
      assert.equal(lastClipQuality, "HIGH", "the chosen quality is sent to VideoGen");
      assert.equal(clipOne.model, "videogen:high", "the saved clip records the chosen quality");
      assert.equal(clipOne.resolution, "720p", "the saved clip records its stored resolution");
      const video = await session.rawGet(clipOne.url);
      assert.equal(video.status, 200);
      assert.equal(video.contentType, "video/mp4");
      assert.ok(video.bytes.equals(clipMp4), "the stored clip video is served back");
      const afterSuccess = await session.request(`/api/projects/${projectId}/clips`);
      assert.equal(afterSuccess.status, 200);
      assert.equal(afterSuccess.body.clips.length, 1);
      assert.deepEqual(afterSuccess.body.jobs, [], "a finished job is no longer active");
      assert.equal(await clipUsage(), 1);

      // 3. A job that never updates is marked failed on poll, and its clip is refunded.
      await setVideoPrompt(sceneOne.id, "TRIGGER_VIDEO_HANG slow push-in on the harbor.");
      const hangStart = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneOne.id },
      });
      assert.equal(hangStart.status, 202, JSON.stringify(hangStart.body));
      assert.equal(await clipUsage(), 2);
      await new Promise((resolve) => setTimeout(resolve, 5700));
      const hangPoll = await session.request(`/api/projects/${projectId}/clips/jobs/${hangStart.body.job.id}`);
      assert.equal(hangPoll.status, 200, JSON.stringify(hangPoll.body));
      assert.equal(hangPoll.body.job.status, "failed");
      assert.match(hangPoll.body.job.error, /stopped before it finished/);
      assert.equal(await clipUsage(), 1, "the stale job refunds the reserved clip once");
      const afterStale = await session.request(`/api/projects/${projectId}/clips`);
      assert.deepEqual(afterStale.body.jobs, []);

      // 4. The second scene gets a clip too. A third clip hits the Free plan limit.
      await setVideoPrompt(sceneTwo.id, "TRIGGER_VIDEO_SLOW wide shot of the harbor.");
      const secondStart = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneTwo.id },
      });
      assert.equal(secondStart.status, 202, JSON.stringify(secondStart.body));
      const secondDone = await waitForJob(secondStart.body.job.id, "succeeded");
      assert.equal(secondDone.clips.length, 2);
      assert.equal(await clipUsage(), 2);
      const limitHit = await session.request(`/api/projects/${projectId}/clips`, {
        method: "POST",
        body: { sceneId: sceneOne.id },
      });
      assert.equal(limitHit.status, 403, JSON.stringify(limitHit.body));
      assert.equal(limitHit.body.code, "usage_limit");

      // Deleting the project removes its jobs and stored clips.
      assert.equal((await session.request(`/api/projects/${projectId}`, { method: "DELETE" })).status, 200);
      assert.equal((await session.request(`/api/projects/${projectId}/clips/jobs/${secondStart.body.job.id}`)).status, 404);
      assert.equal((await session.rawGet(clipOne.url)).status, 404);
    } finally {
      for (const id of projectIds) {
        await session.request(`/api/projects/${id}`, { method: "DELETE" }).catch(() => {});
      }
    }
  });

  await t.test("sessions can log out and sign back in", async () => {
    const fresh = new Session();
    const login = await fresh.request("/api/auth/login", {
      method: "POST",
      body: { email: `pf-api-other-${suffix}@example.com`, password },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(login.body.user.name, "Other User");
    assert.ok(fresh.hasAuthCookie(), "login sets the Supabase Auth session cookie");

    const wrong = await new Session().request("/api/auth/login", {
      method: "POST",
      body: { email: `pf-api-other-${suffix}@example.com`, password: `${password}-wrong` },
    });
    assert.equal(wrong.status, 401);

    const logout = await fresh.request("/api/auth/logout", { method: "POST" });
    assert.equal(logout.status, 200);
    assert.equal((await fresh.request("/api/projects")).status, 401);
  });
});

test("password reset, profile update, and account deletion", { timeout: 90_000 }, async (t) => {
  const session = new Session();
  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const email = `pf-auth-${suffix}@example.com`;
  const password = `Pf-${randomUUID()}`;
  const newPassword = `Pf-new-${randomUUID()}`;
  let userId = "";

  await t.test("signup creates a session", async () => {
    const signup = await session.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Auth Tester", email, password },
    });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    assert.ok(signup.body.user?.id, "signup returns the new user id");
    userId = signup.body.user.id;
    authTestUser = { id: userId };
    assert.ok(session.hasAuthCookie(), "signup sets the Supabase Auth session cookie");
  });

  await t.test("forgot password validates the email and returns success", async () => {
    const missingBody = await new Session().request("/api/auth/forgot-password", { method: "POST" });
    assert.equal(missingBody.status, 400);
    const invalidEmail = await new Session().request("/api/auth/forgot-password", {
      method: "POST",
      body: { email: "not-an-email" },
    });
    assert.equal(invalidEmail.status, 400);

    const ok = await new Session().request("/api/auth/forgot-password", {
      method: "POST",
      body: { email: `missing-${suffix}@example.com` },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body, { ok: true });
  });

  await t.test("password change requires a session and updates the password", async () => {
    const anonymous = await new Session().request("/api/auth/reset-password", {
      method: "POST",
      body: { password: newPassword },
    });
    assert.equal(anonymous.status, 401);

    const short = await session.request("/api/auth/reset-password", {
      method: "POST",
      body: { password: "short" },
    });
    assert.equal(short.status, 400);

    const changed = await session.request("/api/auth/reset-password", {
      method: "POST",
      body: { password: newPassword },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(changed.body, { ok: true });

    assert.equal((await session.request("/api/auth/logout", { method: "POST" })).status, 200);
    assert.equal((await session.request("/api/profile")).status, 401);

    const login = await session.request("/api/auth/login", {
      method: "POST",
      body: { email, password: newPassword },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.ok(session.hasAuthCookie(), "the new password signs in");
  });

  await t.test("profile update saves the name and validates email", async () => {
    const anonymous = new Session();
    assert.equal(
      (await anonymous.request("/api/profile", { method: "PATCH", body: { name: "Nope" } })).status,
      401,
    );

    const badEmail = await session.request("/api/profile", {
      method: "PATCH",
      body: { email: "not-an-email" },
    });
    assert.equal(badEmail.status, 400);

    const updated = await session.request("/api/profile", {
      method: "PATCH",
      body: { name: "Auth Tester Updated" },
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.user.name, "Auth Tester Updated");

    const fetched = await session.request("/api/profile");
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.user.name, "Auth Tester Updated");
  });

  await t.test("account deletion removes the profile and signs out", async () => {
    const deleted = await session.request("/api/profile", { method: "DELETE" });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual(deleted.body, { ok: true });
    assert.equal((await session.request("/api/profile")).status, 401, "the session is cleared");

    const serviceKey = envValue("SUPABASE_SERVICE_ROLE_KEY");
    const supabaseUrl = envValue("NEXT_PUBLIC_SUPABASE_URL");
    if (serviceKey && supabaseUrl) {
      const admin = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/admin/users/${userId}`, {
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      });
      assert.equal(admin.status, 404, "the Supabase Auth user is removed");

      const login = await new Session().request("/api/auth/login", {
        method: "POST",
        body: { email, password: newPassword },
      });
      assert.equal(login.status, 401, "the deleted account cannot sign in again");
      authTestUser = null;
    }
  });
});

test("usage limits stop extra blueprint and frame generation", { timeout: 120_000 }, async (t) => {
  const session = new Session();
  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const password = `Pf-${randomUUID()}`;
  const idea = "A paper boat crosses a quiet pond at sunrise.";
  const projectIds: string[] = [];

  try {
    const signup = await session.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Limit Tester", email: `pf-api-limit-${suffix}@example.com`, password },
    });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    assert.ok(session.hasAuthCookie(), "signup sets the Supabase Auth session cookie");

    // A fresh user starts on the Free plan with nothing used.
    const initial = await session.request("/api/billing");
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.plan, "free");
    assert.equal(initial.body.planName, "Free");
    assert.deepEqual(initial.body.usage.blueprint, { used: 0, limit: 5 });
    assert.deepEqual(initial.body.usage.frame, { used: 0, limit: 5 });
    assert.equal(initial.body.billingEnabled, false);
    assert.deepEqual(
      (initial.body.plans as Array<{ id: string }>).map((p) => p.id),
      ["pro", "studio"],
    );

    // Without STRIPE_SECRET_KEY, checkout and the portal explain that billing is off.
    const checkoutOff = await session.request("/api/billing/checkout", {
      method: "POST",
      body: { plan: "pro" },
    });
    assert.equal(checkoutOff.status, 503, JSON.stringify(checkoutOff.body));
    assert.match(checkoutOff.body.error, /Billing is not set up yet/);
    const badPlan = await session.request("/api/billing/checkout", { method: "POST", body: { plan: "free" } });
    assert.equal(badPlan.status, 400);
    const portalOff = await session.request("/api/billing/portal", { method: "POST" });
    assert.equal(portalOff.status, 503, JSON.stringify(portalOff.body));

    // The webhook rejects requests without a valid Stripe signature.
    const unsigned = await session.request("/api/billing/webhook", { method: "POST", body: { type: "x" } });
    assert.equal(unsigned.status, 400);
    const fakeSigned = await fetch(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { "stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=${randomUUID().replace(/-/g, "").padEnd(64, "0")}` },
      body: JSON.stringify({ type: "customer.subscription.deleted" }),
    });
    assert.equal(fakeSigned.status, 400);

    // Five blueprint generations are allowed; the sixth is blocked.
    let firstProjectId = "";
    let firstSceneId = "";
    for (let i = 0; i < 5; i++) {
      const created = await session.request("/api/projects", {
        method: "POST",
        body: { idea, contentType: "short-form", format: "15s", sceneCount: 1, durationSec: 15 },
      });
      assert.equal(created.status, 201, `project ${i + 1}: ${JSON.stringify(created.body)}`);
      const project = created.body.project;
      projectIds.push(project.id);
      if (i === 0) {
        firstProjectId = project.id;
        firstSceneId = project.blueprint.scenes[0].id;
      }
    }
    const sixth = await session.request("/api/projects", {
      method: "POST",
      body: { idea, contentType: "short-form", format: "15s", sceneCount: 1, durationSec: 15 },
    });
    assert.equal(sixth.status, 403, JSON.stringify(sixth.body));
    assert.equal(sixth.body.code, "usage_limit");
    assert.match(sixth.body.error, /5 blueprint generations/);

    // A full blueprint rewrite also counts toward the same limit.
    const rewrite = await session.request(`/api/projects/${firstProjectId}/generate`, {
      method: "POST",
      body: { action: "full" },
    });
    assert.equal(rewrite.status, 403, JSON.stringify(rewrite.body));
    assert.equal(rewrite.body.code, "usage_limit");

    // Five key frames are allowed; the sixth is blocked. Failed provider calls give their unit back.
    for (let i = 0; i < 5; i++) {
      const frame = await session.request(`/api/projects/${firstProjectId}/frames`, {
        method: "POST",
        body: { sceneId: firstSceneId },
      });
      assert.equal(frame.status, 200, `frame ${i + 1}: ${JSON.stringify(frame.body)}`);
    }
    const sixthFrame = await session.request(`/api/projects/${firstProjectId}/frames`, {
      method: "POST",
      body: { sceneId: firstSceneId },
    });
    assert.equal(sixthFrame.status, 403, JSON.stringify(sixthFrame.body));
    assert.equal(sixthFrame.body.code, "usage_limit");
    assert.match(sixthFrame.body.error, /5 key frame generations/);

    const after = await session.request("/api/billing");
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.deepEqual(after.body.usage.blueprint, { used: 5, limit: 5 });
    assert.deepEqual(after.body.usage.frame, { used: 5, limit: 5 });
  } finally {
    for (const id of projectIds) {
      await session.request(`/api/projects/${id}`, { method: "DELETE" });
    }
  }
});

test("stripe webhooks handle duplicates, out-of-order events, and failed payments", { timeout: 90_000 }, async () => {
  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const password = `Pf-${randomUUID()}`;
  const eid = (name: string) => `${name}-${suffix}`;
  const cusAlpha = `cus_alpha_${suffix}`;
  const cusBeta = `cus_beta_${suffix}`;
  const subAlpha = `sub_alpha_${suffix}`;
  const subBeta = `sub_beta_${suffix}`;
  const subGamma = `sub_gamma_${suffix}`;
  const subDelta = `sub_delta_${suffix}`;
  const planState = async (session: Session) => {
    const res = await session.request("/api/billing");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body as { plan: string; planName: string; status: string };
  };
  const subscriptionEvent = (
    eventId: string,
    subscriptionId: string,
    created: number,
    options: { status: string; userId: string; customer?: string; deleted?: boolean },
  ) => ({
    id: eventId,
    type: options.deleted ? "customer.subscription.deleted" : "customer.subscription.updated",
    created,
    data: {
      object: {
        id: subscriptionId,
        customer: options.customer ?? cusAlpha,
        status: options.status,
        metadata: { user_id: options.userId },
        current_period_end: 1_900_000_000,
      },
    },
  });

  const session = new Session();
  const signup = await session.request("/api/auth/signup", {
    method: "POST",
    body: { name: "Webhook Tester", email: `pf-api-webhook-${suffix}@example.com`, password },
  });
  assert.equal(signup.status, 200, JSON.stringify(signup.body));
  const userId = signup.body.user.id as string;
  assert.equal((await planState(session)).plan, "free");

  // Duplicate webhook: the same event id changes the plan once and is acknowledged again.
  const checkoutPaid = {
    id: eid("evt_checkout_paid_1"),
    type: "checkout.session.completed",
    created: 1000,
    data: {
      object: {
        mode: "subscription",
        payment_status: "paid",
        customer: cusAlpha,
        subscription: subAlpha,
        metadata: { user_id: userId, plan: "pro" },
      },
    },
  };
  const first = await session.webhook(checkoutPaid);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.received, true);
  assert.notEqual(first.body.duplicate, true);
  assert.equal((await planState(session)).plan, "pro");
  assert.equal((await planState(session)).status, "active");
  const duplicate = await session.webhook(checkoutPaid);
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.duplicate, true);
  assert.equal((await planState(session)).plan, "pro");

  // Out-of-order: a newer active Studio event wins over older cancellation and failed-checkout events.
  const activeStudio = {
    id: eid("evt_sub_active_studio"),
    type: "customer.subscription.updated",
    created: 2000,
    data: {
      object: {
        id: subAlpha,
        customer: cusAlpha,
        status: "active",
        metadata: { user_id: userId, plan: "studio" },
        current_period_end: 1_900_000_000,
      },
    },
  };
  assert.equal((await session.webhook(activeStudio)).status, 200);
  assert.equal((await planState(session)).plan, "studio");
  const oldCancel = await session.webhook(subscriptionEvent(eid("evt_a"), subAlpha, 1500, { status: "canceled", userId, deleted: true }));
  assert.equal(oldCancel.status, 200);
  assert.equal((await planState(session)).plan, "studio", "an older cancel event does not downgrade the plan");
  const lateUnpaidCheckout = await session.webhook({
    id: eid("evt_late_unpaid_checkout"),
    type: "checkout.session.completed",
    created: 1200,
    data: {
      object: {
        mode: "subscription",
        payment_status: "unpaid",
        customer: cusAlpha,
        subscription: subAlpha,
        metadata: { user_id: userId, plan: "pro" },
      },
    },
  });
  assert.equal(lateUnpaidCheckout.status, 200);
  assert.equal((await planState(session)).plan, "studio", "an older unpaid checkout does not downgrade an active plan");
  const duplicateAgain = await session.webhook(activeStudio);
  assert.equal(duplicateAgain.body.duplicate, true);
  assert.equal((await planState(session)).plan, "studio");

  // Cancel the old subscription, then a new subscription starts. A late cancel from
  // the old subscription must not cancel the new paid plan.
  assert.equal(
    (await session.webhook(subscriptionEvent(eid("evt_cancel_alpha"), subAlpha, 2500, { status: "canceled", userId, deleted: true }))).status,
    200,
  );
  assert.equal((await planState(session)).plan, "free");
  const startBeta = await session.webhook({
    id: eid("evt_start_beta"),
    type: "customer.subscription.created",
    created: 3000,
    data: { object: { id: subBeta, customer: cusAlpha, status: "active", metadata: { user_id: userId, plan: "pro" } } },
  });
  assert.equal(startBeta.status, 200);
  assert.equal((await planState(session)).plan, "pro");
  const lateOldCancel = await session.webhook({
    id: eid("evt_late_cancel_alpha"),
    type: "customer.subscription.deleted",
    created: 4000,
    data: { object: { id: subAlpha, customer: cusAlpha, status: "active", metadata: { user_id: userId, plan: "studio" } } },
  });
  assert.equal(lateOldCancel.status, 200);
  assert.equal((await planState(session)).plan, "pro", "a cancel from an old subscription cannot cancel the newer one");
  assert.equal((await planState(session)).status, "active");

  // Failed payment: past due keeps the paid plan during the grace period, and the
  // user is found from the subscription or customer when metadata is missing.
  const invoiceFailed = await session.webhook({
    id: eid("evt_invoice_failed_beta"),
    type: "invoice.payment_failed",
    created: 3500,
    data: { object: { id: "in_beta", customer: cusAlpha, subscription: subBeta } },
  });
  assert.equal(invoiceFailed.status, 200);
  let state = await planState(session);
  assert.equal(state.plan, "pro");
  assert.equal(state.status, "past_due");

  // Stripe marks the subscription unpaid when payment retries run out: the plan falls to Free.
  const unpaidBeta = await session.webhook({
    id: eid("evt_unpaid_beta"),
    type: "customer.subscription.updated",
    created: 4001,
    data: { object: { id: subBeta, customer: cusAlpha, status: "unpaid", metadata: { user_id: userId, plan: "pro" } } },
  });
  assert.equal(unpaidBeta.status, 200);
  state = await planState(session);
  assert.equal(state.plan, "free");
  assert.equal(state.status, "unpaid");
  const lateFailed = await session.webhook({
    id: eid("evt_late_invoice_failed"),
    type: "invoice.payment_failed",
    created: 3600,
    data: { object: { id: "in_beta", customer: cusAlpha, subscription: subBeta } },
  });
  assert.equal(lateFailed.status, 200);
  state = await planState(session);
  assert.equal(state.plan, "free", "an older failed-payment event does not undo an unpaid downgrade");
  assert.equal(state.status, "unpaid");

  // Payment recovers, then a later failed invoice is found by customer id only.
  assert.equal(
    (await session.webhook({
      id: eid("evt_recover_beta"),
      type: "customer.subscription.updated",
      created: 4500,
      data: { object: { id: subBeta, customer: cusAlpha, status: "active", metadata: { user_id: userId, plan: "pro" } } },
    })).status,
    200,
  );
  assert.equal((await planState(session)).plan, "pro");
  assert.equal(
    (await session.webhook({
      id: eid("evt_invoice_failed_by_customer"),
      type: "invoice.payment_failed",
      created: 4600,
      data: { object: { id: "in_beta_2", customer: cusAlpha } },
    })).status,
    200,
  );
  state = await planState(session);
  assert.equal(state.plan, "pro");
  assert.equal(state.status, "past_due");
  assert.equal(
    (await session.webhook({
      id: eid("evt_recover_again"),
      type: "customer.subscription.updated",
      created: 4700,
      data: { object: { id: subBeta, customer: cusAlpha, status: "active", metadata: { user_id: userId, plan: "pro" } } },
    })).status,
    200,
  );
  assert.equal((await planState(session)).status, "active");
  // Events the webhook does not handle are acknowledged and change nothing.
  assert.equal((await session.webhook({ id: eid("evt_other"), type: "customer.created", created: 5000, data: { object: {} } })).status, 200);
  assert.equal((await planState(session)).status, "active");

  // Second user: two identical webhooks delivered at the same time apply once.
  const sessionTwo = new Session();
  const signupTwo = await sessionTwo.request("/api/auth/signup", {
    method: "POST",
    body: { name: "Webhook Tester Two", email: `pf-api-webhook2-${suffix}@example.com`, password },
  });
  assert.equal(signupTwo.status, 200, JSON.stringify(signupTwo.body));
  const userIdTwo = signupTwo.body.user.id as string;
  const parallelCheckout = {
    id: eid("evt_parallel_checkout"),
    type: "checkout.session.completed",
    created: 1000,
    data: {
      object: {
        mode: "subscription",
        payment_status: "paid",
        customer: cusBeta,
        subscription: subGamma,
        metadata: { user_id: userIdTwo, plan: "studio" },
      },
    },
  };
  const [p1, p2] = await Promise.all([sessionTwo.webhook(parallelCheckout), sessionTwo.webhook(parallelCheckout)]);
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  assert.equal([p1.body.duplicate === true, p2.body.duplicate === true].filter(Boolean).length, 1);
  assert.equal((await planState(sessionTwo)).plan, "studio");

  // A failed checkout does not give a paid plan, and a failed invoice on a free plan stays free.
  assert.equal(
    (await sessionTwo.webhook({
      id: eid("evt_cancel_gamma"),
      type: "customer.subscription.deleted",
      created: 2000,
      data: { object: { id: subGamma, customer: cusBeta, status: "canceled", metadata: { user_id: userIdTwo, plan: "studio" } } },
    })).status,
    200,
  );
  assert.equal((await planState(sessionTwo)).plan, "free");
  const unpaidCheckout = await sessionTwo.webhook({
    id: eid("evt_unpaid_checkout"),
    type: "checkout.session.completed",
    created: 2500,
    data: {
      object: {
        mode: "subscription",
        payment_status: "unpaid",
        customer: cusBeta,
        subscription: subDelta,
        metadata: { user_id: userIdTwo, plan: "studio" },
      },
    },
  });
  assert.equal(unpaidCheckout.status, 200);
  state = await planState(sessionTwo);
  assert.equal(state.plan, "free", "a failed checkout does not start a paid plan");
  assert.equal(state.status, "incomplete");
  assert.equal(
    (await sessionTwo.webhook({
      id: eid("evt_failed_delta"),
      type: "invoice.payment_failed",
      created: 3000,
      data: { object: { id: "in_delta", customer: cusBeta, subscription: subDelta } },
    })).status,
    200,
  );
  state = await planState(sessionTwo);
  assert.equal(state.plan, "free", "a failed payment never grants a paid plan");
  assert.equal(state.status, "past_due");
  assert.equal(
    (await sessionTwo.webhook({
      id: eid("evt_active_delta"),
      type: "customer.subscription.updated",
      created: 4000,
      data: { object: { id: subDelta, customer: cusBeta, status: "active", metadata: { user_id: userIdTwo, plan: "studio" } } },
    })).status,
    200,
  );
  state = await planState(sessionTwo);
  assert.equal(state.plan, "studio", "the paid plan starts when the subscription becomes active");
  assert.equal(state.status, "active");
});

test("concurrent generation requests respect monthly limits and clip job dedupe", { timeout: 120_000 }, async () => {
  const session = new Session();
  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const password = `Pf-${randomUUID()}`;
  const projectIds: string[] = [];

  try {
    const signup = await session.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Race Tester", email: `pf-api-race-${suffix}@example.com`, password },
    });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    const created = await session.request("/api/projects", {
      method: "POST",
      body: {
        idea: "A paper boat crosses a quiet pond at sunrise.",
        contentType: "short-form",
        format: "15s",
        sceneCount: 2,
        durationSec: 15,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const projectId = created.body.project.id as string;
    projectIds.push(projectId);
    const sceneOneId = created.body.project.blueprint.scenes[0].id as string;
    const sceneTwoId = created.body.project.blueprint.scenes[1].id as string;

    const usage = async () => {
      const res = await session.request("/api/billing");
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.usage as {
        blueprint: { used: number; limit: number };
        frame: { used: number; limit: number };
        clip: { used: number; limit: number };
      };
    };

    // Fill the Free frame allowance to 4 of 5, then send two frame requests for two scenes at the same time.
    for (let i = 0; i < 4; i++) {
      const frame = await session.request(`/api/projects/${projectId}/frames`, {
        method: "POST",
        body: { sceneId: sceneOneId },
      });
      assert.equal(frame.status, 200, `frame ${i + 1}: ${JSON.stringify(frame.body)}`);
    }
    assert.deepEqual((await usage()).frame, { used: 4, limit: 5 });
    const frameRace = await Promise.all([
      session.request(`/api/projects/${projectId}/frames`, { method: "POST", body: { sceneId: sceneOneId } }),
      session.request(`/api/projects/${projectId}/frames`, { method: "POST", body: { sceneId: sceneTwoId } }),
    ]);
    const frameStatuses = frameRace.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(frameStatuses, [200, 403], JSON.stringify(frameRace.map((r) => r.body)));
    const denied = frameRace.find((r) => r.status === 403);
    assert.equal(denied?.body.code, "usage_limit");
    assert.deepEqual((await usage()).frame, { used: 5, limit: 5 }, "the counter never goes past the limit");
    const allowedIndex = frameRace.findIndex((r) => r.status === 200);
    const framesNow = await session.request(`/api/projects/${projectId}/frames`);
    assert.equal(framesNow.status, 200);
    const savedSceneIds = (framesNow.body.frames as Array<{ sceneId: string }>).map((frame) => frame.sceneId);
    assert.ok(savedSceneIds.includes(sceneOneId), "scene 1 keeps its saved frame");
    assert.equal(
      savedSceneIds.includes(sceneTwoId),
      allowedIndex === 1,
      "scene 2 gets a frame only when its request was allowed",
    );
    assert.equal(
      framesNow.body.frames.length,
      allowedIndex === 1 ? 2 : 1,
      "only the allowed request saved a frame",
    );

    // Two clip jobs for the same scene at the same time share one job and reserve one clip.
    const current = await session.request(`/api/projects/${projectId}`);
    const blueprint = structuredClone(current.body.project.blueprint);
    blueprint.scenes[0].videoPrompt = "TRIGGER_VIDEO_SLOW slow push-in on the pond at sunrise.";
    const patched = await session.request(`/api/projects/${projectId}`, {
      method: "PATCH",
      body: { blueprint },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));

    const waitForJob = async (jobId: string) => {
      const deadline = Date.now() + 12_000;
      let last: any = null;
      while (Date.now() < deadline) {
        const res = await session.request(`/api/projects/${projectId}/clips/jobs/${jobId}`);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        last = res.body;
        if (last.job?.status === "succeeded") return last;
        if (last.job?.status === "failed") assert.fail(`clip job failed: ${JSON.stringify(last.job)}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail(`clip job ${jobId} did not finish: ${JSON.stringify(last)}`);
    };

    const clipRace = await Promise.all([
      session.request(`/api/projects/${projectId}/clips`, { method: "POST", body: { sceneId: sceneOneId } }),
      session.request(`/api/projects/${projectId}/clips`, { method: "POST", body: { sceneId: sceneOneId } }),
    ]);
    assert.equal(clipRace[0].status, 202, JSON.stringify(clipRace[0].body));
    assert.equal(clipRace[1].status, 202, JSON.stringify(clipRace[1].body));
    const raceJobId = clipRace[0].body.job.id as string;
    assert.equal(clipRace[1].body.job.id, raceJobId, "both requests share one clip job");
    assert.equal((await usage()).clip.used, 1, "the second request gives its reserved clip back");
    const raceDone = await waitForJob(raceJobId);
    assert.equal(raceDone.clips.length, 1);
    assert.deepEqual((await usage()).clip, { used: 1, limit: 2 });

    // With one clip left, two more requests at the same time still use only one clip.
    const clipRaceTwo = await Promise.all([
      session.request(`/api/projects/${projectId}/clips`, { method: "POST", body: { sceneId: sceneOneId } }),
      session.request(`/api/projects/${projectId}/clips`, { method: "POST", body: { sceneId: sceneOneId } }),
    ]);
    const accepted = clipRaceTwo.filter((r) => r.status === 202);
    const refused = clipRaceTwo.filter((r) => r.status === 403);
    assert.ok(accepted.length >= 1, JSON.stringify(clipRaceTwo.map((r) => r.body)));
    assert.ok(accepted.length + refused.length === 2, JSON.stringify(clipRaceTwo.map((r) => r.body)));
    for (const r of refused) assert.equal(r.body.code, "usage_limit");
    const secondJobId = accepted[0].body.job.id as string;
    for (const r of accepted) assert.equal(r.body.job.id, secondJobId);
    assert.deepEqual((await usage()).clip, { used: 2, limit: 2 }, "the clip counter stops at the limit");
    await waitForJob(secondJobId);
    const limitHit = await session.request(`/api/projects/${projectId}/clips`, {
      method: "POST",
      body: { sceneId: sceneOneId },
    });
    assert.equal(limitHit.status, 403, JSON.stringify(limitHit.body));
    assert.equal(limitHit.body.code, "usage_limit");
  } finally {
    for (const id of projectIds) {
      await session.request(`/api/projects/${id}`, { method: "DELETE" }).catch(() => {});
    }
  }
});

test("project usage route reports one project's monthly units and guards access", { timeout: 90_000 }, async (t) => {
  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const password = `Pf-${randomUUID()}`;
  const ownerSession = new Session();
  const otherSession = new Session();
  let projectId = "";

  // The new per-project table is installed by running supabase/schema.sql. Until then
  // the route still answers, with zero counts. The count checks run when it is installed.
  const serviceKey = envValue("SUPABASE_SERVICE_ROLE_KEY");
  const supabaseUrl = envValue("NEXT_PUBLIC_SUPABASE_URL") ?? envValue("SUPABASE_URL");
  let perProjectTableInstalled = false;
  if (serviceKey && supabaseUrl) {
    const probe = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/rest/v1/project_usage_counters?select=project_id&limit=1`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    }).catch(() => null);
    perProjectTableInstalled = probe?.status === 200;
  }
  t.diagnostic(`project_usage_counters installed: ${perProjectTableInstalled}`);

  try {
    const anonymous = await new Session().request("/api/projects/prj_missing/usage");
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error, "Not signed in.");

    const signup = await ownerSession.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Usage Owner", email: `pf-api-pusage-owner-${suffix}@example.com`, password },
    });
    assert.equal(signup.status, 200, JSON.stringify(signup.body));
    const otherSignup = await otherSession.request("/api/auth/signup", {
      method: "POST",
      body: { name: "Usage Other", email: `pf-api-pusage-other-${suffix}@example.com`, password },
    });
    assert.equal(otherSignup.status, 200, JSON.stringify(otherSignup.body));

    const created = await ownerSession.request("/api/projects", {
      method: "POST",
      body: {
        idea: "A paper boat crosses a quiet pond at sunrise.",
        contentType: "short-form",
        format: "15s",
        sceneCount: 1,
        durationSec: 15,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    projectId = created.body.project.id as string;
    const sceneId = created.body.project.blueprint.scenes[0].id as string;

    const missing = await ownerSession.request("/api/projects/prj_missing/usage");
    assert.equal(missing.status, 404, JSON.stringify(missing.body));
    assert.equal(missing.body.error, "Project not found.");
    const other = await otherSession.request(`/api/projects/${projectId}/usage`);
    assert.equal(other.status, 404, JSON.stringify(other.body));

    const fresh = await ownerSession.request(`/api/projects/${projectId}/usage`);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    const freshUsage = fresh.body.usage as { blueprint: number; frame: number; clip: number };
    assert.deepEqual(Object.keys(freshUsage).sort(), ["blueprint", "clip", "frame"]);
    for (const value of Object.values(freshUsage)) {
      assert.ok(Number.isInteger(value) && value >= 0, `usage count is a whole number: ${JSON.stringify(freshUsage)}`);
    }
    if (perProjectTableInstalled) {
      assert.deepEqual(freshUsage, { blueprint: 1, frame: 0, clip: 0 }, "creating the project counts one blueprint");
    }

    // Two requests for the same scene and prompt at the same time share one provider call and one unit.
    const imageCallsBeforeFrames = imageRequests.length;
    const frames = await Promise.all([
      ownerSession.request(`/api/projects/${projectId}/frames`, { method: "POST", body: { sceneId } }),
      ownerSession.request(`/api/projects/${projectId}/frames`, { method: "POST", body: { sceneId } }),
    ]);
    for (const frame of frames) assert.equal(frame.status, 200, JSON.stringify(frame.body));
    assert.equal(frames[1].body.frame.id, frames[0].body.frame.id, "concurrent requests for one scene share one frame");
    assert.equal(imageRequests.length - imageCallsBeforeFrames, 1, "concurrent requests for one scene call the provider once");
    const afterFrameBilling = await ownerSession.request("/api/billing");
    assert.equal(afterFrameBilling.status, 200, JSON.stringify(afterFrameBilling.body));
    assert.equal(afterFrameBilling.body.usage.frame.used, 1, "the shared frame spends one key frame");
    const afterFrame = await ownerSession.request(`/api/projects/${projectId}/usage`);
    assert.equal(afterFrame.status, 200, JSON.stringify(afterFrame.body));
    if (perProjectTableInstalled) {
      assert.deepEqual(
        afterFrame.body.usage,
        { blueprint: 1, frame: 1, clip: 0 },
        "one saved frame counts one frame for the project",
      );
    }

    // Deleting the project also removes its rows from project_usage_counters.
    const deleted = await ownerSession.request(`/api/projects/${projectId}`, { method: "DELETE" });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    if (perProjectTableInstalled) {
      const leftRows = await fetch(
        `${supabaseUrl!.replace(/\/+$/, "")}/rest/v1/project_usage_counters?project_id=eq.${encodeURIComponent(projectId)}&select=project_id`,
        { headers: { apikey: serviceKey!, Authorization: `Bearer ${serviceKey}` } },
      );
      assert.equal(leftRows.status, 200);
      assert.deepEqual(await leftRows.json(), [], "the deleted project keeps no usage rows");
    }
    projectId = "";
  } finally {
    if (projectId) await ownerSession.request(`/api/projects/${projectId}`, { method: "DELETE" }).catch(() => {});
  }
});

test("google sign-in route returns a Supabase Google authorize URL", { timeout: 30_000 }, async () => {
  const supabaseUrl = envValue("NEXT_PUBLIC_SUPABASE_URL");
  assert.ok(supabaseUrl, "Supabase URL is configured");

  const res = await new Session().request("/api/auth/google", { method: "POST" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(typeof res.body.url, "string", "the route returns an authorize URL");

  const url = new URL(res.body.url);
  assert.equal(url.origin, new URL(supabaseUrl).origin);
  assert.equal(url.pathname, "/auth/v1/authorize");
  assert.equal(url.searchParams.get("provider"), "google");
  assert.match(url.searchParams.get("redirect_to") ?? "", /\/auth\/callback$/);
});
