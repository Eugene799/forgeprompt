import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Request rate limiting.
 *
 * The shared store is a Supabase Postgres table incremented through the atomic
 * public.consume_rate_limit() function, so limits hold across server instances.
 * If the service role key is missing or the store call fails, a bounded
 * in-memory limiter is used as a fallback.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_MEMORY_BUCKETS = 10_000;
const MEMORY_SWEEP_MS = 30_000;
let lastSweepAt = 0;

/** Removes expired fallback buckets. Also runs when the map reaches its cap. */
function pruneMemory(now: number): void {
  if (now - lastSweepAt < MEMORY_SWEEP_MS && buckets.size < MAX_MEMORY_BUCKETS) return;
  lastSweepAt = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

function evictOldestBucket(): void {
  let oldestKey: string | undefined;
  let oldestResetAt = Infinity;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt < oldestResetAt) {
      oldestResetAt = bucket.resetAt;
      oldestKey = key;
    }
  }
  if (oldestKey !== undefined) buckets.delete(oldestKey);
}

/** Returns true when the request is allowed. Used as the in-memory fallback. */
export function checkRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  pruneMemory(now);
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (!bucket && buckets.size >= MAX_MEMORY_BUCKETS) evictOldestBucket();
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

let sharedClient: SupabaseClient | null = null;
let lastStoreWarningAt = 0;

function getSharedClient(): SupabaseClient | null {
  if (sharedClient) return sharedClient;
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) return null;
  sharedClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  return sharedClient;
}

function warnSharedStore(err: unknown): void {
  const now = Date.now();
  if (now - lastStoreWarningAt < 60_000) return;
  lastStoreWarningAt = now;
  const detail =
    err && typeof err === "object" && "message" in err ? String((err as { message?: unknown }).message) : String(err);
  console.warn("Rate limit shared store unavailable; using in-memory fallback.", detail);
}

/** Returns true/false from the shared store, or null when it is unavailable. */
async function checkSharedRateLimit(key: string, limit: number, windowMs: number): Promise<boolean | null> {
  const supabase = getSharedClient();
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.rpc("consume_rate_limit", {
      p_key: key,
      p_limit: limit,
      p_window_ms: windowMs,
    });
    if (error) {
      warnSharedStore(error);
      return null;
    }
    const row = (Array.isArray(data) ? data[0] : data) as { allowed?: unknown } | null;
    if (!row || typeof row.allowed !== "boolean") {
      warnSharedStore(new Error("Unexpected rate limit response."));
      return null;
    }
    return row.allowed;
  } catch (err) {
    warnSharedStore(err);
    return null;
  }
}

/** Best-effort client IP from common proxy headers. */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim().slice(0, 200) || "unknown";
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim().slice(0, 200) || "unknown";
  return "unknown";
}

/** Returns null when the request is allowed, or the shared 429 response when it is over the limit. */
export async function rateLimitResponse(
  req: Request,
  key: string,
  limit: number,
  windowMs: number,
): Promise<Response | null> {
  const bucketKey = `${key}:${clientIp(req)}`;
  const shared = await checkSharedRateLimit(bucketKey, limit, windowMs);
  const allowed = shared ?? checkRateLimit(bucketKey, limit, windowMs);
  if (allowed) return null;
  return Response.json({ error: "Too many requests. Please try again later." }, { status: 429 });
}

/** Reset all fallback buckets (used by tests). */
export function resetRateLimits(): void {
  buckets.clear();
  lastSweepAt = 0;
}
