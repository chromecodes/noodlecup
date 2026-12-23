import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "./app.js";
import { openDb, createRepositories } from "@noodlecup/db";

function makeStaticDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-static-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Noodlecup</title>");
  writeFileSync(join(dir, "assets", "app.js"), "console.log('hi')");
  writeFileSync(join(dir, "favicon.svg"), "<svg/>");
  return dir;
}

describe("staticDir serving", () => {
  it("serves built assets with SPA fallback and leaves API 404s alone", async () => {
    const home = mkdtempSync(join(tmpdir(), "nc-home-"));
    const staticDir = makeStaticDir();
    const db = openDb(join(home, "noodlecup.db"));
    const built = await buildApp({
      repos: createRepositories(db),
      noodlecupHome: home,
      staticDir,
    });
    try {
      const index = await built.app.inject({ method: "GET", url: "/" });
      expect(index.statusCode).toBe(200);
      expect(index.headers["content-type"]).toContain("text/html");
      expect(index.body).toContain("Noodlecup");

      const asset = await built.app.inject({ method: "GET", url: "/assets/app.js" });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers["content-type"]).toContain("text/javascript");
      expect(asset.body).toBe("console.log('hi')");

      const svg = await built.app.inject({ method: "GET", url: "/favicon.svg" });
      expect(svg.statusCode).toBe(200);
      expect(svg.headers["content-type"]).toContain("image/svg+xml");

      // Client-side route falls back to index.html.
      const route = await built.app.inject({ method: "GET", url: "/projects/abc/threads/123" });
      expect(route.statusCode).toBe(200);
      expect(route.body).toContain("Noodlecup");

      // Unknown API routes stay JSON 404s (never SPA HTML).
      const api404 = await built.app.inject({ method: "GET", url: "/api/does-not-exist" });
      expect(api404.statusCode).toBe(404);
      expect(api404.body).not.toContain("Noodlecup");

      // Traversal attempts never read outside staticDir.
      const traversal = await built.app.inject({ method: "GET", url: "/..%2f..%2fetc/passwd" });
      expect(traversal.body).not.toContain("root:");
      expect(traversal.statusCode === 200 || traversal.statusCode === 400 || traversal.statusCode === 404).toBe(true);
    } finally {
      await built.close();
      db.close();
      rmSync(home, { recursive: true, force: true });
      rmSync(staticDir, { recursive: true, force: true });
    }
  });
});
