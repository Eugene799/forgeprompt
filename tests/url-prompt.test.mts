import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_IDEA_LENGTH,
  buildIdeaFromPage,
  decodeEntities,
  htmlTitle,
  htmlToText,
  limitText,
  normalizeLines,
  normalizePageUrl,
} from "../src/lib/url-text.ts";
import { isPrivateIp } from "../src/lib/safe-fetch.ts";

test("normalizePageUrl adds a scheme and rejects unsafe or empty links", () => {
  assert.equal(normalizePageUrl("example.com/post"), "https://example.com/post");
  assert.equal(normalizePageUrl(" http://example.com/a?b=1 "), "http://example.com/a?b=1");
  assert.equal(normalizePageUrl(""), null);
  assert.equal(normalizePageUrl("javascript:alert(1)"), null);
  assert.equal(normalizePageUrl("ftp://example.com/file"), null);
});

test("decodeEntities reads named and numeric entities and keeps unknown ones", () => {
  assert.equal(decodeEntities("Tom &amp; Jerry &#8212; &quot;hi&quot; &#x1F600; &unknown;"), 'Tom & Jerry — "hi" 😀 &unknown;');
});

test("htmlTitle prefers og:title and falls back to the title tag", () => {
  assert.equal(
    htmlTitle('<html><head><title>Fallback</title><meta property="og:title" content="Shared &amp; Clean"></head></html>'),
    "Shared & Clean",
  );
  assert.equal(htmlTitle("<title>\n  Plain title\n</title>"), "Plain title");
  assert.equal(htmlTitle("<p>No title</p>"), "");
});

test("htmlToText keeps the article, drops scripts, and separates paragraphs", () => {
  const html = `<html><head><title>T</title><style>.x{color:red}</style></head>
    <body>
      <nav><a href="/">Home</a> <a href="/about">About</a></nav>
      <article>
        <h1>Ocean Story</h1>
        <p>First paragraph &amp; its detail.</p>
        <script>window.track("noise");</script>
        <p>Second&nbsp;paragraph with <b>bold</b> words.</p>
      </article>
      <footer>Copyright 2026</footer>
    </body></html>`;
  const text = htmlToText(html);
  assert.match(text, /^Ocean Story\nFirst paragraph & its detail\.\nSecond paragraph with bold words\.$/);
  assert.doesNotMatch(text, /Home|Copyright|track|color:red/);
});

test("limitText shortens long text at a word boundary and keeps short text", () => {
  const long = "word ".repeat(3000);
  const text = limitText(long, 6000);
  assert.ok(text.length <= 6000);
  assert.ok(text.endsWith("…"));
  assert.equal(limitText("short text", 50), "short text");
});

test("normalizeLines trims each line and removes blank lines", () => {
  assert.equal(normalizeLines("  one \t two \r\n\n three  "), "one two\nthree");
});

test("buildIdeaFromPage includes title, link, and an excerpt within the idea limit", () => {
  const url = "https://example.com/ocean";
  const text = "The town rebuilt its fishing fleet after the storm. ".repeat(60);
  const idea = buildIdeaFromPage("Ocean Story", text, url);
  assert.ok(idea.length <= MAX_IDEA_LENGTH);
  assert.ok(idea.includes('"Ocean Story"'));
  assert.ok(idea.includes(url));
  assert.ok(idea.endsWith("…"));
  assert.equal(
    buildIdeaFromPage("", "Some text about things.", "https://www.example.com/x"),
    'Make a video based on this page: "example.com" (https://www.example.com/x). Some text about things.',
  );
});

test("isPrivateIp blocks local and private addresses and allows public ones", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.5",
    "172.31.255.255",
    "192.168.1.10",
    "224.0.0.1",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "not-an-ip",
  ]) {
    assert.equal(isPrivateIp(ip), true, `${ip} should be blocked`);
  }
  for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:2800:220:1:248:1893:25c8:1946"]) {
    assert.equal(isPrivateIp(ip), false, `${ip} should be allowed`);
  }
});
