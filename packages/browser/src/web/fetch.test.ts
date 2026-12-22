import { describe, expect, it, vi } from "vitest";
import {
  FETCH_TIMEOUT_MS,
  MAX_FETCH_BYTES,
  MAX_FETCH_REDIRECTS,
  WebFetchError,
  webFetch,
} from "./fetch.js";

function htmlResponse(html: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

describe("webFetch", () => {
  it("exports documented caps", () => {
    expect(MAX_FETCH_BYTES).toBe(256 * 1024);
    expect(FETCH_TIMEOUT_MS).toBe(10_000);
    expect(MAX_FETCH_REDIRECTS).toBe(5);
  });

  it("rejects disallowed schemes, SSRF targets and domains with typed errors", async () => {
    const fetchImpl = vi.fn();
    const calls: Array<[string, string]> = [
      ["file:///etc/passwd", "blocked_scheme"],
      ["javascript:alert(1)", "blocked_scheme"],
      ["http://127.0.0.1:8080/", "blocked_loopback"],
      ["http://localhost/", "blocked_loopback"],
      ["http://10.0.0.5/", "blocked_private"],
      ["http://[fd00::1]/", "blocked_private"],
      ["http://169.254.169.254/latest/meta-data/", "blocked_ssrf"],
      ["http://metadata.google.internal/", "blocked_ssrf"],
      ["not a url", "invalid_url"],
    ];
    for (const [url, code] of calls) {
      await expect(
        webFetch(url, { fetchImpl: fetchImpl as unknown as typeof fetch }),
      ).rejects.toMatchObject({ name: "WebFetchError", code });
    }
    await expect(
      webFetch("https://blocked.example/x", {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        policy: { allowedDomains: ["example.com"], deniedDomains: ["blocked.example"] },
      }),
    ).rejects.toMatchObject({ name: "WebFetchError", code: "blocked_domain" });
    await expect(
      webFetch("https://blocked.example/x", {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        policy: { deniedDomains: ["blocked.example"] },
      }),
    ).rejects.toBeInstanceOf(WebFetchError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("allows loopback only when explicitly opted in", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200, headers: { "content-type": "text/plain" } })) as unknown as typeof fetch;
    const result = await webFetch("http://127.0.0.1:3000/dev", {
      fetchImpl,
      policy: { allowLoopback: true },
    });
    expect(result.status).toBe(200);
    expect(result.text).toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("converts HTML to clean markdown, strips script/style/nav/footer and extracts title", async () => {
    const html = `<!doctype html>
      <html>
        <head><title>  Example &amp; Co  </title><style>.x{color:red}</style></head>
        <body>
          <nav>Navigation noise</nav>
          <main>
            <h1>Welcome</h1>
            <script>window.secret = "should not appear";</script>
            <p>Hello <strong>world</strong> and <a href="https://example.com/more">link</a>.</p>
            <ul><li>One</li><li>Two</li></ul>
            <pre>const x = 1;</pre>
            <aside>Aside noise</aside>
          </main>
          <footer>Footer noise</footer>
        </body>
      </html>`;
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return htmlResponse(html);
    }) as unknown as typeof fetch;

    const result = await webFetch("https://example.com/page", {
      fetchImpl,
      headers: { "X-Custom": "1" },
    });
    expect(result).toMatchObject({
      url: "https://example.com/page",
      finalUrl: "https://example.com/page",
      status: 200,
      title: "Example & Co",
      truncated: false,
    });
    expect(result.contentType).toBe("text/html; charset=utf-8");
    expect(result.text).toContain("# Welcome");
    expect(result.text).toContain("Hello world and [link](https://example.com/more).");
    expect(result.text).toContain("- One");
    expect(result.text).toContain("- Two");
    expect(result.text).toContain("```\nconst x = 1;\n```");
    expect(result.text).not.toContain("Navigation noise");
    expect(result.text).not.toContain("Footer noise");
    expect(result.text).not.toContain("Aside noise");
    expect(result.text).not.toContain("should not appear");
    expect(result.text).not.toContain("color:red");

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://example.com/page");
    expect(seen[0]!.init.method).toBe("GET");
    expect(seen[0]!.init.redirect).toBe("manual");
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
    const headers = seen[0]!.init.headers as Record<string, string>;
    expect(headers["X-Custom"]).toBe("1");
    expect(headers["User-Agent"]).toBe("NoodlecupBrowser/0.1");
    expect(headers.Accept).toContain("text/html");
  });

  it("still transforms HTML when the server omits content-type", async () => {
    const html = "<!doctype html><html><head><title>Sniffed</title></head><body><h1>Hi</h1></body></html>";
    const bytes = new TextEncoder().encode(html);
    const fakeResponse = {
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => bytes.buffer,
    } as unknown as Response;
    const result = await webFetch("https://example.com/sniff", {
      fetchImpl: (async () => fakeResponse) as unknown as typeof fetch,
    });
    expect(result.title).toBe("Sniffed");
    expect(result.text).toContain("# Hi");
    expect(result.contentType).toBe("application/octet-stream");
  });

  it("returns plain text, JSON and binary content cleanly", async () => {
    const plain = await webFetch("https://example.com/plain", {
      fetchImpl: (async () =>
        new Response("  hello   world \r\n\r\n\r\n second\tline ", {
          status: 200,
          headers: { "content-type": "text/plain" },
        })) as unknown as typeof fetch,
    });
    expect(plain).toMatchObject({ status: 200, title: "", text: "hello world\n\nsecond line", truncated: false });

    const json = await webFetch("https://example.com/data", {
      fetchImpl: (async () =>
        new Response('{"a":1}\n', { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch,
    });
    expect(json).toMatchObject({ status: 200, title: "", text: '{"a":1}' });

    const binary = await webFetch("https://example.com/image", {
      fetchImpl: (async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } })) as unknown as typeof fetch,
    });
    expect(binary).toMatchObject({ status: 200, title: "", text: "" });
  });

  it("decodes the declared charset", async () => {
    const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    const result = await webFetch("https://example.com/latin", {
      fetchImpl: (async () =>
        new Response(bytes, { status: 200, headers: { "content-type": "text/plain; charset=iso-8859-1" } })) as unknown as typeof fetch,
    });
    expect(result.text).toBe("café");
  });

  it("returns exact HTTP statuses for 403/404/429 instead of throwing", async () => {
    for (const status of [403, 404, 429, 500]) {
      const fetchImpl = vi.fn(async () =>
        new Response(`status ${status}`, {
          status,
          headers: { "content-type": "text/plain" },
        }),
      ) as unknown as typeof fetch;
      const result = await webFetch("https://example.com/status", { fetchImpl });
      expect(result.status).toBe(status);
      expect(result.text).toBe(`status ${status}`);
      expect(result.truncated).toBe(false);
    }
  });

  it("follows safe redirects and reports the final URL", async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      seen.push(target);
      if (target === "https://example.com/start") {
        return new Response(null, { status: 301, headers: { location: "/middle" } });
      }
      if (target === "https://example.com/middle") {
        return new Response(null, { status: 302, headers: { location: "https://other.example/final" } });
      }
      if (target === "https://other.example/final") {
        return htmlResponse("<html><title>Done</title><body><p>Landed</p></body></html>");
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await webFetch("https://example.com/start", {
      fetchImpl,
      policy: { allowedDomains: ["example.com", "other.example"] },
    });
    expect(seen).toEqual([
      "https://example.com/start",
      "https://example.com/middle",
      "https://other.example/final",
    ]);
    expect(result).toMatchObject({
      url: "https://example.com/start",
      finalUrl: "https://other.example/final",
      status: 200,
      title: "Done",
    });
    expect(result.text).toContain("Landed");
  });

  it("blocks redirects to forbidden schemes/hosts and invalid targets", async () => {
    const to = (location: string, status = 302) =>
      (async () => new Response(null, { status, headers: { location } })) as unknown as typeof fetch;

    await expect(webFetch("https://example.com/a", { fetchImpl: to("http://127.0.0.1/internal") })).rejects.toMatchObject({
      code: "blocked_loopback",
    });
    await expect(webFetch("https://example.com/a", { fetchImpl: to("file:///etc/passwd") })).rejects.toMatchObject({
      code: "blocked_scheme",
    });
    await expect(webFetch("https://example.com/a", { fetchImpl: to("http://169.254.169.254/") })).rejects.toMatchObject({
      code: "blocked_ssrf",
    });
    await expect(webFetch("https://example.com/a", { fetchImpl: to("http://[::1") })).rejects.toMatchObject({
      code: "invalid_redirect",
    });
  });

  it("enforces the redirect limit", async () => {
    let count = 0;
    const fetchImpl = vi.fn(async () => {
      count += 1;
      return new Response(null, { status: 302, headers: { location: `/step-${count}` } });
    }) as unknown as typeof fetch;
    await expect(webFetch("https://example.com/loop", { fetchImpl, maxRedirects: 2 })).rejects.toMatchObject({
      code: "too_many_redirects",
    });
    expect(count).toBe(3);
  });

  it("caps response bodies at maxBytes and reports truncation", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("a".repeat(10)));
        controller.enqueue(encoder.encode("b".repeat(10)));
        controller.close();
      },
    });
    const result = await webFetch("https://example.com/stream", {
      maxBytes: 15,
      fetchImpl: (async () =>
        new Response(stream, { status: 200, headers: { "content-type": "text/plain" } })) as unknown as typeof fetch,
    });
    expect(result.text).toBe("aaaaaaaaaabbbbb");
    expect(result.truncated).toBe(true);
  });

  it("marks truncation from content-length even for short bodies", async () => {
    const result = await webFetch("https://example.com/declared", {
      maxBytes: 10,
      fetchImpl: (async () =>
        new Response("short", {
          status: 200,
          headers: { "content-type": "text/plain", "content-length": "1000" },
        })) as unknown as typeof fetch,
    });
    expect(result.text).toBe("short");
    expect(result.truncated).toBe(true);
  });

  it("hard-caps maxBytes at 256 KB", async () => {
    const body = "x".repeat(MAX_FETCH_BYTES + 50_000);
    const result = await webFetch("https://example.com/huge", {
      maxBytes: 10_000_000,
      fetchImpl: (async () =>
        new Response(body, { status: 200, headers: { "content-type": "text/plain" } })) as unknown as typeof fetch,
    });
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBe(MAX_FETCH_BYTES);
  });

  it("wraps transport failures and timeouts in WebFetchError", async () => {
    const networkFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(webFetch("https://example.com/down", { fetchImpl: networkFetch })).rejects.toMatchObject({
      name: "WebFetchError",
      code: "network_error",
    });

    const slowFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;
    const started = Date.now();
    await expect(
      webFetch("https://example.com/slow", { fetchImpl: slowFetch, timeoutMs: 25 }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("respects an external abort signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) reject(new Error("aborted"));
          else init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;
    await expect(
      webFetch("https://example.com/abort", { fetchImpl, signal: controller.signal }),
    ).rejects.toMatchObject({ code: "network_error" });
  });

  it("skips bodies for redirect responses without location", async () => {
    const result = await webFetch("https://example.com/weird", {
      fetchImpl: (async () =>
        new Response("redirect without location", {
          status: 302,
          headers: { "content-type": "text/plain" },
        })) as unknown as typeof fetch,
    });
    expect(result.status).toBe(302);
    expect(result.text).toBe("redirect without location");
  });
});
