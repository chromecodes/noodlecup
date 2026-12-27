import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { augmentPath, binaryExists, runCommand, type RunResult } from "@noodlecup/bridges";
import type { HarnessUpdateNoticesRepository } from "@noodlecup/db";
import { redactSecrets } from "../security/redact.js";

export interface HarnessUpdateSpec {
  readonly harnessId: string;
  readonly displayName: string;
  readonly binary: string;
  readonly versionArgs: readonly string[];
  /** Strict allowlisted update command (zero shell interpolation). Null = manual update only. */
  readonly updateCommand: { readonly cmd: string; readonly args: readonly string[] } | null;
  /** Human-readable command preview / manual instruction. */
  readonly updateHint: string;
}

export const HARNESS_UPDATE_ALLOWLIST: readonly HarnessUpdateSpec[] = [
  {
    harnessId: "pi",
    displayName: "Pi",
    binary: "pi",
    versionArgs: ["--version"],
    updateCommand: { cmd: "npm", args: ["install", "-g", "@earendil-works/pi-coding-agent@latest"] },
    updateHint: "npm install -g @earendil-works/pi-coding-agent@latest",
  },
  {
    harnessId: "opencode",
    displayName: "OpenCode",
    binary: "opencode",
    versionArgs: ["--version"],
    updateCommand: { cmd: "opencode", args: ["upgrade"] },
    updateHint: "opencode upgrade",
  },
  {
    harnessId: "antigravity",
    displayName: "Antigravity (agy)",
    binary: "agy",
    versionArgs: ["--version"],
    updateCommand: null,
    updateHint: "Update Antigravity via its installer or system package manager.",
  },
  {
    harnessId: "claude",
    displayName: "Claude Code",
    binary: "claude",
    versionArgs: ["--version"],
    updateCommand: { cmd: "claude", args: ["update"] },
    updateHint: "claude update",
  },
  {
    harnessId: "codex",
    displayName: "Codex CLI",
    binary: "codex",
    versionArgs: ["--version"],
    updateCommand: { cmd: "npm", args: ["install", "-g", "@openai/codex@latest"] },
    updateHint: "npm install -g @openai/codex@latest",
  },
];

export interface HarnessUpdateNotice {
  latestVersion: string | null;
  message: string;
  detectedAt: number;
  source?: "cli" | "session";
}

export interface HarnessUpdateNoticeStore {
  get(harnessId: string): HarnessUpdateNotice | null;
  set(harnessId: string, notice: HarnessUpdateNotice): void;
  delete(harnessId: string): void;
}

export function createMemoryNoticeStore(
  backing: Map<string, HarnessUpdateNotice> = new Map(),
): HarnessUpdateNoticeStore {
  return {
    get: (harnessId) => backing.get(harnessId) ?? null,
    set: (harnessId, notice) => { backing.set(harnessId, notice); },
    delete: (harnessId) => { backing.delete(harnessId); },
  };
}

export function createDbNoticeStore(repo: HarnessUpdateNoticesRepository): HarnessUpdateNoticeStore {
  return {
    get(harnessId) {
      const row = repo.get(harnessId);
      if (!row) return null;
      return {
        latestVersion: row.latestVersion,
        message: row.message,
        detectedAt: row.detectedAt,
        source: row.source,
      };
    },
    set(harnessId, notice) {
      repo.upsert({
        harnessId,
        latestVersion: notice.latestVersion,
        message: redactSecrets(notice.message).slice(0, 240),
        source: notice.source ?? "cli",
        detectedAt: notice.detectedAt,
      });
    },
    delete(harnessId) {
      repo.clear(harnessId);
    },
  };
}

export interface HarnessVersionInfo {
  harnessId: string;
  displayName: string;
  binary: string;
  installed: boolean;
  version: string | null;
  canUpdate: boolean;
  updateHint: string;
  error: string | null;
  /** Real version parsed from a harness update notification, or null when none observed. */
  latestVersion?: string | null;
  /** True only when a harness notification explicitly indicated an available update. */
  updateAvailable?: boolean;
  /** Concise notification text emitted by the harness CLI, or null. */
  updateNotice?: string | null;
  /** Where the active notice was captured from (`cli` check or live `session` stderr). */
  updateSource?: "cli" | "session" | null;
  /** Epoch ms when the active notice was detected. */
  updateDetectedAt?: number | null;
}

export interface HarnessBatchUpdateResult {
  ok: boolean;
  results: HarnessUpdateResult[];
}

export interface HarnessUpdateResult {
  ok: boolean;
  harnessId: string;
  previousVersion: string | null;
  newVersion: string | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export interface HarnessUpdaterDeps {
  binaryExists?: (cmd: string) => boolean;
  resolveBinaryPath?: (cmd: string) => string | null;
  realpath?: (p: string) => string;
  fileExists?: (p: string) => boolean;
  runCommand?: (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
  ) => Promise<RunResult>;
  /** Optional injected notice map (tests); defaults to the in-process store. */
  updateNotices?: Map<string, HarnessUpdateNotice>;
  /** Optional persistent notice store adapter (production uses SQLite via `createDbNoticeStore`). */
  noticeStore?: HarnessUpdateNoticeStore;
  now?: () => number;
}

const DEFAULT_UPDATE_NOTICES = new Map<string, HarnessUpdateNotice>();

function resolveNoticeStore(deps: Pick<HarnessUpdaterDeps, "updateNotices" | "noticeStore">): HarnessUpdateNoticeStore {
  if (deps.noticeStore) return deps.noticeStore;
  return createMemoryNoticeStore(deps.updateNotices ?? DEFAULT_UPDATE_NOTICES);
}

/**
 * Extract an honest update notification from real CLI stdout/stderr output.
 * Returns null when the CLI output contains no explicit update notice — never
 * fabricates availability.
 */
export function parseHarnessUpdateNotice(
  raw: string,
  currentVersion: string | null = null,
  nowMs: number = Date.now(),
): HarnessUpdateNotice | null {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (const line of lines) {
    if (!/\b(update\s+available|new\s+version|newer\s+version|upgrade\s+available|run\s+.*(update|upgrade))\b/i.test(line)) {
      continue;
    }
    const semvers = [...line.matchAll(/v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?)/g)].map((m) => m[1]!).filter(Boolean);
    const arrowTarget = /(?:->|→)\s*v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?)/.exec(line)?.[1] ?? null;
    let latestVersion: string | null = arrowTarget;
    if (!latestVersion && semvers.length > 0) {
      latestVersion = semvers.find((v) => v !== currentVersion) ?? null;
    }
    if (latestVersion && currentVersion && latestVersion === currentVersion) continue;
    return {
      latestVersion,
      message: redactSecrets(line).slice(0, 240),
      detectedAt: nowMs,
    };
  }
  return null;
}

function toStore(store: Map<string, HarnessUpdateNotice> | HarnessUpdateNoticeStore): HarnessUpdateNoticeStore {
  return store instanceof Map ? createMemoryNoticeStore(store) : store;
}

export function recordHarnessUpdateNotice(
  harnessId: string,
  rawOutput: string,
  currentVersion: string | null = null,
  store: Map<string, HarnessUpdateNotice> | HarnessUpdateNoticeStore = DEFAULT_UPDATE_NOTICES,
  nowMs: number = Date.now(),
  source: "cli" | "session" = "cli",
): HarnessUpdateNotice | null {
  const parsed = parseHarnessUpdateNotice(rawOutput, currentVersion, nowMs);
  if (parsed) {
    const withSource: HarnessUpdateNotice = { ...parsed, source };
    toStore(store).set(harnessId, withSource);
    return withSource;
  }
  return null;
}

export function clearHarnessUpdateNotice(
  harnessId: string,
  store: Map<string, HarnessUpdateNotice> | HarnessUpdateNoticeStore = DEFAULT_UPDATE_NOTICES,
): void {
  toStore(store).delete(harnessId);
}

/** Resolve the first executable path for `cmd` across the augmented `PATH`. */
export function resolveBinaryPath(cmd: string, pathEnv: string = augmentPath(process.env.PATH ?? "")): string | null {
  for (const dir of pathEnv.split(":")) {
    if (!dir) continue;
    const candidate = join(dir, cmd);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* keep searching */ }
  }
  return null;
}

/**
 * Derive the owning npm global prefix from an installed CLI binary path (or
 * its symlink target inside `<prefix>/lib/node_modules/...`). Handles nvm,
 * fnm, volta, Homebrew, and custom `--prefix` installs uniformly.
 */
export function resolveNpmPrefixFromBinary(
  binaryPath: string | null,
  realPath?: string | null,
  checkExists: (p: string) => boolean = existsSync,
): string | null {
  const marker = `${sep}lib${sep}node_modules${sep}`;
  for (const p of [realPath, binaryPath]) {
    if (!p) continue;
    const idx = p.indexOf(marker);
    if (idx > 0) return p.slice(0, idx);
  }
  if (binaryPath) {
    const binDir = dirname(binaryPath);
    if (binDir.endsWith(`${sep}bin`)) {
      const prefix = dirname(binDir);
      if (checkExists(join(prefix, "lib", "node_modules"))) return prefix;
    }
  }
  return null;
}

/**
 * Build the exact `{ cmd, args, env? }` invocation for an allowlisted update
 * command. For `npm` updates, pins execution to the owning prefix & sibling
 * `npm` binary so GUI desktop launches never hit root-owned `/usr/local/lib`.
 */
export function resolveUpdateInvocation(
  spec: HarnessUpdateSpec,
  deps: Pick<HarnessUpdaterDeps, "resolveBinaryPath" | "realpath" | "fileExists"> = {},
): { cmd: string; args: string[]; env?: NodeJS.ProcessEnv } | null {
  if (!spec.updateCommand) return null;
  if (spec.updateCommand.cmd !== "npm") {
    return { cmd: spec.updateCommand.cmd, args: [...spec.updateCommand.args] };
  }
  const resolveBin = deps.resolveBinaryPath ?? resolveBinaryPath;
  const toReal = deps.realpath ?? ((p: string) => realpathSync(p));
  const hasFile = deps.fileExists ?? existsSync;

  const binPath = resolveBin(spec.binary);
  let realPath: string | null = null;
  if (binPath) {
    try { realPath = toReal(binPath); } catch { realPath = null; }
  }
  const prefix = resolveNpmPrefixFromBinary(binPath, realPath, hasFile);
  if (!prefix) {
    return { cmd: spec.updateCommand.cmd, args: [...spec.updateCommand.args] };
  }
  const siblingBin = join(prefix, "bin");
  const siblingNpm = join(siblingBin, "npm");
  const cmd = hasFile(siblingNpm) ? siblingNpm : spec.updateCommand.cmd;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${siblingBin}:${augmentPath(process.env.PATH ?? "")}`,
  };
  return { cmd, args: ["--prefix", prefix, ...spec.updateCommand.args], env };
}

/** Extract a clean, honest version string from CLI `--version` output. */
export function parseCliVersion(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return null;
  const semver = /v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?)/.exec(firstLine);
  if (semver?.[1]) return semver[1];
  return firstLine.slice(0, 64);
}

/** Check installed versions for all allowlisted harness CLIs honestly. */
export async function getHarnessVersions(
  deps: HarnessUpdaterDeps = {},
): Promise<HarnessVersionInfo[]> {
  const hasBinary = deps.binaryExists ?? binaryExists;
  const exec = deps.runCommand ?? runCommand;
  const notices = resolveNoticeStore(deps);
  const nowMs = (deps.now ?? Date.now)();

  return Promise.all(
    HARNESS_UPDATE_ALLOWLIST.map(async (spec) => {
      const installed = hasBinary(spec.binary);
      if (!installed) {
        clearHarnessUpdateNotice(spec.harnessId, notices);
        return {
          harnessId: spec.harnessId,
          displayName: spec.displayName,
          binary: spec.binary,
          installed: false,
          version: null,
          canUpdate: spec.updateCommand !== null,
          updateHint: spec.updateHint,
          error: null,
          latestVersion: null,
          updateAvailable: false,
          updateNotice: null,
          updateSource: null,
          updateDetectedAt: null,
        };
      }
      try {
        const res = await exec(spec.binary, [...spec.versionArgs], { timeoutMs: 8_000 });
        const combined = `${res.stdout}\n${res.stderr}`;
        const version = res.code === 0 ? parseCliVersion(combined) : null;
        const parsedNotice = recordHarnessUpdateNotice(spec.harnessId, combined, version, notices, nowMs, "cli");
        const existingNotice = parsedNotice ?? notices.get(spec.harnessId);
        if (existingNotice && version && existingNotice.latestVersion && existingNotice.latestVersion === version) {
          clearHarnessUpdateNotice(spec.harnessId, notices);
        }
        const activeNotice = notices.get(spec.harnessId);
        return {
          harnessId: spec.harnessId,
          displayName: spec.displayName,
          binary: spec.binary,
          installed: true,
          version,
          canUpdate: spec.updateCommand !== null,
          updateHint: spec.updateHint,
          error: res.code === 0 ? null : res.stderr.trim().slice(0, 300) || `Exited with code ${res.code}`,
          latestVersion: activeNotice?.latestVersion ?? null,
          updateAvailable: activeNotice !== null,
          updateNotice: activeNotice?.message ?? null,
          updateSource: activeNotice?.source ?? null,
          updateDetectedAt: activeNotice?.detectedAt ?? null,
        };
      } catch (e) {
        const activeNotice = notices.get(spec.harnessId);
        return {
          harnessId: spec.harnessId,
          displayName: spec.displayName,
          binary: spec.binary,
          installed: true,
          version: null,
          canUpdate: spec.updateCommand !== null,
          updateHint: spec.updateHint,
          error: e instanceof Error ? e.message : String(e),
          latestVersion: activeNotice?.latestVersion ?? null,
          updateAvailable: activeNotice !== null,
          updateNotice: activeNotice?.message ?? null,
          updateSource: activeNotice?.source ?? null,
          updateDetectedAt: activeNotice?.detectedAt ?? null,
        };
      }
    }),
  );
}

/** Find an allowlisted harness spec by ID. */
export function findHarnessUpdateSpec(harnessId: string): HarnessUpdateSpec | null {
  return HARNESS_UPDATE_ALLOWLIST.find((spec) => spec.harnessId === harnessId) ?? null;
}

/**
 * Run the allowlisted update command for one harness CLI via `spawn(cmd, args)`
 * (no shell interpolation). Never fabricates success when missing or unsupported.
 */
export async function updateHarness(
  harnessId: string,
  deps: HarnessUpdaterDeps = {},
): Promise<HarnessUpdateResult> {
  const spec = findHarnessUpdateSpec(harnessId);
  if (!spec) {
    return {
      ok: false,
      harnessId,
      previousVersion: null,
      newVersion: null,
      exitCode: null,
      stdout: "",
      stderr: "",
      error: `Unsupported harness "${harnessId}"`,
    };
  }
  const hasBinary = deps.binaryExists ?? binaryExists;
  const exec = deps.runCommand ?? runCommand;

  const installed = hasBinary(spec.binary);
  let previousVersion: string | null = null;
  if (installed) {
    try {
      const before = await exec(spec.binary, [...spec.versionArgs], { timeoutMs: 8_000 });
      if (before.code === 0) previousVersion = parseCliVersion(`${before.stdout}\n${before.stderr}`);
    } catch { /* best-effort */ }
  }

  const invocation = resolveUpdateInvocation(spec, deps);
  if (!invocation) {
    return {
      ok: false,
      harnessId: spec.harnessId,
      previousVersion,
      newVersion: previousVersion,
      exitCode: null,
      stdout: "",
      stderr: "",
      error: `Automatic update is not configured for ${spec.displayName}. ${spec.updateHint}`,
    };
  }

  const checkExists = deps.fileExists ?? existsSync;
  const updaterAvailable = invocation.cmd.includes(sep) ? checkExists(invocation.cmd) : hasBinary(invocation.cmd);
  if (!updaterAvailable) {
    return {
      ok: false,
      harnessId: spec.harnessId,
      previousVersion,
      newVersion: previousVersion,
      exitCode: null,
      stdout: "",
      stderr: "",
      error: `Updater binary "${invocation.cmd}" is not installed.`,
    };
  }

  try {
    const res = await exec(invocation.cmd, invocation.args, {
      timeoutMs: 120_000,
      ...(invocation.env ? { env: invocation.env } : {}),
    });
    const stdout = res.stdout.trim().slice(0, 4_000);
    const stderr = res.stderr.trim().slice(0, 4_000);
    let newVersion = previousVersion;
    if (res.code === 0 && hasBinary(spec.binary)) {
      try {
        const after = await exec(spec.binary, [...spec.versionArgs], { timeoutMs: 8_000 });
        if (after.code === 0) newVersion = parseCliVersion(`${after.stdout}\n${after.stderr}`);
      } catch { /* keep previousVersion */ }
      clearHarnessUpdateNotice(spec.harnessId, resolveNoticeStore(deps));
    }
    return {
      ok: res.code === 0,
      harnessId: spec.harnessId,
      previousVersion,
      newVersion,
      exitCode: res.code,
      stdout,
      stderr,
      error: res.code === 0 ? null : stderr || stdout || `Update exited with code ${res.code}`,
    };
  } catch (e) {
    return {
      ok: false,
      harnessId: spec.harnessId,
      previousVersion,
      newVersion: previousVersion,
      exitCode: null,
      stdout: "",
      stderr: "",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Sequentially update all installed, allowlisted, updatable harnesses.
 * Reuses `updateHarness` directly so prefix pinning and error handling stay unified.
 */
export async function updateAllHarnesses(
  deps: HarnessUpdaterDeps = {},
): Promise<HarnessBatchUpdateResult> {
  const hasBinary = deps.binaryExists ?? binaryExists;
  const targets = HARNESS_UPDATE_ALLOWLIST.filter((spec) => spec.updateCommand !== null && hasBinary(spec.binary));
  const results: HarnessUpdateResult[] = [];
  for (const spec of targets) {
    results.push(await updateHarness(spec.harnessId, deps));
  }
  return {
    ok: results.every((r) => r.ok),
    results,
  };
}
