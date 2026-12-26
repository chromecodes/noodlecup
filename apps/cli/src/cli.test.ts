import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { runCli } from "./index.js";

describe("noodlecup 3-primitive CLI", () => {
  it("refuses non-loopback server URLs", async () => {
    const res = await runCli(["layout", "status"], { serverUrl: "http://evil.example:4317" });
    expect(res.exitCode).toBe(1);
    expect(res.output).toContain("non-loopback");
  });

  it("exercises layout, agent, and pane commands against a loopback test server", async () => {
    const layout = { module: "chat", nav: "open", sub: "open" };
    const threads: Array<{ id: string; title: string; status: string }> = [];
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c.toString("utf8"); });
      req.on("end", () => {
        const json = (code: number, data: unknown) => {
          res.writeHead(code, { "content-type": "application/json" });
          res.end(JSON.stringify(data));
        };
        const url = req.url ?? "/";
        if (url === "/api/layout" && req.method === "GET") return json(200, layout);
        if (url === "/api/layout" && req.method === "POST") {
          const p = JSON.parse(body || "{}");
          if (p.module) layout.module = p.module;
          if (p.nav === "close") layout.nav = "close";
          return json(200, layout);
        }
        if (url === "/api/profiles") return json(200, [{ id: "prof-1" }]);
        if (url === "/api/threads" && req.method === "GET") return json(200, threads);
        if (url === "/api/threads" && req.method === "POST") {
          const p = JSON.parse(body || "{}");
          const t = { id: "thr-1", title: p.title, status: "idle" };
          threads.push(t);
          return json(201, t);
        }
        if (url === "/api/threads/thr-1/messages") return json(200, { ok: true });
        if (url === "/api/threads/thr-1") return json(200, threads[0]);
        if (url === "/api/terminals") return json(200, []);
        if (url === "/api/mesh/status" && req.method === "GET") {
          return json(200, { mode: "local_only", headscale: { installed: false } });
        }
        if (url.startsWith("/api/pr-watches") && req.method === "GET") {
          return json(200, [{ id: "prw-1", url, status: "watching" }]);
        }
        json(404, { error: "not found" });
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;
    const cfg = { serverUrl: `http://127.0.0.1:${port}` };

    try {
      const l1 = await runCli(["layout", "module", "settings"], cfg);
      expect(l1.exitCode).toBe(0);
      expect(JSON.parse(l1.output).module).toBe("settings");

      const l2 = await runCli(["layout", "nav", "close"], cfg);
      expect(l2.exitCode).toBe(0);
      expect(JSON.parse(l2.output).nav).toBe("close");

      const p1 = await runCli(["pane", "list"], cfg);
      expect(p1.exitCode).toBe(0);
      expect(JSON.parse(p1.output)).toEqual([]);

      const a1 = await runCli(["agent", "start", "hello world"], cfg);
      expect(a1.exitCode).toBe(0);
      expect(JSON.parse(a1.output)).toEqual({ threadId: "thr-1", dispatched: true });

      const a2 = await runCli(["agent", "wait", "thr-1"], cfg);
      expect(a2.exitCode).toBe(0);
      expect(JSON.parse(a2.output).status).toBe("idle");

      const m1 = await runCli(["mesh", "status"], cfg);
      expect(m1.exitCode).toBe(0);
      expect(JSON.parse(m1.output).mode).toBe("local_only");

      const pw1 = await runCli(["pr", "watches", "--thread", "thr-1", "--status", "watching"], cfg);
      expect(pw1.exitCode).toBe(0);
      expect(JSON.parse(pw1.output)[0].url).toBe("/api/pr-watches?threadId=thr-1&status=watching");
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
