import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { platform } from "node:os";
import { dirname, isAbsolute, resolve, sep } from "node:path";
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

interface ResolvedTarget {
  path: string;
  isDirectory: boolean;
  explicit: boolean;
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function hasTraversalSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

function isWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

/**
 * Resolve an optional target path.
 *
 * - Empty path → project root.
 * - Relative paths stay strictly contained under `rootPath` (lexically and
 *   after following symlinks).
 * - Explicit absolute paths are allowed when traversal-free and existing, so
 *   `file://` links pointing outside the active project (e.g. another repo or
 *   a directory like `personal_doc`) can still open in an editor/file manager.
 */
function resolveTargetPath(
  rootAbs: string,
  rootExists: boolean,
  targetPath: string | undefined,
): { ok: true; target: ResolvedTarget } | { ok: false; statusCode: 400 | 404; error: string } {
  if (targetPath === undefined || targetPath.length === 0) {
    if (!rootExists) return { ok: false, statusCode: 404, error: "project root not found" };
    return { ok: true, target: { path: rootAbs, isDirectory: true, explicit: false } };
  }
  if (CONTROL_CHARS_RE.test(targetPath)) {
    return { ok: false, statusCode: 400, error: "invalid file path" };
  }
  if (hasTraversalSegment(targetPath)) {
    return { ok: false, statusCode: 400, error: "path escapes project root" };
  }

  const absoluteTarget = isAbsolute(targetPath) || /^[A-Za-z]:[\\/]/.test(targetPath);
  if (absoluteTarget) {
    if (!isAbsolute(targetPath)) {
      // A Windows drive path cannot be resolved safely on POSIX.
      return { ok: false, statusCode: 400, error: "path escapes project root" };
    }
    const target = resolve(targetPath);
    if (!existsSync(target)) {
      return { ok: false, statusCode: 404, error: "target file not found" };
    }
    let isDirectory = false;
    try {
      isDirectory = statSync(target).isDirectory();
    } catch {
      return { ok: false, statusCode: 404, error: "target file not found" };
    }
    return { ok: true, target: { path: target, isDirectory, explicit: true } };
  }

  if (!rootExists) {
    return { ok: false, statusCode: 404, error: "project root not found" };
  }
  const target = resolve(rootAbs, targetPath);
  if (!isWithin(rootAbs, target)) {
    return { ok: false, statusCode: 400, error: "path escapes project root" };
  }
  if (!existsSync(target)) {
    return { ok: false, statusCode: 404, error: "target file not found" };
  }
  try {
    const realRoot = realpathSync(rootAbs);
    const realTarget = realpathSync(target);
    if (!isWithin(realRoot, realTarget)) {
      return { ok: false, statusCode: 400, error: "path escapes project root" };
    }
  } catch {
    return { ok: false, statusCode: 404, error: "target file not found" };
  }
  let isDirectory = false;
  try {
    isDirectory = statSync(target).isDirectory();
  } catch {
    return { ok: false, statusCode: 404, error: "target file not found" };
  }
  return { ok: true, target: { path: target, isDirectory, explicit: true } };
}

/**
 * Build the exact argv to open `rootPath` (+ optional `path`/`line`/`column`)
 * in an external editor. Pure: validates traversal/existence, never spawns,
 * never uses a shell.
 *
 * - Directory targets open as folders (`vscode`/`cursor`/`zed` receive the
 *   directory path; `files` opens the directory itself).
 * - File targets use `-g file:line:col` for VS Code/Cursor and
 *   `file:line:col` for Zed; `files` opens the target path directly.
 */
export function buildOpenInInvocation(
  rootPath: string,
  app: OpenInApp,
  target: OpenInAppTarget = {},
): BuildOpenInResult {
  const rootExists = Boolean(rootPath) && existsSync(rootPath);
  const hasExplicitAbsolute =
    typeof target.path === "string" && target.path.length > 0 && isAbsolute(target.path);
  if (!rootExists && !hasExplicitAbsolute) {
    return { ok: false, statusCode: 404, error: "project root not found" };
  }
  const command = APP_COMMANDS[app]?.[0];
  if (!command) {
    return { ok: false, statusCode: 400, error: `unknown app: ${String(app)}` };
  }
  const rootAbs = rootPath ? resolve(rootPath) : "";
  const resolved = resolveTargetPath(rootAbs, rootExists, target.path);
  if (!resolved.ok) return resolved;
  const targetInfo = resolved.target;
  const cwd = rootExists
    ? rootAbs
    : targetInfo.isDirectory
      ? targetInfo.path
      : dirname(targetInfo.path);
  const line = typeof target.line === "number" && Number.isInteger(target.line) && target.line >= 1 ? target.line : null;
  const column =
    typeof target.column === "number" && Number.isInteger(target.column) && target.column >= 1
      ? target.column
      : null;
  const location =
    targetInfo.isDirectory
      ? targetInfo.path
      : line !== null
        ? `${targetInfo.path}:${line}:${column ?? 1}`
        : targetInfo.path;

  if (app === "vscode" || app === "cursor") {
    if (targetInfo.isDirectory) {
      return { ok: true, app, command, args: [targetInfo.path], cwd };
    }
    return { ok: true, app, command, args: ["-g", location], cwd };
  }
  if (app === "zed") {
    return { ok: true, app, command, args: [location], cwd };
  }
  // OS file manager opens the target directory/file directly.
  return { ok: true, app, command, args: [targetInfo.path], cwd };
}

export interface OpenProjectInAppOptions {
  /** Injectable availability probe (tests never require real editor binaries). */
  isAvailable?: (command: string) => boolean;
  /** Injectable detached spawner (tests assert exact argv, never launch). */
  spawnDetached?: (command: string, args: string[], opts: { cwd: string; detached: true; stdio: "ignore"; windowsHide: true }) => void;
}

/**
 * Launch an external app (VS Code / Cursor / Zed / OS file manager) on a
 * directory or file:line target. Validates traversal/existence, never uses a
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
