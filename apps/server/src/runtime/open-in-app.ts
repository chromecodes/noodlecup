import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import type { OpenInAppInput } from "@noodlecup/domain";

export type OpenInApp = OpenInAppInput["app"];

export type OpenInAppResult =
  | { ok: true; app: OpenInApp }
  | { ok: false; statusCode: 404 | 400 | 501; error: string };

/**
 * Data-driven launcher table (open-in-app blueprint §2). `files` resolves
 * per-platform: `xdg-open` on Linux, `open` on macOS, `explorer` on Windows.
 */
export const APP_COMMANDS: Readonly<Record<OpenInApp, string[]>> = {
  vscode: ["code"],
  cursor: ["cursor"],
  zed: ["zed"],
  files: platform() === "win32" ? ["explorer"] : platform() === "darwin" ? ["open"] : ["xdg-open"],
};

/**
 * Whether a launcher binary is on PATH. `which`/`where` runs with a fixed
 * argument list — never a shell — so the command string can't be injected.
 */
export function isCommandAvailable(command: string): boolean {
  const probe = platform() === "win32" ? "where" : "which";
  try {
    const res = spawnSync(probe, [command], { stdio: "ignore", windowsHide: true });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Launch an external app (VS Code, Cursor, Zed, or the OS file manager) on a
 * directory. Validates the directory exists, never uses a shell, and spawns
 * detached with `stdio: "ignore"` so the child outlives the request.
 */
export function openProjectInApp(rootPath: string, app: OpenInApp): OpenInAppResult {
  if (!rootPath || !existsSync(rootPath)) {
    return { ok: false, statusCode: 404, error: "project root not found" };
  }
  const command = APP_COMMANDS[app]?.[0];
  if (!command) {
    return { ok: false, statusCode: 400, error: `unknown app: ${String(app)}` };
  }
  if (!isCommandAvailable(command)) {
    return { ok: false, statusCode: 501, error: `${command} is not installed or not on PATH` };
  }
  try {
    // Async fire-and-forget: `detached` + `unref` lets the editor outlive the
    // request (spawnSync would block until it exits). Availability was
    // pre-checked above; a lost race surfaces as an async error event, not a
    // crash — swallow it so the unhandled 'error' event can never kill the
    // server process.
    const child = spawn(command, [rootPath], {
      cwd: rootPath,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => { /* detached launcher; availability pre-checked */ });
    child.unref();
  } catch (e) {
    return { ok: false, statusCode: 501, error: `failed to launch ${command}: ${String(e)}` };
  }
  return { ok: true, app };
}