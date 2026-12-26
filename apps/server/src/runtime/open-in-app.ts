import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { resolve, sep } from "node:path";
import type { OpenInAppInput } from "@noodlecup/domain";

export type OpenInApp = OpenInAppInput["app"];

export type OpenInAppResult =
  | { ok: true; app: OpenInApp }
  | { ok: false; statusCode: 400 | 404 | 501; error: string };

export interface OpenInAppTarget {
  path?: string;
  line?: number;
  column?: number;
}

export type BuildOpenInResult =
  | { ok: true; app: OpenInApp; command: string; args: string[]; cwd: string }
  | { ok: false; statusCode: 400 | 404; error: string };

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

/** Resolve an optional project-relative file target inside `rootPath`. */
function resolveTargetPath(rootPath: string, relPath: string | undefined): { ok: true; path: string } | { ok: false; statusCode: 400 | 404; error: string } {
  const rootAbs = resolve(rootPath);
  if (relPath === undefined || relPath.length === 0) return { ok: true, path: rootAbs };
  if (relPath.includes("\u0000")) {
    return { ok: false, statusCode: 400, error: "invalid file path" };
  }
  const target = resolve(rootAbs, relPath);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    return { ok: false, statusCode: 400, error: "path escapes project root" };
  }
  if (!existsSync(target)) {
    return { ok: false, statusCode: 404, error: "target file not found" };
  }
  return { ok: true, path: target };
}

/**
 * Build the exact argv to open `rootPath` (+ optional `path`/`line`/`column`)
 * in an external editor. Pure: validates containment/existence, never spawns,
 * never uses a shell. VS Code/Cursor get `-g file:line:col`; Zed gets
 * `file:line:col` as a positional argument.
 */
export function buildOpenInInvocation(
  rootPath: string,
  app: OpenInApp,
  target: OpenInAppTarget = {},
): BuildOpenInResult {
  if (!rootPath || !existsSync(rootPath)) {
    return { ok: false, statusCode: 404, error: "project root not found" };
  }
  const command = APP_COMMANDS[app]?.[0];
  if (!command) {
    return { ok: false, statusCode: 400, error: `unknown app: ${String(app)}` };
  }
  const resolved = resolveTargetPath(rootPath, target.path);
  if (!resolved.ok) return resolved;
  const cwd = resolve(rootPath);
  const line = typeof target.line === "number" && Number.isInteger(target.line) && target.line >= 1 ? target.line : null;
  const column =
    typeof target.column === "number" && Number.isInteger(target.column) && target.column >= 1
      ? target.column
      : null;
  const hasFile = target.path !== undefined && target.path.length > 0;
  const location = hasFile
    ? line !== null
      ? `${resolved.path}:${line}:${column ?? 1}`
      : resolved.path
    : null;

  if (app === "vscode" || app === "cursor") {
    return {
      ok: true,
      app,
      command,
      args: location !== null ? ["-g", location] : [cwd],
      cwd,
    };
  }
  if (app === "zed") {
    return {
      ok: true,
      app,
      command,
      args: location !== null ? [location] : [cwd],
      cwd,
    };
  }
  // OS file manager always opens the project root.
  return { ok: true, app, command, args: [cwd], cwd };
}

export interface OpenProjectInAppOptions {
  /** Injectable availability probe (tests never require real editor binaries). */
  isAvailable?: (command: string) => boolean;
  /** Injectable detached spawner (tests assert exact argv, never launch). */
  spawnDetached?: (command: string, args: string[], opts: { cwd: string; detached: true; stdio: "ignore"; windowsHide: true }) => void;
}

/**
 * Launch an external app (VS Code / Cursor / Zed / OS file manager) on a
 * directory or file:line target. Validates containment/existence, never uses a
 * shell, and spawns detached with `stdio: "ignore"` so the child outlives the
 * request.
 */
export function openProjectInApp(
  rootPath: string,
  app: OpenInApp,
  target: OpenInAppTarget = {},
  opts: OpenProjectInAppOptions = {},
): OpenInAppResult {
  const built = buildOpenInInvocation(rootPath, app, target);
  if (!built.ok) return built;
  const available = opts.isAvailable ?? isCommandAvailable;
  if (!available(built.command)) {
    return { ok: false, statusCode: 501, error: `${built.command} is not installed or not on PATH` };
  }
  try {
    if (opts.spawnDetached) {
      opts.spawnDetached(built.command, built.args, {
        cwd: built.cwd,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      // Async fire-and-forget: `detached` + `unref` lets the editor outlive the
      // request (spawnSync would block until it exits). Availability was
      // pre-checked above; a lost race surfaces as an async error event, not a
      // crash — swallow it so the unhandled 'error' event can never kill the
      // server process.
      const child = spawn(built.command, built.args, {
        cwd: built.cwd,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.on("error", () => { /* detached launcher; availability pre-checked */ });
      child.unref();
    }
  } catch (e) {
    return { ok: false, statusCode: 501, error: `failed to launch ${built.command}: ${String(e)}` };
  }
  return { ok: true, app: built.app };
}
