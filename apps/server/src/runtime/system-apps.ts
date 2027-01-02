import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";

export type SystemAppSource = "appimage" | "desktop" | "flatpak" | "snap";

export interface SystemAppEntry {
  name: string;
  path: string;
  version: string | null;
  source: SystemAppSource;
  id?: string;
}

export interface ListSystemAppsInput {
  query?: string;
  limit?: number;
}

export interface ListSystemAppsResult {
  apps: SystemAppEntry[];
  total: number;
  truncated: boolean;
}

export interface CommandCaptureResult {
  ok: boolean;
  stdout: string;
}

export interface ListSystemAppsDeps {
  homeDir?: string;
  desktopDirs?: readonly string[];
  appImageDirs?: readonly string[];
  commandTimeoutMs?: number;
  runCommand?: (command: string, args: readonly string[], timeoutMs: number) => Promise<CommandCaptureResult>;
}

export interface LaunchAppDetachedInput {
  executable: string;
  args?: readonly string[];
  cwd?: string;
  waitMs?: number;
  stripEnvKeys?: readonly string[];
}

export interface LaunchAppDetachedResult {
  ok: boolean;
  pid: number | null;
  executable: string;
  stayedAlive: boolean;
  waitMs: number;
  exitCode: number | null;
  signal: string | null;
  error: string | null;
}

const DEFAULT_APPS_LIMIT = 30;
const MAX_APPS_LIMIT = 100;
const DEFAULT_COMMAND_TIMEOUT_MS = 3_000;
const DEFAULT_LAUNCH_WAIT_MS = 2_000;
const MIN_LAUNCH_WAIT_MS = 250;
const MAX_LAUNCH_WAIT_MS = 10_000;
const MAX_LAUNCH_ARGS = 64;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function expandHome(rawPath: string, home: string): string {
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/")) return join(home, rawPath.slice(2));
  return rawPath;
}

function defaultRunCommand(command: string, args: readonly string[], timeoutMs: number): Promise<CommandCaptureResult> {
  return new Promise((resolvePromise) => {
    let settled = false;
    let stdout = "";
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolvePromise({ ok, stdout });
    };
    let child;
    try {
      child = spawn(command, [...args], {
        stdio: ["ignore", "pipe", "ignore"],
        shell: false,
      });
    } catch {
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(false);
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      finish(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0);
    });
  });
}

function extractExecExecutable(rawExec: string): string {
  const trimmed = rawExec.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1);
    return endQuote > 1 ? trimmed.slice(1, endQuote) : trimmed.slice(1);
  }
  if (trimmed.startsWith("'")) {
    const endQuote = trimmed.indexOf("'", 1);
    return endQuote > 1 ? trimmed.slice(1, endQuote) : trimmed.slice(1);
  }
  const firstSpace = trimmed.search(/\s/);
  return firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
}

/** Parse a freedesktop `.desktop` file's `[Desktop Entry]` section. */
export function parseDesktopEntry(content: string, filePath: string): SystemAppEntry | null {
  let inDesktopEntry = false;
  let name = "";
  let exec = "";
  let appImageVersion = "";
  let version = "";
  let noDisplay = false;
  let hidden = false;
  let type = "";

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      if (inDesktopEntry) break;
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === "Name" && !name) name = value;
    else if (key === "Exec" && !exec) exec = value;
    else if (key === "X-AppImage-Version" && !appImageVersion) appImageVersion = value;
    else if (key === "Version" && !version) version = value;
    else if (key === "NoDisplay") noDisplay = value.toLowerCase() === "true";
    else if (key === "Hidden") hidden = value.toLowerCase() === "true";
    else if (key === "Type") type = value;
  }

  if (noDisplay || hidden) return null;
  if (type && type !== "Application") return null;
  const executablePath = extractExecExecutable(exec);
  if (!name || !executablePath) return null;

  const id = basename(filePath, extname(filePath));
  return {
    name,
    path: executablePath,
    version: appImageVersion || version || null,
    source: "desktop",
    ...(id ? { id } : {}),
  };
}

/** Extract an honest version hint from an AppImage filename if present, else `null`. */
export function extractAppImageVersion(filename: string): string | null {
  const base = filename
    .replace(/\.appimage$/i, "")
    .replace(/[-_ ](?:x86_64|amd64|arm64|aarch64|i386|i686|linux)$/i, "");
  const match = base.match(/[-_ ]v?(\d+\.\d+(?:\.\d+)*(?:[-+._][A-Za-z0-9]+)*)$/i);
  return match?.[1] ?? null;
}

function scanDesktopDir(dir: string): SystemAppEntry[] {
  if (!existsSync(dir)) return [];
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const results: SystemAppEntry[] = [];
  for (const file of files) {
    if (!file.endsWith(".desktop")) continue;
    const fullPath = join(dir, file);
    try {
      const content = readFileSync(fullPath, "utf8");
      const entry = parseDesktopEntry(content, fullPath);
      if (entry) results.push(entry);
    } catch {
      continue;
    }
  }
  return results;
}

function scanAppImageDir(dir: string): SystemAppEntry[] {
  if (!existsSync(dir)) return [];
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const results: SystemAppEntry[] = [];
  for (const file of files) {
    if (!file.toLowerCase().endsWith(".appimage")) continue;
    const fullPath = join(dir, file);
    try {
      const stat = statSync(fullPath);
      if (!stat.isFile()) continue;
      if ((stat.mode & 0o111) === 0) continue;
    } catch {
      continue;
    }
    const baseName = file.replace(/\.appimage$/i, "");
    results.push({
      name: baseName,
      path: fullPath,
      version: extractAppImageVersion(file),
      source: "appimage",
    });
  }
  return results;
}

function parseFlatpakOutput(stdout: string): SystemAppEntry[] {
  const results: SystemAppEntry[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split("\t").map((c) => c.trim());
    const id = cols[0] ?? "";
    const name = cols[1] || id;
    const version = cols[2] || null;
    if (!id || !name) continue;
    results.push({
      name,
      path: `flatpak:${id}`,
      version,
      source: "flatpak",
      id,
    });
  }
  return results;
}

function parseSnapOutput(stdout: string): SystemAppEntry[] {
  const results: SystemAppEntry[] = [];
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    const [name, version] = cols;
    if (!name || name === "Name") continue;
    results.push({
      name,
      path: `snap:${name}`,
      version: version && version !== "-" ? version : null,
      source: "snap",
      id: name,
    });
  }
  return results;
}

/**
 * List installed/local host applications from `.desktop` entries, executable
 * `*.AppImage` files, and optional `flatpak`/`snap` CLIs (safe spawn, no shell).
 */
export async function listSystemApps(
  input: ListSystemAppsInput = {},
  deps: ListSystemAppsDeps = {},
): Promise<ListSystemAppsResult> {
  const home = deps.homeDir ?? homedir();
  const desktopDirs = deps.desktopDirs ?? [
    join(home, ".local", "share", "applications"),
    "/usr/share/applications",
  ];
  const appImageDirs = deps.appImageDirs ?? [join(home, "Applications")];
  const timeoutMs = deps.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const runCommand = deps.runCommand ?? defaultRunCommand;

  const collected: SystemAppEntry[] = [];
  for (const dir of appImageDirs) collected.push(...scanAppImageDir(dir));
  for (const dir of desktopDirs) collected.push(...scanDesktopDir(dir));

  const [flatpakRes, snapRes] = await Promise.all([
    runCommand("flatpak", ["list", "--app", "--columns=application,name,version"], timeoutMs).catch(() => ({ ok: false, stdout: "" })),
    runCommand("snap", ["list"], timeoutMs).catch(() => ({ ok: false, stdout: "" })),
  ]);
  if (flatpakRes.ok && flatpakRes.stdout) collected.push(...parseFlatpakOutput(flatpakRes.stdout));
  if (snapRes.ok && snapRes.stdout) collected.push(...parseSnapOutput(snapRes.stdout));

  const seen = new Set<string>();
  const deduped: SystemAppEntry[] = [];
  for (const entry of collected) {
    const key = `${entry.name.toLowerCase()}\0${entry.path.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }

  const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
  const filtered = query
    ? deduped.filter(
        (entry) =>
          entry.name.toLowerCase().includes(query) ||
          entry.path.toLowerCase().includes(query) ||
          (entry.id ? entry.id.toLowerCase().includes(query) : false),
      )
    : deduped;

  filtered.sort((a, b) => {
    const nameCmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return nameCmp !== 0 ? nameCmp : a.path.toLowerCase().localeCompare(b.path.toLowerCase());
  });

  const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit)
    ? Math.floor(input.limit)
    : DEFAULT_APPS_LIMIT;
  const limit = Math.min(MAX_APPS_LIMIT, Math.max(1, rawLimit));

  return {
    apps: filtered.slice(0, limit),
    total: filtered.length,
    truncated: filtered.length > limit,
  };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as NodeJS.ErrnoException).code) : "";
    return code === "EPERM";
  }
}

/**
 * Launch a host executable detached (no shell interpolation, unref'd stdio),
 * stripping `ELECTRON_RUN_AS_NODE` by default, and check liveness after `waitMs`.
 * Never logs or returns environment values.
 */
export async function launchAppDetached(input: LaunchAppDetachedInput): Promise<LaunchAppDetachedResult> {
  const waitMsRaw = typeof input.waitMs === "number" && Number.isFinite(input.waitMs)
    ? Math.floor(input.waitMs)
    : DEFAULT_LAUNCH_WAIT_MS;
  const waitMs = Math.min(MAX_LAUNCH_WAIT_MS, Math.max(MIN_LAUNCH_WAIT_MS, waitMsRaw));

  const fail = (executable: string, error: string): LaunchAppDetachedResult => ({
    ok: false,
    pid: null,
    executable,
    stayedAlive: false,
    waitMs,
    exitCode: null,
    signal: null,
    error,
  });

  const rawExecutable = typeof input.executable === "string" ? input.executable.trim() : "";
  if (!rawExecutable) return fail("", "executable is required");
  if (rawExecutable.includes("\0")) return fail("", "executable contains invalid null byte");

  const home = homedir();
  const resolvedExecutable = resolve(expandHome(rawExecutable, home));
  let exeStat;
  try {
    exeStat = statSync(resolvedExecutable);
  } catch {
    return fail(resolvedExecutable, `executable not found: ${resolvedExecutable}`);
  }
  if (!exeStat.isFile()) {
    return fail(resolvedExecutable, `executable path is not a file: ${resolvedExecutable}`);
  }

  const rawArgs = input.args ?? [];
  if (!Array.isArray(rawArgs)) return fail(resolvedExecutable, "args must be an array of strings");
  if (rawArgs.length > MAX_LAUNCH_ARGS) {
    return fail(resolvedExecutable, `args exceeds max length of ${MAX_LAUNCH_ARGS}`);
  }
  const args: string[] = [];
  for (const arg of rawArgs) {
    if (typeof arg !== "string") return fail(resolvedExecutable, "args entries must be strings");
    if (arg.includes("\0")) return fail(resolvedExecutable, "args entry contains invalid null byte");
    args.push(arg);
  }

  let resolvedCwd: string | undefined;
  if (input.cwd !== undefined) {
    if (typeof input.cwd !== "string" || !input.cwd.trim()) {
      return fail(resolvedExecutable, "cwd must be a non-empty string when provided");
    }
    if (input.cwd.includes("\0")) {
      return fail(resolvedExecutable, "cwd contains invalid null byte");
    }
    resolvedCwd = resolve(expandHome(input.cwd.trim(), home));
    try {
      if (!statSync(resolvedCwd).isDirectory()) {
        return fail(resolvedExecutable, `cwd is not a directory: ${resolvedCwd}`);
      }
    } catch {
      return fail(resolvedExecutable, `cwd not found: ${resolvedCwd}`);
    }
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (Array.isArray(input.stripEnvKeys)) {
    for (const rawKey of input.stripEnvKeys) {
      if (typeof rawKey !== "string") continue;
      const key = rawKey.trim();
      if (!ENV_KEY_PATTERN.test(key)) continue;
      delete env[key];
    }
  }

  let child;
  try {
    child = spawn(resolvedExecutable, args, {
      ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      env,
      detached: true,
      stdio: "ignore",
      shell: false,
    });
  } catch (err) {
    return fail(resolvedExecutable, err instanceof Error ? err.message : String(err));
  }

  const pid = typeof child.pid === "number" ? child.pid : null;
  let exitCode: number | null = null;
  let signal: string | null = null;
  let spawnError: string | null = null;
  let exited = false;

  await new Promise<void>((resolveWait) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off("error", onError);
      child.off("exit", onExit);
      resolveWait();
    };
    const onError = (err: Error) => {
      spawnError = err.message;
      exited = true;
      finish();
    };
    const onExit = (code: number | null, sig: NodeJS.Signals | null) => {
      exitCode = code;
      signal = sig;
      exited = true;
      finish();
    };
    const timer = setTimeout(finish, waitMs);
    child.on("error", onError);
    child.on("exit", onExit);
    child.unref();
  });

  const stayedAlive = !exited && pid !== null && isProcessAlive(pid);
  return {
    ok: spawnError === null && stayedAlive,
    pid,
    executable: resolvedExecutable,
    stayedAlive,
    waitMs,
    exitCode,
    signal,
    error: spawnError,
  };
}
