import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  executeSafeHttpRequest,
  MAX_PICK_PATHS,
  pickJsonFields,
} from "./http-request.js";
import type { SecretStore } from "../secrets/store.js";

const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

function memorySecretStore(initial: Record<string, string>): SecretStore {
  const map = new Map(Object.entries(initial));
  return {
    get: async (ref) => map.get(ref) ?? null,
    set: async (ref, value) => { map.set(ref, value); },
    delete: async (ref) => { map.delete(ref); },
    backend: () => "encrypted-file",
  };
}

describe("pickJsonFields", () => {
  it("projects dot paths, numeric indices, and [] array mappings compactly", () => {
    const payload = {
      tag_name: "v1.4.0",
      draft: false,
      author: { login: "octocat", id: 42 },
      nested: [{ id: "first", extra: "drop" }, { id: "second" }],
      assets: [
        { name: "app.AppImage", browser_download_url: "https://example.com/app", size: 123, state: "uploaded" },
        { name: "app.sha256", browser_download_url: "https://example.com/sha", size: 64, state: "uploaded" },
      ],
      huge_body: "x".repeat(500),
    };

    const result = pickJsonFields(payload, [
      "tag_name",
      "author.login",
      "nested.0.id",
      "assets[].name",
      "assets[].browser_download_url",
      "assets[].size",
      "missing.key",
    ]);

    expect(result).toEqual({
      tag_name: "v1.4.0",
      author: { login: "octocat" },
      nested: { 0: { id: "first" } },
      assets: [
        { name: "app.AppImage", browser_download_url: "https://example.com/app", size: 123 },
        { name: "app.sha256", browser_download_url: "https://example.com/sha", size: 64 },
      ],
    });
  });

  it("omits missing keys honestly and never fabricates null/undefined", () => {
    const out = pickJsonFields({ a: 1, b: { c: 2 } }, ["nope", "b.missing", "a"]);
    expect(out).toEqual({ a: 1 });
    expect("nope" in (out as Record<string, unknown>)).toBe(false);
    expect("b" in (out as Record<string, unknown>)).toBe(false);
  });

  it("guards against prototype-pollution keys and caps path count at MAX_PICK_PATHS", () => {
    const poison = { ok: true, nested: { safe: "yes" } };
    const out = pickJsonFields(poison, [
      "__proto__.polluted",
      "constructor.prototype.evil",
      "prototype.x",
      "nested.__proto__.y",
      "ok",
      "nested.safe",
    ]) as Record<string, unknown>;
    expect(out).toEqual({ ok: true, nested: { safe: "yes" } });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const wide: Record<string, number> = {};
    const manyPaths: string[] = [];
    for (let i = 0; i < MAX_PICK_PATHS + 5; i++) {
      wide[`k${i}`] = i;
      manyPaths.push(`k${i}`);
    }
    const capped = pickJsonFields(wide, manyPaths) as Record<string, unknown>;
    expect(Object.keys(capped)).toHaveLength(MAX_PICK_PATHS);
  });
});

describe("executeSafeHttpRequest pick & maxBodyChars", () => {
  it("parses JSON before truncating, projects compactly, redacts secrets, and clamps maxBodyChars", async () => {
    const secret = "tok_super_secret_12345";
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          {
            padding: "p".repeat(12_000),
            tag_name: `v2.0.0-${secret}`,
            assets: [{ name: "noodlecup.AppImage", size: 99 }],
          },
          null,
          2,
        ),
      );
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;

    const picked = await executeSafeHttpRequest({
      url: `http://127.0.0.1:${port}/release`,
      headerSecretRefs: { authorization: "secret:api" },
      secretStore: memorySecretStore({ "secret:api": secret }),
      pick: ["tag_name", "assets[].name", "assets[].size"],
    });
    expect(picked.picked).toBe(true);
    expect(picked.pickError).toBeUndefined();
    expect(picked.truncated).toBe(false);
    expect(picked.body).not.toContain(secret);
    expect(picked.body).toContain("[redacted]");
    expect(JSON.parse(picked.body)).toEqual({
      tag_name: "v2.0.0-[redacted]",
      assets: [{ name: "noodlecup.AppImage", size: 99 }],
    });

    const clamped = await executeSafeHttpRequest({
      url: `http://127.0.0.1:${port}/release`,
      maxOutputChars: 50, // clamped to floor 200
    });
    expect(clamped.body.length).toBe(200);
    expect(clamped.truncated).toBe(true);
  });

  it("falls back to redacted raw body with picked: false on invalid JSON", async () => {
    const secret = "inline-secret-value-xyz";
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`not json at all: ${secret}`);
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;

    const res = await executeSafeHttpRequest({
      url: `http://127.0.0.1:${port}/text`,
      headerSecretRefs: { "x-token": "secret:tok" },
      secretStore: memorySecretStore({ "secret:tok": secret }),
      pick: ["tag_name"],
    });
    expect(res.picked).toBe(false);
    expect(res.pickError).toBe("response body is not valid JSON");
    expect(res.body).not.toContain(secret);
    expect(res.body).toContain("[redacted]");
  });
});
