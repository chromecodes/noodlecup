import { describe, expect, it } from "vitest";
import { normalizePreviewUrl, resolveInAppBrowserUrl } from "./browserUrl.js";

describe("normalizePreviewUrl — allowed schemes", () => {
  it("passes http and https URLs through", () => {
    expect(normalizePreviewUrl("https://example.com")).toMatchObject({ ok: true, url: "https://example.com/" });
    expect(normalizePreviewUrl("http://example.com/docs?a=1#b")).toMatchObject({ ok: true, url: "http://example.com/docs?a=1#b" });
  });

  it("is case-insensitive about the scheme", () => {
    expect(normalizePreviewUrl("HTTP://Example.COM")).toMatchObject({ ok: true });
  });

  it("is idempotent for already-normalized URLs", () => {
    const first = normalizePreviewUrl("https://x.dev");
    if (first.ok) expect(normalizePreviewUrl(first.url)).toMatchObject({ ok: true, url: first.url });
  });

  it("trims surrounding whitespace", () => {
    expect(normalizePreviewUrl("  https://example.com  ")).toMatchObject({ ok: true, url: "https://example.com/" });
  });
});

describe("normalizePreviewUrl — bare hosts get a safe scheme", () => {
  it("uses http for localhost and loopback", () => {
    expect(normalizePreviewUrl("localhost:3000")).toMatchObject({ ok: true, url: "http://localhost:3000/" });
    expect(normalizePreviewUrl("localhost:3000/app/x")).toMatchObject({ ok: true, url: "http://localhost:3000/app/x" });
    expect(normalizePreviewUrl("127.0.0.1:8080")).toMatchObject({ ok: true, url: "http://127.0.0.1:8080/" });
  });

  it("uses http for LAN IPv4 ranges", () => {
    expect(normalizePreviewUrl("192.168.1.50:5173")).toMatchObject({ ok: true, url: "http://192.168.1.50:5173/" });
    expect(normalizePreviewUrl("10.0.0.7")).toMatchObject({ ok: true, url: "http://10.0.0.7/" });
    expect(normalizePreviewUrl("172.16.4.4:9000")).toMatchObject({ ok: true, url: "http://172.16.4.4:9000/" });
  });

  it("uses https for everything else", () => {
    expect(normalizePreviewUrl("example.com")).toMatchObject({ ok: true, url: "https://example.com/" });
    expect(normalizePreviewUrl("example.com:8443/deep/path")).toMatchObject({ ok: true, url: "https://example.com:8443/deep/path" });
  });

  it("handles the reported bare-URL bug cases (shared with the server)", () => {
    expect(normalizePreviewUrl("google.com")).toMatchObject({ ok: true, url: "https://google.com/" });
    expect(normalizePreviewUrl("github.com/foo")).toMatchObject({ ok: true, url: "https://github.com/foo" });
    expect(normalizePreviewUrl("localhost:3000")).toMatchObject({ ok: true, url: "http://localhost:3000/" });
    const js = normalizePreviewUrl("javascript:alert(1)");
    expect(js.ok).toBe(false);
  });

  it("keeps IPv6 literals intact", () => {
    expect(normalizePreviewUrl("[::1]:3000")).toMatchObject({ ok: true, url: "http://[::1]:3000/" });
  });
});

describe("normalizePreviewUrl — rejections", () => {
  it("rejects dangerous and non-preview schemes", () => {
    for (const raw of [
      "javascript:alert(document.cookie)",
      "javascript:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ws://localhost:3000",
      "ftp://example.com",
      "chrome://settings",
    ]) {
      const res = normalizePreviewUrl(raw);
      expect(res.ok, raw).toBe(false);
      if (!res.ok) expect(res.error.length).toBeGreaterThan(0);
    }
  });

  it("rejects empty and control-character input", () => {
    expect(normalizePreviewUrl("").ok).toBe(false);
    expect(normalizePreviewUrl("   ").ok).toBe(false);
    expect(normalizePreviewUrl("https://exa\u0000mple.com").ok).toBe(false);
    expect(normalizePreviewUrl("https://exa\nmple.com").ok).toBe(false);
  });

  it("rejects malformed URLs", () => {
    expect(normalizePreviewUrl("https://")).toMatchObject({ ok: false });
    expect(normalizePreviewUrl("http://[")).toMatchObject({ ok: false });
    expect(normalizePreviewUrl("https://host:port/x")).toMatchObject({ ok: false });
  });
});

describe("resolveInAppBrowserUrl", () => {
  it("normalizes http, https, and protocol-relative links", () => {
    expect(resolveInAppBrowserUrl("https://example.com/path?a=1#top")).toBe("https://example.com/path?a=1#top");
    expect(resolveInAppBrowserUrl("http://localhost:5173/dashboard")).toBe("http://localhost:5173/dashboard");
    expect(resolveInAppBrowserUrl("//docs.example.com/guide")).toBe("https://docs.example.com/guide");
    expect(resolveInAppBrowserUrl("  HTTPS://Example.COM  ")).toBe("https://example.com/");
  });

  it("returns null for non-web, relative, unsafe, or invalid hrefs", () => {
    for (const raw of [
      undefined,
      "",
      "   ",
      "#heading",
      "/relative/path",
      "src/app.ts",
      "mailto:dev@example.com",
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///tmp/a.txt",
      "noodlecup-file://open?path=a",
      "https://exa\nmple.com",
      "https://",
    ]) {
      expect(resolveInAppBrowserUrl(raw), String(raw)).toBeNull();
    }
  });
});
