/**
 * Retries short provider failures (rate limits, server errors, network blips)
 * a few times with a short wait before the caller marks the item failed.
 */

export const DEFAULT_RETRY_ATTEMPTS = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 800;
const MAX_RETRY_DELAY_MS = 5000;

export interface RetryOptions {
  /** Total tries, including the first one. */
  attempts?: number;
  /** Wait before the first retry. Each later wait doubles. */
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  isRetryable?: (error: unknown) => boolean;
}

/** Wait before retry number `attempt` (1 = wait after the first failure). */
export function retryDelayMs(attempt: number, baseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS): number {
  const safeBase = Math.max(0, Number.isFinite(baseDelayMs) ? baseDelayMs : 0);
  return Math.min(safeBase * 2 ** Math.max(0, attempt - 1), MAX_RETRY_DELAY_MS);
}

/** True for provider errors that are often temporary: rate limits, server errors, and network blips. */
export function isRetryableProviderFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "rate_limit" || code === "server" || code === "network";
}

/**
 * Runs `task` and retries it on retryable provider errors. The last error is
 * thrown unchanged, so the message the user sees stays the same.
 */
export async function withProviderRetry<T>(task: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const rawAttempts = Number(options.attempts ?? DEFAULT_RETRY_ATTEMPTS);
  const attempts = Math.max(1, Math.min(5, Math.floor(Number.isFinite(rawAttempts) ? rawAttempts : DEFAULT_RETRY_ATTEMPTS)));
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const isRetryable = options.isRetryable ?? isRetryableProviderFailure;

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await task();
    } catch (err) {
      lastError = err;
      if (attempt >= attempts || !isRetryable(err)) throw err;
      await sleep(retryDelayMs(attempt, baseDelayMs));
    }
  }
  throw lastError;
}
