import test from "node:test";
import assert from "node:assert/strict";
import { buildContextualSearchQuery, formatWebSearchContext, parseBingRss, searchWeb, shouldUseWebSearch } from "./web-search.js";

test("parses and sanitizes Bing RSS results", () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>Example &amp; source</title><link>https://example.com/a</link><description><![CDATA[Useful <b>summary</b> text.]]></description></item>
    <item><title>Unsafe</title><link>javascript:alert(1)</link><description>Do not use</description></item>
  </channel></rss>`;
  assert.deepEqual(parseBingRss(xml), [{ title: "Example & source", url: "https://example.com/a", snippet: "Useful summary text." }]);
});

test("removes duplicate URLs from RSS search results", () => {
  const xml = `<rss>
    <item><title>First result</title><link>https://example.com/story</link><description>First description.</description></item>
    <item><title>Duplicate result</title><link>https://example.com/story</link><description>Duplicate description.</description></item>
    <item><title>Second result</title><link>https://example.com/other</link><description>Another description.</description></item>
  </rss>`;
  const results = parseBingRss(xml);
  assert.deepEqual(results.map((result) => result.url), [
    "https://example.com/story",
    "https://example.com/other"
  ]);
});

test("deduplicates equivalent URLs after removing tracking parameters and fragments", () => {
  const xml = `<rss>
    <item><title>First result</title><link>https://example.com/story?utm_source=newsletter&amp;id=42#top</link><description>First description.</description></item>
    <item><title>Duplicate result</title><link>https://example.com/story?id=42&amp;fbclid=tracking</link><description>Duplicate description.</description></item>
    <item><title>Different result</title><link>https://example.com/story?id=43</link><description>Another description.</description></item>
  </rss>`;
  const results = parseBingRss(xml);
  assert.deepEqual(results.map((result) => result.url), [
    "https://example.com/story?id=42",
    "https://example.com/story?id=43"
  ]);
});

test("canonicalizes query parameter order and case-insensitive tracking keys", () => {
  const xml = `<rss>
    <item><title>First result</title><link>https://EXAMPLE.com:443/story?z=9&amp;UTM_SOURCE=feed&amp;a=1</link><description>First description.</description></item>
    <item><title>Duplicate result</title><link>https://example.com/story?a=1&amp;z=9&amp;utm_medium=email</link><description>Duplicate description.</description></item>
  </rss>`;
  const results = parseBingRss(xml);
  assert.deepEqual(results.map((result) => result.url), ["https://example.com/story?a=1&z=9"]);
});

test("limits the number of RSS results", () => {
  const xml = Array.from({ length: 8 }, (_, i) => `<item><title>Title ${i}</title><link>https://example.com/${i}</link><description>Snippet ${i}</description></item>`).join("");
  assert.equal(parseBingRss(xml, 3).length, 3);
});

test("uses the Bing News RSS endpoint for news queries", async () => {
  let requested = "";
  const results = await searchWeb("  latest   GPU news ", async (input) => {
    requested = String(input);
    return new Response("<rss><item><title>Latest GPU news</title><link>https://news.example/gpu</link><description>Fresh report</description></item></rss>", { status: 200 });
  });
  assert.match(requested, /\/news\/search/);
  assert.match(requested, /format=rss/);
  assert.match(requested, /latest\+GPU\+news/);
  assert.equal(results.length, 1);
});

test("uses the regular Bing RSS endpoint for non-news searches", async () => {
  let requested = "";
  await searchWeb("current GPU price", async (input) => {
    requested = String(input);
    return new Response("<rss><item><title>GPU price</title><link>https://news.example/price</link><description>Retail price report</description></item></rss>", { status: 200 });
  });
  assert.match(requested, /\/search\?/);
  assert.doesNotMatch(requested, /\/news\/search/);
});

test("unwraps Bing News tracking links to the publisher URL", () => {
  const destination = encodeURIComponent("https://publisher.example/articles/gpu?id=42");
  const xml = `<rss><item><title>GPU launch report</title><link>https://www.bing.com/news/apiclick.aspx?ref=feed&url=${destination}&c=tracking</link><description>New graphics card launch details.</description></item></rss>`;
  const results = parseBingRss(xml);
  assert.equal(results.length, 1);
  assert.equal(results[0].url, "https://publisher.example/articles/gpu?id=42");
});

test("rejects unsafe destinations hidden inside Bing News tracking links", () => {
  const xml = `<rss><item><title>Unsafe result</title><link>https://www.bing.com/news/apiclick.aspx?url=javascript%3Aalert(1)</link><description>Unsafe destination.</description></item></rss>`;
  assert.deepEqual(parseBingRss(xml), []);
});

test("preserves valid RSS publication dates and exposes them to the model", () => {
  const results = parseBingRss(
    `<rss><item><title>GPU launch report</title><link>https://example.com/gpu</link><description>New card announcement</description><pubDate>Tue, 29 Dec 2026 10:30:00 GMT</pubDate></item></rss>`
  );
  assert.equal(results[0].publishedAt, "2026-12-29T10:30:00.000Z");
  assert.match(formatWebSearchContext(results), /Дата публикации: 2026-12-29T10:30:00.000Z/);
});

test("ignores invalid RSS publication dates", () => {
  const results = parseBingRss(
    `<rss><item><title>GPU report</title><link>https://example.com/gpu</link><description>Report</description><pubDate>not a date</pubDate></item></rss>`
  );
  assert.equal(results[0].publishedAt, undefined);
});
test("returns no results for an empty query", async () => {
  assert.deepEqual(await searchWeb("   ", async () => { throw new Error("must not fetch"); }), []);
});

test("matches Russian inflections of graphics-card queries and prefers fresher ties", async () => {
  const results = await searchWeb("новости о видеокартах NVIDIA", async () => new Response(
    `<rss>
      <item><title>NVIDIA graphics card report</title><link>https://example.com/older</link><description>NVIDIA GPU graphics card update.</description><pubDate>Mon, 28 Dec 2026 10:00:00 GMT</pubDate></item>
      <item><title>NVIDIA graphics card report</title><link>https://example.com/newer</link><description>NVIDIA GPU graphics card update.</description><pubDate>Wed, 30 Dec 2026 10:00:00 GMT</pubDate></item>
    </rss>`,
    { status: 200 }
  ));
  assert.deepEqual(results.map((result) => result.url), [
    "https://example.com/newer",
    "https://example.com/older"
  ]);
});

test("filters unrelated search results for a specific query", async () => {
  const results = await searchWeb("последние новости о новых видеокартах NVIDIA", async () => new Response(
    `<rss><item><title>Microsoft Intune device management</title><link>https://example.com/intune</link><description>Manage Windows devices.</description></item><item><title>NVIDIA RTX GPU release news</title><link>https://example.com/nvidia</link><description>New graphics cards and launch details.</description></item></rss>`,
    { status: 200 }
  ));
  assert.equal(results.length, 1);
  assert.match(results[0].title, /NVIDIA/);
});

test("returns no unrelated sources when none match the query", async () => {
  const results = await searchWeb("NVIDIA RTX GPU release", async () => new Response(
    `<rss><item><title>Microsoft Surface warranty support</title><link>https://example.com/surface</link><description>Service plans for Surface devices.</description></item></rss>`,
    { status: 200 }
  ));
  assert.deepEqual(results, []);
});


test("ranks relevant results and rejects results matching only one incidental query word", async () => {
  const results = await searchWeb("NVIDIA RTX graphics card release news", async () => new Response(
    `<rss>
      <item><title>Latest release news</title><link>https://example.com/incidental</link><description>General technology release news.</description></item>
      <item><title>NVIDIA RTX graphics cards launch</title><link>https://example.com/gpu</link><description>New NVIDIA GPU release and graphics card details.</description></item>
      <item><title>RTX graphics card market analysis</title><link>https://example.com/second</link><description>Analysis of NVIDIA graphics cards and GPU models.</description></item>
    </rss>`,
    { status: 200 }
  ));
  assert.deepEqual(results.map((result) => result.url), ["https://example.com/gpu", "https://example.com/second"]);
});

test("handles invalid numeric XML entities without throwing", () => {
  const results = parseBingRss(
    `<rss><item><title>Broken &#x110000; entity</title><link>https://example.com/</link><description>Valid description &#99999999;</description></item></rss>`
  );
  assert.equal(results.length, 1);
  assert.match(results[0].title, /Broken/);
});


test("automatically enables web search for current-events questions", () => {
  assert.equal(shouldUseWebSearch("Последние новости о новых видеокартах NVIDIA"), true);
  assert.equal(shouldUseWebSearch("Что нового вышло на этой неделе?"), true);
  assert.equal(shouldUseWebSearch("Compare RTX 5090 and RTX 4090"), false);
  assert.equal(shouldUseWebSearch("обычный вопрос", true), true);
});

test("adds the previous user topic to short contextual follow-up searches", () => {
  assert.equal(
    buildContextualSearchQuery([
      { role: "user", content: "Последние новости о видеокартах NVIDIA RTX 60" },
      { role: "assistant", content: "Нашёл несколько публикаций." },
      { role: "user", content: "А когда они выйдут?" }
    ]),
    "Последние новости о видеокартах NVIDIA RTX 60 — А когда они выйдут?"
  );
});

test("does not rewrite standalone search questions", () => {
  assert.equal(
    buildContextualSearchQuery([
      { role: "user", content: "Новости о процессорах AMD" },
      { role: "user", content: "Сколько стоит Ryzen 9 9950X?" }
    ]),
    "Сколько стоит Ryzen 9 9950X?"
  );
});

test("automatically enables search for natural Russian price phrasing", () => {
  assert.equal(shouldUseWebSearch("По какой цене продаётся RTX 5090?"), true);
  assert.equal(shouldUseWebSearch("Сколько обойдётся новый процессор?"), true);
});

test("recognizes natural price questions in Russian and English", async () => {
  for (const query of ["По какой цене продаётся RTX 5090?", "How much is the RTX 5090?"]) {
    const results = await searchWeb(query, async () => new Response(
      `<rss>
        <item><title>RTX 5090 retail listing</title><link>https://example.com/retail</link><description>Available now for €2,499.</description></item>
        <item><title>RTX 5090 gaming review</title><link>https://example.com/review</link><description>Performance benchmarks and gaming results.</description></item>
      </rss>`,
      { status: 200 }
    ));
    assert.deepEqual(results.map((result) => result.url), ["https://example.com/retail"]);
  }
});

test("accepts numeric currency prices even when price words are absent", async () => {
  for (const [currency, amount] of [["€", "2,499"], ["$", "1,999"], ["£", "1,799"]]) {
    const results = await searchWeb("цена RTX 5090", async () => new Response(
      `<rss><item><title>RTX 5090 retail listing</title><link>https://example.com/rtx5090-${encodeURIComponent(currency)}</link><description>Available now for ${currency}${amount}.</description></item></rss>`,
      { status: 200 }
    ));
    assert.equal(results.length, 1, `Expected numeric ${currency} price to qualify`);
  }
});

test("finds price and release-date sources while filtering unrelated pages", async () => {
  const priceResults = await searchWeb("RTX 5090 цена в Нидерландах", async () => new Response(
    `<rss>
      <item><title>RTX 5090 prices in the Netherlands</title><link>https://example.com/rtx-price</link><description>Retail cost and prices at Dutch stores.</description></item>
      <item><title>RTX 5090 review</title><link>https://example.com/review</link><description>Performance benchmarks and gaming results.</description></item>
      <item><title>Amsterdam weather forecast</title><link>https://example.com/weather</link><description>Rain and temperature this week.</description></item>
    </rss>`,
    { status: 200 }
  ));
  assert.equal(priceResults.length, 1);
  assert.match(priceResults[0].title, /prices/i);

  const releaseResults = await searchWeb("NVIDIA RTX 60 release date", async () => new Response(
    `<rss>
      <item><title>NVIDIA RTX 60 launch date and release window</title><link>https://example.com/rtx60</link><description>Report discusses the expected launch schedule.</description></item>
      <item><title>RTX 5090 review and benchmarks</title><link>https://example.com/rtx5090</link><description>Performance of the current graphics card.</description></item>
    </rss>`,
    { status: 200 }
  ));
  assert.equal(releaseResults.length, 1);
  assert.match(releaseResults[0].title, /RTX 60/i);
});

test("keeps numeric follow-up years attached to the previous topic", () => {
  assert.equal(
    buildContextualSearchQuery([
      { role: "user", content: "Новости о выходе новых видеокарт NVIDIA" },
      { role: "user", content: "А в 2027 году?" }
    ]),
    "Новости о выходе новых видеокарт NVIDIA — А в 2027 году?"
  );
});

test("reports upstream HTTP errors instead of treating them as empty results", async () => {
  await assert.rejects(
    searchWeb("NVIDIA latest news", async () => new Response("upstream unavailable", { status: 503 })),
    /HTTP 503/
  );
});

test("rejects HTML challenge pages and malformed upstream payloads", async () => {
  await assert.rejects(
    searchWeb("NVIDIA latest news", async () => new Response("<html><title>Access denied</title></html>", { status: 200 })),
    /invalid RSS\/XML response/
  );
});

test("rejects oversized upstream responses", async () => {
  await assert.rejects(
    searchWeb("NVIDIA latest news", async () => new Response("x".repeat(1_000_001), { status: 200 })),
    /response is too large/
  );
});


test("automatically enables web search for Russian price and release-date questions", () => {
  assert.equal(shouldUseWebSearch("Сколько стоит RTX 5090?"), true);
  assert.equal(shouldUseWebSearch("Какая стоимость нового процессора?"), true);
  assert.equal(shouldUseWebSearch("Когда выйдут новые видеокарты NVIDIA?"), true);
  assert.equal(shouldUseWebSearch("Когда появятся новые модели?"), true);
  assert.equal(shouldUseWebSearch("Дата выхода следующего поколения GPU"), true);
});

test("automatically enables web search for English price and release-date questions", () => {
  assert.equal(shouldUseWebSearch("How much does the RTX 5090 cost?"), true);
  assert.equal(shouldUseWebSearch("When will the next GPU launch?"), true);
});

test("parses Atom feed entries and alternate links", () => {
  const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <entry><title>GPU launch update</title><link rel="alternate" href="https://example.com/gpu-atom"/>
      <summary>New graphics card launch details.</summary><updated>2026-12-30T09:00:00Z</updated></entry>
  </feed>`;
  const results = parseBingRss(xml);
  assert.equal(results.length, 1);
  assert.equal(results[0].url, "https://example.com/gpu-atom");
  assert.equal(results[0].publishedAt, "2026-12-30T09:00:00.000Z");
  assert.match(results[0].snippet, /graphics card launch/);
});


test("prefers an Atom alternate link over self and enclosure links", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
    <title>GPU launch update</title>
    <link rel="self" href="https://example.com/feed/item"/>
    <link rel="enclosure" href="https://example.com/image.jpg"/>
    <link rel="alternate" type="text/html" href="https://example.com/article"/>
    <summary>New graphics card launch details.</summary>
  </entry></feed>`;
  const results = parseBingRss(xml);
  assert.equal(results.length, 1);
  assert.equal(results[0].url, "https://example.com/article");
});

test("uses Atom content when summary is absent", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
    <title>GPU report</title><link href="https://example.com/gpu-report"/>
    <content type="html">&lt;p&gt;Detailed GPU launch report.&lt;/p&gt;</content>
  </entry></feed>`;
  const results = parseBingRss(xml);
  assert.equal(results.length, 1);
  assert.match(results[0].snippet, /Detailed GPU launch report/);
});

test("rejects non-HTTP Atom alternate links", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
    <title>Unsafe result</title><link rel="alternate" href="javascript:alert(1)"/>
    <summary>Unsafe link must not be returned.</summary>
  </entry></feed>`;
  assert.deepEqual(parseBingRss(xml), []);
});

test("automatically enables web search for version, update, and availability questions", () => {
  assert.equal(shouldUseWebSearch("Какая последняя версия Android?"), true);
  assert.equal(shouldUseWebSearch("Когда выйдет новая версия приложения?"), true);
  assert.equal(shouldUseWebSearch("Есть ли RTX 5090 в наличии?"), true);
  assert.equal(shouldUseWebSearch("Is this service currently available?"), true);
  assert.equal(shouldUseWebSearch("Explain how software versioning works"), false);
});

test("automatically enables web search for alternate price and release-date phrasing", () => {
  assert.equal(shouldUseWebSearch("Какая цена RTX 5090?"), true);
  assert.equal(shouldUseWebSearch("Сколько стоит RTX 5090 сейчас?"), true);
  assert.equal(shouldUseWebSearch("What is the price of the RTX 5090?"), true);
  assert.equal(shouldUseWebSearch("Current price of DDR5 memory"), true);
  assert.equal(shouldUseWebSearch("When is the RTX 6090 release date?"), true);
  assert.equal(shouldUseWebSearch("What does a release date mean?"), false);
  assert.equal(shouldUseWebSearch("Что значит дата релиза?"), false);
});


test("matches Russian device categories to English-language search results", async () => {
  const cases = [
    ["новости о ноутбуках ASUS", "ASUS laptop announcement", "New ASUS notebook models announced."],
    ["цена смартфона Samsung", "Samsung smartphone retail price", "Samsung mobile phone available for €899."],
    ["последняя версия браузера Firefox", "Firefox browser latest version", "Mozilla browser version update released."]
  ] as const;
  for (const [query, title, description] of cases) {
    const results = await searchWeb(query, async () => new Response(
      `<rss><item><title>${title}</title><link>https://example.com/${encodeURIComponent(query)}</link><description>${description}</description></item></rss>`,
      { status: 200 }
    ));
    assert.equal(results.length, 1, `Expected a relevant result for: ${query}`);
  }
});

test("keeps exact product model tokens as required relevance signals", async () => {
  const results = await searchWeb("Samsung Galaxy S26 Ultra release date", async () => new Response(
    `<rss>
      <item><title>Samsung Galaxy S26 Ultra launch date</title><link>https://example.com/s26-ultra</link><description>Release schedule for Galaxy S26 Ultra.</description></item>
      <item><title>Samsung Galaxy S25 review</title><link>https://example.com/s25</link><description>Older Galaxy phone review and benchmarks.</description></item>
    </rss>`,
    { status: 200 }
  ));
  assert.equal(results.length, 1);
  assert.match(results[0].title, /S26 Ultra/);
});


test("matches Russian transliterations of manufacturers with exact model names", async () => {
  const cases = [
    ["цена самсунг galaxy s26 ultra", "Samsung Galaxy S26 Ultra retail price", "Available for €1,299."],
    ["новости нвидиа rtx 5080", "NVIDIA RTX 5080 announcement", "New GPU details and launch report."],
    ["ноутбук леново thinkpad x1", "Lenovo ThinkPad X1 laptop update", "New notebook configuration announced."]
  ] as const;
  for (const [query, title, description] of cases) {
    const results = await searchWeb(query, async () => new Response(
      `<rss><item><title>${title}</title><link>https://example.com/${encodeURIComponent(query)}</link><description>${description}</description></item></rss>`,
      { status: 200 }
    ));
    assert.equal(results.length, 1, `Expected a matching manufacturer/model result for: ${query}`);
  }
});

test("matches Russian hardware specification terms in English results", async () => {
  const cases = [
    ["оперативная память 32 gb", "32GB DDR5 RAM memory specification", "The system includes 32 GB of high-speed memory."],
    ["видеопамять rtx 5080 16gb", "RTX 5080 graphics card specifications", "The GPU includes 16GB VRAM video memory."],
    ["частота процессора ryzen 9950x", "Ryzen 9950X CPU clock frequency", "Processor clock speed and core frequency details."]
  ] as const;
  for (const [query, title, description] of cases) {
    const results = await searchWeb(query, async () => new Response(
      `<rss><item><title>${title}</title><link>https://example.com/${encodeURIComponent(query)}</link><description>${description}</description></item></rss>`,
      { status: 200 }
    ));
    assert.equal(results.length, 1, `Expected a matching technical-specification result for: ${query}`);
  }
});


test("rejects near-match products with a different numeric model identifier", async () => {
  const results = await searchWeb("Samsung Galaxy S26 Ultra release date", async () => new Response(
    `<rss>
      <item><title>Samsung Galaxy S26 Ultra launch date</title><link>https://example.com/s26</link><description>Release schedule for Galaxy S26 Ultra.</description></item>
      <item><title>Samsung Galaxy S25 Ultra launch date</title><link>https://example.com/s25</link><description>Release schedule for Galaxy S25 Ultra.</description></item>
    </rss>`,
    { status: 200 }
  ));
  assert.deepEqual(results.map((result) => result.url), ["https://example.com/s26"]);
});


test("includes source domains and clearly marks missing publication dates", () => {
  const context = formatWebSearchContext([
    { title: "Official product specifications", url: "https://www.example.org/specs", snippet: "Specification details." },
    { title: "Independent review", url: "https://review.example.net/device", snippet: "Review details.", publishedAt: "2026-12-29T10:30:00.000Z" }
  ]);
  assert.match(context, /Домен источника: www?\\.example\\.org|Домен источника: example\\.org/);
  assert.match(context, /Дата публикации: не указана/);
  assert.match(context, /review\\.example\\.net/);
  assert.match(context, /не полный текст статьи/);
  assert.match(context, /не называй источник официальным или надёжным только по домену/i);
});

test("prioritizes distinct source domains before repeating a domain", async () => {
  const results = await searchWeb("NVIDIA RTX 5080", async () => new Response(
    `<rss>
      <item><title>NVIDIA RTX 5080 specifications</title><link>https://www.vendor.example/specs</link><description>NVIDIA RTX 5080 graphics card specifications.</description></item>
      <item><title>NVIDIA RTX 5080 review</title><link>https://vendor.example/review</link><description>NVIDIA RTX 5080 independent review.</description></item>
      <item><title>NVIDIA RTX 5080 analysis</title><link>https://hardware.example/analysis</link><description>NVIDIA RTX 5080 performance analysis.</description></item>
    </rss>`,
    { status: 200 }
  ));
  assert.equal(results.length, 3);
  assert.equal(new Set(results.map((result) => new URL(result.url).hostname.replace(/^www\\./, ""))).size, 2);
  assert.equal(results[0].url, "https://vendor.example/specs");
  assert.equal(results[1].url, "https://hardware.example/analysis");
});
