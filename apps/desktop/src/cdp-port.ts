import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface DevToolsActivePort {
  port: number;
  wsPath: string;
  /** Loopback HTTP CDP endpoint (`http://127.0.0.1:<port>`). */
  httpUrl: string;
}

/**
 * Parse Chromium's `DevToolsActivePort` file. Format:
 *   line 1: port (integer 1..65535)
 *   line 2: browser websocket path (starts with `/devtools/...`)
 * Returns null for malformed/out-of-range content.
 */
export function parseDevToolsActivePort(content: string): DevToolsActivePort | null {
  const lines = content.split(/\r?\n/).map((line) => line.trim());
  const portText = lines[0] ?? "";
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const wsPath = lines[1] ?? "";
  if (!wsPath.startsWith("/")) return null;
  return { port, wsPath, httpUrl: `http://127.0.0.1:${port}` };
}

export async function readDevToolsActivePort(userDataDir: string): Promise<DevToolsActivePort | null> {
  try {
    const content = await readFile(join(userDataDir, "DevToolsActivePort"), "utf8");
    return parseDevToolsActivePort(content);
  } catch {
    return null;
  }
}

export interface WaitForCdpOptions {
  timeoutMs?: number;
  pollMs?: number;
}

/** Poll `DevToolsActivePort` until Electron writes the loopback CDP port. */
export async function waitForDevToolsActivePort(
  userDataDir: string,
  opts: WaitForCdpOptions = {},
): Promise<DevToolsActivePort | null> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const pollMs = opts.pollMs ?? 50;
  const start = Date.now();
  for (;;) {
    const parsed = await readDevToolsActivePort(userDataDir);
    if (parsed) return parsed;
    if (Date.now() - start >= timeoutMs) return null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, pollMs);
      timer.unref?.();
    });
  }
}
