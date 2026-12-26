import { binaryExists, runCommand, type RunResult } from "@noodlecup/bridges";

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
  runCommand?: (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number },
  ) => Promise<RunResult>;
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

  if (!spec.updateCommand) {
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

  if (!hasBinary(spec.updateCommand.cmd)) {
    return {
      ok: false,
      harnessId: spec.harnessId,
      previousVersion,
      newVersion: previousVersion,
      exitCode: null,
      stdout: "",
      stderr: "",
      error: `Updater binary "${spec.updateCommand.cmd}" is not installed.`,
    };
  }

  try {
    const res = await exec(spec.updateCommand.cmd, [...spec.updateCommand.args], { timeoutMs: 120_000 });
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
