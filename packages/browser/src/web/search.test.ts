import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  SEARCH_PROVIDERS,
  SEARCH_TIMEOUT_MS,
  detectSearchBotChallenge,
  parseBraveJson,
  parseDuckDuckGoHtml,
  parseExaJson,
  parseGithubJson,
  parseSerperJson,
  parseTavilyJson,
  parseWikipediaJson,
  webSearch,
} from "./search.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html" },
  });
}

function ddgPage(count: number): string {
  let html = "";
  for (let i = 1; i <= count; i += 1) {
    html += `<a class="result__a" href="https://example.com/${i}">Result ${i}</a>`;
    html += `<a class="result__snippet">Snippet ${i}</a>`;
  }
  return html;
}

describe("web search parser helpers", () => {
  it("parses DuckDuckGo HTML results, redirect URLs, entities and snippets", () => {
    const html = `
      <div class="result">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone%3Fa%3D1&amp;rut=abc">First &amp; Best</a>
        <a class="result__snippet" href="x">First <b>snippet</b> text</a>
      </div>
      <a class="other" href="https://ignored.example/">Ignored</a>
      <div class="result">
        <a class="result__a" href="https://example.org/two">Second</a>
        <span class="result__snippet">Second snippet</span>
      </div>
      <div class="result">
        <a class="result__a" href="javascript:alert(1)">Bad scheme</a>
      </div>
    `;
    expect(parseDuckDuckGoHtml(html)).toEqual([
      { title: "First & Best", url: "https://example.com/one?a=1", snippet: "First snippet text" },
      { title: "Second", url: "https://example.org/two", snippet: "Second snippet" },
    ]);
  });

  it("parses Wikipedia search JSON with encoded article URLs", () => {
    const results = parseWikipediaJson({
      query: {
        search: [
          { title: "Cat", snippet: "A <span class=\"searchmatch\">cat</span> &amp; friend", timestamp: "2026-01-02T03:04:05Z" },
          { title: "Cats & Dogs", snippet: "Pets" },
          { title: "", snippet: "missing title" },
        ],
      },
    });
    expect(results).toEqual([
      {
        title: "Cat",
        url: "https://en.wikipedia.org/wiki/Cat",
        snippet: "A cat & friend",
        published: "2026-01-02T03:04:05Z",
      },
      {
        title: "Cats & Dogs",
        url: "https://en.wikipedia.org/wiki/Cats_%26_Dogs",
        snippet: "Pets",
      },
    ]);
    expect(parseWikipediaJson({})).toEqual([]);
  });

  it("parses GitHub, Brave, Exa, Tavily and Serper JSON payloads", () => {
    expect(
      parseGithubJson({
        items: [
          {
            full_name: "noodle/cook",
            html_url: "https://github.com/noodle/cook",
            description: "Browser &amp; search",
            pushed_at: "2026-02-01T00:00:00Z",
          },
          { name: "fallback", html_url: "//github.com/fallback", description: null },
          { full_name: "broken", html_url: "not-a-url" },
        ],
      }),
    ).toEqual([
      {
        title: "noodle/cook",
        url: "https://github.com/noodle/cook",
        snippet: "Browser & search",
        published: "2026-02-01T00:00:00Z",
      },
      { title: "fallback", url: "https://github.com/fallback", snippet: "" },
    ]);

    expect(
      parseBraveJson({
        web: {
          results: [
            { title: "Brave", url: "https://brave.example/", description: "desc", page_age: "2026-01-01" },
            { title: "Skip", url: "ftp://brave.example/file" },
          ],
        },
      }),
    ).toEqual([{ title: "Brave", url: "https://brave.example/", snippet: "desc", published: "2026-01-01" }]);

    expect(
      parseExaJson({
        results: [
          { title: "Exa", url: "https://exa.example/", text: "full text", publishedDate: "2026-01-02" },
          { title: "Exa highlight", url: "https://exa.example/2", highlights: ["highlight"] },
        ],
      }),
    ).toEqual([
      { title: "Exa", url: "https://exa.example/", snippet: "full text", published: "2026-01-02" },
      { title: "Exa highlight", url: "https://exa.example/2", snippet: "highlight" },
    ]);

    expect(
      parseTavilyJson({
        results: [{ title: "Tavily", url: "https://tavily.example/", content: "content", published_date: "2026-01-03" }],
      }),
    ).toEqual([{ title: "Tavily", url: "https://tavily.example/", snippet: "content", published: "2026-01-03" }]);

    expect(
      parseSerperJson({
        organic: [{ title: "Serper", link: "https://serper.example/", snippet: "snippet", date: "2026-01-04" }],
      }),
    ).toEqual([{ title: "Serper", url: "https://serper.example/", snippet: "snippet", published: "2026-01-04" }]);

    for (const parser of [parseBraveJson, parseExaJson, parseTavilyJson, parseSerperJson, parseGithubJson]) {
      expect(parser(null)).toEqual([]);
    }
  });

  it("detects bot challenges honestly and ignores normal result pages", () => {
    expect(detectSearchBotChallenge("", 202)).toBe(true);
    expect(detectSearchBotChallenge("normal page", 403)).toBe(true);
    expect(detectSearchBotChallenge("<html>Please verify you are human</html>", 200)).toBe(true);
    expect(detectSearchBotChallenge('<div class="anomaly-modal">challenge</div>', 200)).toBe(true);
    expect(detectSearchBotChallenge(ddgPage(2), 200)).toBe(false);
    expect(detectSearchBotChallenge("<html>Verify you are human <a class='result__a'>x</a></html>", 200)).toBe(false);
    expect(detectSearchBotChallenge("", 429)).toBe(false);
  });
});

describe("webSearch", () => {
  it("exposes ordered providers and sane defaults", () => {
    expect(SEARCH_PROVIDERS.map((p) => p.id)).toEqual([
      "brave",
      "exa",
      "tavily",
      "serper",
      "duckduckgo",
      "wikipedia",
      "github",
    ]);
    expect(DEFAULT_SEARCH_LIMIT).toBe(8);
    expect(MAX_SEARCH_LIMIT).toBe(20);
    expect(SEARCH_TIMEOUT_MS).toBe(8000);
  });

  it("rejects empty queries without touching the network", async () => {
    const fetchImpl = vi.fn();
    const res = await webSearch("   ", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(res).toMatchObject({ query: "   ", provider: "none", results: [], error: "empty_query", retryable: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("uses configured API-key providers first and never leaks keys in results", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toContain("api.search.brave.com/res/v1/web/search");
      expect(String(url)).toContain("q=hello%20world");
      expect(String(url)).toContain("count=2");
      expect((init?.headers as Record<string, string>)["X-Subscription-Token"]).toBe("top-secret-key");
      return jsonResponse({
        web: {
          results: [
            { title: "One", url: "https://one.example/", description: "first" },
            { title: "Two", url: "https://two.example/", description: "second" },
            { title: "Three", url: "https://three.example/", description: "third" },
          ],
        },
      });
    }) as unknown as typeof fetch;
    const res = await webSearch("hello world", { env: { BRAVE_API_KEY: "top-secret-key" }, limit: 2, fetchImpl });
    expect(res).toEqual({
      query: "hello world",
      provider: "brave",
      results: [
        { title: "One", url: "https://one.example/", snippet: "first" },
        { title: "Two", url: "https://two.example/", snippet: "second" },
      ],
    });
    expect(JSON.stringify(res)).not.toContain("top-secret-key");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("calls Exa with POST JSON when EXA_API_KEY is configured", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.exa.ai/search");
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("exa-key");
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ query: "news", numResults: 3 });
      return jsonResponse({ results: [{ title: "Exa hit", url: "https://exa.example/hit", text: "body" }] });
    }) as unknown as typeof fetch;
    const res = await webSearch("news", { env: { EXA_API_KEY: "exa-key" }, limit: 3, fetchImpl });
    expect(res).toMatchObject({ provider: "exa", results: [{ title: "Exa hit", url: "https://exa.example/hit", snippet: "body" }] });
  });

  it("falls back from a failing key provider to keyless DuckDuckGo", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      if (String(url).includes("api.search.brave.com")) return jsonResponse({ error: "down" }, 503);
      if (String(url).includes("html.duckduckgo.com")) return htmlResponse(ddgPage(2));
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const res = await webSearch("cats", { env: { BRAVE_API_KEY: "key" }, fetchImpl });
    expect(res).toEqual({
      query: "cats",
      provider: "duckduckgo",
      results: [
        { title: "Result 1", url: "https://example.com/1", snippet: "Snippet 1" },
        { title: "Result 2", url: "https://example.com/2", snippet: "Snippet 2" },
      ],
    });
    expect(urls[0]).toContain("api.search.brave.com");
    expect(urls[1]).toContain("html.duckduckgo.com/html/?q=cats");
  });

  it("continues past DuckDuckGo failures to Wikipedia and GitHub", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("html.duckduckgo.com")) return htmlResponse("<html>captcha</html>", 403);
      if (target.includes("en.wikipedia.org")) {
        return jsonResponse({}, 500);
      }
      if (target.includes("api.github.com")) {
        return jsonResponse({
          items: [{ full_name: "noodle/repo", html_url: "https://github.com/noodle/repo", description: "repo" }],
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const res = await webSearch("repo", { env: {}, fetchImpl });
    expect(res).toMatchObject({
      provider: "github",
      results: [{ title: "noodle/repo", url: "https://github.com/noodle/repo", snippet: "repo" }],
    });
  });

  it("stops at Wikipedia when it succeeds", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("html.duckduckgo.com")) return htmlResponse(ddgPage(0));
      if (target.includes("en.wikipedia.org")) {
        expect(target).toContain("srlimit=5");
        expect(target).toContain("srsearch=wiki%20search");
        return jsonResponse({
          query: { search: [{ title: "Wiki", snippet: "result" }] },
        });
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as unknown as typeof fetch;
    const res = await webSearch("wiki search", { env: {}, limit: 5, fetchImpl });
    expect(res).toEqual({
      query: "wiki search",
      provider: "wikipedia",
      results: [{ title: "Wiki", url: "https://en.wikipedia.org/wiki/Wiki", snippet: "result" }],
    });
  });

  it("bounds limits to 1..20 with a default of 8", async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(ddgPage(30))) as unknown as typeof fetch;
    const defaultRes = await webSearch("many", {
      env: {},
      fetchImpl,
      provider: "duckduckgo",
    });
    expect(defaultRes.results).toHaveLength(8);

    const maxRes = await webSearch("many", { env: {}, fetchImpl, provider: "duckduckgo", limit: 999 });
    expect(maxRes.results).toHaveLength(20);

    const minRes = await webSearch("many", { env: {}, fetchImpl, provider: "duckduckgo", limit: 0 });
    expect(minRes.results).toHaveLength(1);
  });

  it("returns honest DuckDuckGo bot challenge and rate-limit errors", async () => {
    const challengeFetch = vi.fn(async () => htmlResponse("<html>verify you are human</html>", 200)) as unknown as typeof fetch;
    expect(await webSearch("q", { env: {}, fetchImpl: challengeFetch, provider: "duckduckgo" })).toMatchObject({
      provider: "duckduckgo",
      results: [],
      error: "bot_challenge",
      retryable: false,
    });

    const forbiddenFetch = vi.fn(async () => htmlResponse("no", 403)) as unknown as typeof fetch;
    expect(await webSearch("q", { env: {}, fetchImpl: forbiddenFetch, provider: "duckduckgo" })).toMatchObject({
      error: "bot_challenge",
      status: 403,
      retryable: false,
    });

    const rateFetch = vi.fn(async () => htmlResponse("slow down", 429)) as unknown as typeof fetch;
    expect(await webSearch("q", { env: {}, fetchImpl: rateFetch, provider: "duckduckgo" })).toMatchObject({
      error: "rate_limited",
      status: 429,
      retryable: true,
    });
  });

  it("maps key-provider auth, rate-limit and http errors", async () => {
    const env = { BRAVE_API_KEY: "k" };
    const call = (status: number) =>
      webSearch("q", {
        env,
        provider: "brave",
        fetchImpl: (async () => jsonResponse({}, status)) as unknown as typeof fetch,
      });

    expect(await call(401)).toMatchObject({ provider: "brave", error: "auth_error", status: 401, retryable: false });
    expect(await call(403)).toMatchObject({ error: "auth_error", status: 403, retryable: false });
    expect(await call(429)).toMatchObject({ error: "rate_limited", status: 429, retryable: true });
    expect(await call(502)).toMatchObject({ error: "http_error", status: 502, retryable: true });
    expect(await call(404)).toMatchObject({ error: "http_error", status: 404, retryable: false });
  });

  it("returns no_results when all keyless providers return empty result sets", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch;
    const res = await webSearch("nothing", { env: {}, fetchImpl });
    expect(res).toMatchObject({ provider: "duckduckgo", results: [], error: "no_results", retryable: false });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("returns network_error on immediate transport failures", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    const res = await webSearch("q", { env: {}, fetchImpl, provider: "wikipedia" });
    expect(res).toMatchObject({ provider: "wikipedia", results: [], error: "network_error", retryable: true });
  });

  it("enforces the search timeout across providers", async () => {
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;
    const started = Date.now();
    const res = await webSearch("slow", { env: {}, fetchImpl, provider: "duckduckgo", timeoutMs: 25 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(res).toMatchObject({ provider: "duckduckgo", results: [], error: "timeout", retryable: true });
  });

  it("reports unknown forced providers without throwing", async () => {
    const fetchImpl = vi.fn();
    const res = await webSearch("q", {
      env: {},
      provider: "does-not-exist",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(res).toMatchObject({ provider: "none", results: [], error: "http_error", retryable: false });
    expect(res.message).toContain("does-not-exist");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
