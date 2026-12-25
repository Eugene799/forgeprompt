export type JsonObject = Record<string, unknown>;

/** Reads a JSON object request body. Returns null for invalid JSON, arrays, null, and other non-objects. */
export async function readJsonObject(req: Request): Promise<JsonObject | null> {
  try {
    const body: unknown = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    return body as JsonObject;
  } catch {
    return null;
  }
}

/** Returns a string field from a JSON object, or an empty string when it is missing or not a string. */
export function stringField(body: JsonObject, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

/** Basic email shape check used by the auth and profile routes. */
export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export const MAX_GUIDANCE_LENGTH = 500;

/**
 * Reads the optional rewrite guidance field. A missing field means no guidance.
 * Any other non-string value, or text over 500 characters, is rejected.
 */
export function readGuidance(body: JsonObject): { ok: true; guidance: string } | { ok: false; error: string } {
  const raw = body.guidance;
  if (raw === undefined) return { ok: true, guidance: "" };
  if (typeof raw !== "string") return { ok: false, error: "Guidance must be text." };
  const guidance = raw.replace(/\s+/g, " ").trim();
  if (guidance.length > MAX_GUIDANCE_LENGTH) {
    return { ok: false, error: `Guidance must be ${MAX_GUIDANCE_LENGTH} characters or fewer.` };
  }
  return { ok: true, guidance };
}
