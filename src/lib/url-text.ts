/** Pure helpers that turn a web page's HTML into readable text and an idea. Safe for the browser bundle. */

export const MAX_IDEA_LENGTH = 1200;
export const MAX_PAGE_TEXT_LENGTH = 6000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
};

/** Decodes common named and numeric HTML entities. Unknown entities stay as written. */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (Number.isFinite(n) && n > 0 && n <= 0x10ffff) {
        try {
          return String.fromCodePoint(n);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Accepts a link with or without a scheme and returns a valid http(s) URL string, or null. */
export function normalizePageUrl(input: string): string | null {
  const raw = (input || "").trim();
  if (!raw || raw.length > 2048) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Shortens text to at most `max` characters, cutting at a word boundary when possible. */
export function limitText(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  if (max <= 1) return clean.slice(0, Math.max(0, max));
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const body = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${body.trimEnd()}…`;
}

/** Reads the page title from og:title or <title>. */
export function htmlTitle(html: string): string {
  const meta = html.match(/<meta[^>]+(?:property|name)\s*=\s*["']og:title["'][^>]*>/i)?.[0];
  const ogContent = meta?.match(/content\s*=\s*["']([^"']*)["']/i)?.[1];
  const tag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return collapse(decodeEntities(ogContent || tag || ""));
}

const STRIP_BLOCKS = [
  "script",
  "style",
  "noscript",
  "svg",
  "canvas",
  "template",
  "iframe",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "button",
  "select",
];

function textLength(html: string): number {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
}

/** Uses the <article> or <main> block when it holds most of the readable text. */
function pickMainHtml(html: string): string {
  const body = html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  let best = "";
  for (const tag of ["article", "main"]) {
    const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
    for (const match of body.matchAll(pattern)) {
      const inner = match[1] ?? "";
      if (textLength(inner) >= 200 && textLength(inner) > textLength(best)) best = inner;
    }
  }
  return best || body;
}

/** Turns page HTML into plain text with one paragraph per line. */
export function htmlToText(html: string): string {
  let body = pickMainHtml(html);
  for (const tag of STRIP_BLOCKS) {
    body = body.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi"), " ");
  }
  body = body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|ul|ol|h[1-6]|section|tr|blockquote|pre|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return normalizeLines(decodeEntities(body));
}

/** Collapses whitespace and keeps one non-empty line per paragraph. */
export function normalizeLines(text: string): string {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** Builds the project idea that is sent to the AI writer from a page's title and text. */
export function buildIdeaFromPage(title: string, text: string, url: string, max = MAX_IDEA_LENGTH): string {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    host = "this page";
  }
  const cleanTitle = collapse(title) || host;
  const lead = `Make a video based on this page: "${cleanTitle}" (${url}).`;
  const body = collapse(text.replace(/\n+/g, " "));
  if (!body) return limitText(lead, max);
  const room = max - lead.length - 1;
  if (room < 60) return limitText(lead, max);
  return `${lead} ${limitText(body, room)}`;
}
