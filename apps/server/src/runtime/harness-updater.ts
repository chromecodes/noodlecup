import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { augmentPath, binaryExists, runCommand, type RunResult } from "@noodlecup/bridges";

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

export interface HarnessVersionInfo {
  harnessId: string;
  displayName: string;
  binary: string;
  installed: boolean;
  version: string | null;
  canUpdate: boolean;
  updateHint: string;
  error: string | null;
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

  return Promise.all(
    HARNESS_UPDATE_ALLOWLIST.map(async (spec) => {
      const installed = hasBinary(spec.binary);
      if (!installed) {
        return {
          harnessId: spec.harnessId,
          displayName: spec.displayName,
          binary: spec.binary,
          installed: false,
          version: null,
          canUpdate: spec.updateCommand !== null,
          updateHint: spec.updateHint,
          error: null,
        };
      }
      try {
        const res = await exec(spec.binary, [...spec.versionArgs], { timeoutMs: 8_000 });
        const version = res.code === 0 ? parseCliVersion(`${res.stdout}\n${res.stderr}`) : null;
        return {
          harnessId: spec.harnessId,
          displayName: spec.displayName,
          binary: spec.binary,
          installed: true,
          version,
          canUpdate: spec.updateCommand !== null,
          updateHint: spec.updateHint,
          error: res.code === 0 ? null : res.stderr.trim().slice(0, 300) || `Exited with code ${res.code}`,
        };
      } catch (e) {
        return {
          harnessId: spec.harnessId,
          displayName: spec.displayName,
          binary: spec.binary,
          installed: true,
          version: null,
          canUpdate: spec.updateCommand !== null,
          updateHint: spec.updateHint,
          error: e instanceof Error ? e.message : String(e),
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
