import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  execSshHost,
  parseSshConfig,
  readSshConfigAliases,
  SshManager,
  testSshHost,
} from "./ssh-manager.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-ssh-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function writeScript(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("ssh-manager", () => {
  it("parses ~/.ssh/config Host blocks only, skipping wildcards and ignoring key paths", () => {
    const content = `
# global comment
Host *
  User ignored
Host prod prod-alias
  HostName prod.example.com
  User deploy
  Port 2222
  IdentityFile ~/.ssh/id_prod_should_never_be_read

Host staging
  Hostname staging.example.com
  User ubuntu
  # Port defaults to null unless specified

Host gh-* wildcard?
  HostName ignored.example.com
`;
    const aliases = parseSshConfig(content);
    expect(aliases).toEqual([
      { alias: "prod", hostname: "prod.example.com", user: "deploy", port: 2222 },
      { alias: "prod-alias", hostname: "prod.example.com", user: "deploy", port: 2222 },
      { alias: "staging", hostname: "staging.example.com", user: "ubuntu", port: null },
    ]);
    expect(JSON.stringify(aliases)).not.toContain("id_prod");
    expect(JSON.stringify(aliases)).not.toContain("ignored");
  });

  it("reads aliases from homeDir/.ssh/config or returns [] when missing", () => {
    const home = tempDir();
    expect(readSshConfigAliases(home)).toEqual([]);
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, ".ssh", "config"), "Host box\n  HostName box.local\n");
    expect(new SshManager({ homeDir: home }).configAliases()).toEqual([
      { alias: "box", hostname: "box.local", user: null, port: null },
    ]);
  });

  it("tests a host with spawn ssh (fake ssh binary), reporting latency and hostname", async () => {
    const dir = tempDir();
    const bin = join(dir, "bin");
    writeScript(
      bin,
      "ssh",
      `while [ "$1" = "-o" ] || [ "$1" = "-p" ]; do shift 2; done
target="$1"; shift
if [ "$1" = "echo" ] && [ "$2" = "ok" ]; then
  echo ok
  exit 0
fi
echo "unexpected" >&2
exit 42`,
    );
    const env = { ...process.env, PATH: bin };
    const res = await testSshHost(
      { hostname: "prod.example.com", user: "deploy", port: 2222 },
      { env },
    );
    expect(res.ok).toBe(true);
    expect(res.hostname).toBe("prod.example.com");
    expect(res.error).toBeNull();
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("returns honest failure when ssh is missing or rejects the host", async () => {
    const dir = tempDir();
    const emptyBin = join(dir, "empty");
    mkdirSync(emptyBin, { recursive: true });
    const missing = await testSshHost(
      { hostname: "h", user: null, port: 22 },
      { env: { ...process.env, PATH: emptyBin } },
    );
    expect(missing.ok).toBe(false);
    expect(missing.hostname).toBeNull();
    expect(missing.error).toMatch(/ssh CLI not installed/);

    const failBin = join(dir, "failbin");
    writeScript(failBin, "ssh", `echo "Permission denied" >&2; exit 255`);
    const denied = await testSshHost(
      { hostname: "h", user: "u", port: 22 },
      { env: { ...process.env, PATH: failBin } },
    );
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain("Permission denied");
  });

  it("executes bounded non-interactive commands with timeout and missing-CLI handling", async () => {
    const dir = tempDir();
    const bin = join(dir, "bin");
    writeScript(
      bin,
      "ssh",
      `while [ "$1" = "-o" ] || [ "$1" = "-p" ]; do shift 2; done
target="$1"; shift
echo "target=$target cmd=$*"
exit 0`,
    );
    const env = { ...process.env, PATH: bin };
    const res = await execSshHost(
      { hostname: "prod.example.com", user: "deploy", port: 2222 },
      { command: "systemctl", args: ["status", "api"], timeoutMs: 3000 },
      { env },
    );
    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.timedOut).toBe(false);
    expect(res.stdout).toContain("target=deploy@prod.example.com");
    expect(res.stdout).toContain("cmd=systemctl status api");
    expect(res.stderr).toBe("");

    const emptyBin = join(dir, "empty");
    mkdirSync(emptyBin, { recursive: true });
    const missing = await execSshHost(
      { hostname: "h", user: null, port: 22 },
      { command: "uname" },
      { env: { ...process.env, PATH: emptyBin } },
    );
    expect(missing.ok).toBe(false);
    expect(missing.stderr).toMatch(/ssh CLI not installed/);

    const hangBin = join(dir, "hangbin");
    writeScript(hangBin, "ssh", `while :; do :; done`);
    const timedOut = await execSshHost(
      { hostname: "h", user: null, port: 22 },
      { command: "sleep", timeoutMs: 100 },
      { env: { ...process.env, PATH: hangBin } },
    );
    expect(timedOut.ok).toBe(false);
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.exitCode).toBeNull();
  });
});
