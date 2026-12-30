import test from "node:test";
import assert from "node:assert/strict";
import { formatWebSearchContext, parseBingRss, searchWeb } from "./web-search.js";

test("parses and sanitizes Bing RSS results", () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>Example &amp; source</title><link>https://example.com/a</link><description><![CDATA[Useful <b>summary</b> text.]]></description></item>
    <item><title>Unsafe</title><link>javascript:alert(1)</link><description>Do not use</description></item>
  </channel></rss>`;
  assert.deepEqual(parseBingRss(xml), [{ title: "Example & source", url: "https://example.com/a", snippet: "Useful summary text." }]);
});

test("limits the number of RSS results", () => {
  const xml = Array.from({ length: 8 }, (_, i) => `<item><title>Title ${i}</title><link>https://example.com/${i}</link><description>Snippet ${i}</description></item>`).join("");
  assert.equal(parseBingRss(xml, 3).length, 3);
});

test("performs a bounded search request and formats source links", async () => {
  let requested = "";
  const results = await searchWeb("  current   news ", async (input) => {
    requested = String(input);
    return new Response("<rss><item><title>News</title><link>https://news.example/</link><description>Fresh report</description></item></rss>", { status: 200 });
  });
  assert.match(requested, /format=rss/);
  assert.match(requested, /current\+news/);
  assert.equal(results.length, 1);
  assert.match(formatWebSearchContext(results), /\[News\]\(https:\/\/news.example\/\)/);
});

test("returns no results for an empty query", async () => {
  assert.deepEqual(await searchWeb("   ", async () => { throw new Error("must not fetch"); }), []);
});
