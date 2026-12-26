#!/usr/bin/env node
/**
 * 3-primitive scriptable local CLI (`layout` / `pane` / `agent`) talking to
 * the running Noodlecup server over loopback HTTP (Phase T3 blueprint §2.3).
 */
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export interface CliConfig {
  serverUrl: string;
  fetchFn?: typeof fetch;
}

export interface CliResult {
  exitCode: number;
  output: string;
}

function defaultServerUrl(): string {
  const port = process.env.NOODLECUP_PORT ?? "4317";
  return (process.env.NOODLECUP_SERVER_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, "");
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

async function apiJson(
  cfg: CliConfig,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  if (!isLoopbackUrl(cfg.serverUrl)) {
    throw new Error(`Refusing non-loopback server URL: ${cfg.serverUrl}`);
  }
  const f = cfg.fetchFn ?? fetch;
  const res = await f(`${cfg.serverUrl}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} failed (${res.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

export async function runCli(argv: string[], cfg: CliConfig = { serverUrl: defaultServerUrl() }): Promise<CliResult> {
  const [group, sub, arg1, ...rest] = argv;
  if (!group || group === "--help" || group === "-h") {
    return {
      exitCode: 0,
      output: [
        "noodlecup — 3-primitive local CLI",
        "  layout status | module <id> | nav <open|close|toggle> | sub <open|close|toggle>",
        "  pane list | open | send <id> <text> | read <id> | close <id>",
        "  agent list | start <prompt> [--profile <id>] [--project <id>] | tell <id> <text> | status <id> | wait <id> | logs <id>",
        "  mesh status",
        "  pr watches [--thread <id>] [--status <watching|completed|paused>]",
      ].join("\n"),
    };
  }

  try {
    if (group === "layout") {
      if (!sub || sub === "status") {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", "/api/layout"), null, 2) };
      }
      if (sub === "module" && arg1) {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "POST", "/api/layout", { module: arg1 }), null, 2) };
      }
      if ((sub === "nav" || sub === "sub") && (arg1 === "open" || arg1 === "close" || arg1 === "toggle")) {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "POST", "/api/layout", { [sub]: arg1 }), null, 2) };
      }
      return { exitCode: 2, output: "Usage: noodlecup layout status | module <id> | nav <open|close|toggle> | sub <open|close|toggle>" };
    }

    if (group === "pane") {
      if (!sub || sub === "list") {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", "/api/terminals"), null, 2) };
      }
      if (sub === "open") {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "POST", "/api/terminals", {}), null, 2) };
      }
      if (sub === "send" && arg1) {
        const data = [arg1, ...rest].slice(1).join(" ");
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "POST", `/api/terminals/${encodeURIComponent(arg1)}/input`, { data }), null, 2) };
      }
      if (sub === "read" && arg1) {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", `/api/terminals/${encodeURIComponent(arg1)}`), null, 2) };
      }
      if (sub === "close" && arg1) {
        await apiJson(cfg, "DELETE", `/api/terminals/${encodeURIComponent(arg1)}`);
        return { exitCode: 0, output: JSON.stringify({ ok: true, closed: arg1 }) };
      }
      return { exitCode: 2, output: "Usage: noodlecup pane list | open | send <id> <text> | read <id> | close <id>" };
    }

    if (group === "agent") {
      if (!sub || sub === "list") {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", "/api/threads"), null, 2) };
      }
      if (sub === "start") {
        const tokens = [arg1, ...rest].filter((t): t is string => typeof t === "string");
        let profileId: string | undefined;
        let projectId: string | null = null;
        const promptParts: string[] = [];
        for (let i = 0; i < tokens.length; i++) {
          if (tokens[i] === "--profile" && tokens[i + 1]) { profileId = tokens[++i]; continue; }
          if (tokens[i] === "--project" && tokens[i + 1]) { projectId = tokens[++i]!; continue; }
          promptParts.push(tokens[i]!);
        }
        const prompt = promptParts.join(" ").trim();
        if (!prompt) return { exitCode: 2, output: "Usage: noodlecup agent start <prompt> [--profile <id>] [--project <id>]" };
        if (!profileId) {
          const profiles = (await apiJson(cfg, "GET", "/api/profiles")) as Array<{ id: string }>;
          profileId = profiles[0]?.id;
        }
        if (!profileId) return { exitCode: 1, output: "No provider profile available" };
        const thread = (await apiJson(cfg, "POST", "/api/threads", {
          profileId,
          projectId,
          title: prompt.slice(0, 80),
        })) as { id: string };
        await apiJson(cfg, "POST", `/api/threads/${encodeURIComponent(thread.id)}/messages`, { text: prompt });
        return { exitCode: 0, output: JSON.stringify({ threadId: thread.id, dispatched: true }, null, 2) };
      }
      if (sub === "tell" && arg1) {
        const text = rest.join(" ").trim();
        if (!text) return { exitCode: 2, output: "Usage: noodlecup agent tell <id> <text>" };
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "POST", `/api/threads/${encodeURIComponent(arg1)}/messages`, { text }), null, 2) };
      }
      if (sub === "status" && arg1) {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", `/api/threads/${encodeURIComponent(arg1)}`), null, 2) };
      }
      if (sub === "wait" && arg1) {
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          const thr = (await apiJson(cfg, "GET", `/api/threads/${encodeURIComponent(arg1)}`)) as { status: string };
          if (thr.status !== "running") return { exitCode: 0, output: JSON.stringify(thr, null, 2) };
          await new Promise((r) => setTimeout(r, 250));
        }
        return { exitCode: 1, output: `Timed out waiting for thread ${arg1}` };
      }
      if (sub === "logs" && arg1) {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", `/api/threads/${encodeURIComponent(arg1)}/events?afterSeq=0`), null, 2) };
      }
      return { exitCode: 2, output: "Usage: noodlecup agent list | start <prompt> | tell <id> <text> | status <id> | wait <id> | logs <id>" };
    }

    if (group === "mesh") {
      if (!sub || sub === "status") {
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", "/api/mesh/status"), null, 2) };
      }
      return { exitCode: 2, output: "Usage: noodlecup mesh status" };
    }

    if (group === "pr") {
      if (!sub || sub === "watches") {
        const tokens = [arg1, ...rest].filter((t): t is string => typeof t === "string");
        const params = new URLSearchParams();
        for (let i = 0; i < tokens.length; i++) {
          if (tokens[i] === "--thread" && tokens[i + 1]) { params.set("threadId", tokens[++i]!); continue; }
          if (tokens[i] === "--status" && tokens[i + 1]) { params.set("status", tokens[++i]!); continue; }
        }
        const qs = params.toString();
        const path = qs ? `/api/pr-watches?${qs}` : "/api/pr-watches";
        return { exitCode: 0, output: JSON.stringify(await apiJson(cfg, "GET", path), null, 2) };
      }
      return { exitCode: 2, output: "Usage: noodlecup pr watches [--thread <id>] [--status <watching|completed|paused>]" };
    }

    return { exitCode: 2, output: `Unknown command group: ${group}` };
  } catch (e) {
    return { exitCode: 1, output: e instanceof Error ? e.message : String(e) };
  }
}

const entry = process.argv[1] ? resolve(process.argv[1]) : "";
if (entry && entry === fileURLToPath(import.meta.url)) {
  void runCli(process.argv.slice(2)).then((res) => {
    const stream = res.exitCode === 0 ? process.stdout : process.stderr;
    stream.write(`${res.output}\n`);
    process.exitCode = res.exitCode;
  });
}
