import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  MAX_PAGE_TEXT_LENGTH,
  htmlToText,
  htmlTitle,
  limitText,
  normalizeLines,
  normalizePageUrl,
} from "./url-text.ts";

/** Raised when a link cannot be read. The message is safe to show to the user. */
export class PageFetchError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "PageFetchError";
    this.status = status;
  }
}

function isPrivateV4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && parts[2] === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateV6(ip: string): boolean {
  const v = ip.toLowerCase().split("%")[0];
  if (v === "::" || v === "::1") return true;
  const dotted = v.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return isPrivateV4(dotted[1]);
  // IPv4-mapped addresses such as ::ffff:7f00:1.
  if (v.startsWith("::ffff:")) {
    const tail = v.slice(7);
    if (isIP(tail) === 4) return isPrivateV4(tail);
    const groups = tail.split(":");
    if (groups.length === 2) {
      const a = parseInt(groups[0], 16);
      const b = parseInt(groups[1], 16);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        return isPrivateV4(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
      }
    }
  }
  const first = parseInt(v.split(":")[0] || "0", 16);
  if (!Number.isFinite(first)) return true;
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link local
    (first & 0xffc0) === 0xfec0 || // fec0::/10 site local
    (first & 0xff00) === 0xff00 // multicast
  );
}

/** Returns true for loopback, private, link-local, multicast, and invalid IP addresses. */
export function isPrivateIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "");
  const version = isIP(clean);
  if (version === 4) return isPrivateV4(clean);
  if (version === 6) return isPrivateV6(clean);
  return true;
}

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

/** Rejects links that point to the local machine or a private network. */
export async function assertHostAllowed(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PageFetchError("Only http and https links are supported.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) throw new PageFetchError("This link is not valid.");
  if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new PageFetchError("This link points to a private address.");
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new PageFetchError("This link points to a private address.");
    return;
  }
  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new PageFetchError("Could not find that website. Check the link and try again.", 502);
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new PageFetchError("This link points to a private address.");
  }
}

const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const ALLOWED_TYPES = ["text/html", "application/xhtml+xml", "text/plain"];

function charsetOf(contentType: string): string {
  const match = contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i);
  return match?.[1] || "utf-8";
}

async function readLimited(res: Response, maxBytes: number, charset: string): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value.subarray(0, maxBytes - total));
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks);
  try {
    return new TextDecoder(charset).decode(merged);
  } catch {
    return new TextDecoder().decode(merged);
  }
}

interface ReadablePage {
  url: string;
  title: string;
  text: string;
}

/** Fetches a public web page and extracts its title and readable text. */
export async function fetchReadablePage(input: string): Promise<ReadablePage> {
  const normalized = normalizePageUrl(input);
  if (!normalized) throw new PageFetchError("Enter a valid web link that starts with http:// or https://.");
  let current = new URL(normalized);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertHostAllowed(current);
    let res: Response;
    try {
      res = await fetch(current, {
        redirect: "manual",
        cache: "no-store",
        headers: {
          "User-Agent": "PromptForge/1.0 (url-to-prompt)",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        },
        signal: AbortSignal.timeout(12_000),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new PageFetchError("The page took too long to respond. Try again.", 504);
      }
      throw new PageFetchError("Could not reach that website. Check the link and try again.", 502);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location) throw new PageFetchError("The page sent a broken redirect.", 502);
      if (hop === MAX_REDIRECTS) throw new PageFetchError("The page redirected too many times.", 502);
      try {
        current = new URL(location, current);
      } catch {
        throw new PageFetchError("The page sent a broken redirect.", 502);
      }
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new PageFetchError(`The page returned HTTP ${res.status}.`, 502);
    }

    const contentTypeHeader = res.headers.get("content-type") || "";
    const contentType = contentTypeHeader.split(";")[0].trim().toLowerCase();
    if (!ALLOWED_TYPES.includes(contentType)) {
      await res.body?.cancel().catch(() => {});
      throw new PageFetchError("This link is not a web page or a text page.", 400);
    }

    const raw = await readLimited(res, MAX_BYTES, charsetOf(contentTypeHeader));
    let title: string;
    let text: string;
    if (contentType === "text/plain") {
      title = "";
      text = normalizeLines(raw);
    } else {
      title = htmlTitle(raw);
      text = htmlToText(raw);
    }
    text = limitText(text, MAX_PAGE_TEXT_LENGTH);
    if (text.replace(/\s+/g, "").length < 40) {
      throw new PageFetchError("Could not find readable text on this page.", 422);
    }
    return { url: current.toString(), title: title || current.hostname.replace(/^www\./, ""), text };
  }
  throw new PageFetchError("The page redirected too many times.", 502);
}
