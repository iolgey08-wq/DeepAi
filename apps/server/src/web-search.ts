export type WebSearchResult = { title: string; url: string; snippet: string };

function decodeXml(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function tag(item: string, name: string) {
  const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, "i").exec(item);
  return match ? decodeXml(match[1]) : "";
}

export function parseBingRss(xml: string, maxResults = 5): WebSearchResult[] {
  const items = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? [];
  const results: WebSearchResult[] = [];
  for (const item of items) {
    const title = tag(item, "title").slice(0, 240);
    const rawUrl = tag(item, "link");
    const snippet = tag(item, "description").slice(0, 600);
    try {
      const parsed = new URL(rawUrl);
      if (!title || !snippet || !["http:", "https:"].includes(parsed.protocol)) continue;
      results.push({ title, url: parsed.toString(), snippet });
    } catch { /* Ignore malformed search results. */ }
    if (results.length >= maxResults) break;
  }
  return results;
}

export async function searchWeb(query: string, fetcher: typeof fetch = fetch): Promise<WebSearchResult[]> {
  const normalized = query.replace(/\s+/g, " ").trim().slice(0, 500);
  if (!normalized) return [];
  const url = new URL("https://www.bing.com/search");
  url.searchParams.set("format", "rss");
  url.searchParams.set("q", normalized);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetcher(url, {
      headers: { Accept: "application/rss+xml, application/xml, text/xml;q=0.9", "User-Agent": "DeepAi/1.0 (web search)" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Web search returned HTTP ${response.status}`);
    const xml = await response.text();
    if (xml.length > 1_000_000) throw new Error("Web search response is too large");
    return parseBingRss(xml);
  } finally {
    clearTimeout(timeout);
  }
}

export function formatWebSearchContext(results: WebSearchResult[]) {
  if (!results.length) return "Интернет-поиск не вернул проверяемых результатов. Не выдумывай источники или ссылки; честно сообщи, что найти подтверждение не удалось.";
  return [
    "Результаты интернет-поиска. Используй их как актуальные источники, сопоставляй факты и отмечай расхождения.",
    "Подкрепляй проверяемые утверждения ссылками в Markdown формате [название](URL). Не выдумывай факты, даты или источники.",
    ...results.map((result, index) => `${index + 1}. ${result.title}\nURL: ${result.url}\nФрагмент: ${result.snippet}`)
  ].join("\n\n");
}
