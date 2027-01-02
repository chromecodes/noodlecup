import { spawn } from "node:child_process";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { mkdir, readFile, writeFile, chmod, stat, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export type SecretBackendName = "keychain" | "encrypted-file";

export interface SecretStore {
  get(ref: string): Promise<string | null>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
  backend(): SecretBackendName;
}

export interface SecretStoreOptions {
  /** Force a backend (tests / headless). */
  backend?: SecretBackendName;
  homeDir?: string; // defaults to $NOODLECUP_HOME or ~/.noodlecup
  keyFile?: string;
  vaultFile?: string;
  service?: string;
  /** Injectable exec for testing the keychain backend. */
  exec?: (cmd: string, args: string[], input?: string) => Promise<{ stdout: string; stderr: string }>;
}

type ExecFn = NonNullable<SecretStoreOptions["exec"]>;
export const defaultExec: ExecFn = (cmd, args, input) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill("SIGKILL"); } catch { /* noop */ }
        const err = new Error(`${cmd} timed out after 10000ms`) as NodeJS.ErrnoException;
        err.code = "ETIMEDOUT";
        reject(err);
      }
    }, 10_000);
    child.stdout?.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    child.on("error", (err) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else {
        const err = new Error(stderr.trim() || `${cmd} exited with code ${code ?? -1}`) as Error & { code?: number | null; stdout?: string; stderr?: string };
        err.code = code;
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      }
    });
    if (input !== undefined) child.stdin?.end(input, "utf8");
    else child.stdin?.end();
  });

async function keychainAvailable(exec: ExecFn, service: string): Promise<boolean> {
  try {
    if (process.platform === "linux") {
      // `secret-tool lookup` exits 2 when no entry matches but the tool itself works;
      // a headless host without D-Bus exits 1 with a stderr diagnostic.
      await exec("secret-tool", ["lookup", "service", service, "ref", "__noodlecup_probe__"]);
      return true;
    }
    if (process.platform === "darwin") {
      await exec("security", ["find-generic-password", "-s", service, "-a", "__noodlecup_probe__"]);
      return true;
    }
    if (process.platform === "win32") {
      await exec("powershell.exe", ["-NoProfile", "-Command", "$null"]);
      return true;
    }
    return false;
  } catch (e: any) {
    // Linux: exit code 2 = lookup completed, nothing found -> keychain works.
    if (process.platform === "linux" && e?.code === 2) return true;
    if (process.platform === "darwin" && e?.code === 44) return true; // not found, tool works
    return false;
  }
}

class KeychainStore implements SecretStore {
  constructor(private service: string, private exec: ExecFn) {}
  backend(): SecretBackendName { return "keychain"; }
  async get(ref: string): Promise<string | null> {
    try {
      if (process.platform === "linux") {
        const { stdout } = await this.exec("secret-tool", ["lookup", "service", this.service, "ref", ref]);
        return stdout.replace(/\n$/, "");
      }
      if (process.platform === "darwin") {
        const { stdout } = await this.exec("security", ["find-generic-password", "-s", this.service, "-a", ref, "-w"]);
        return stdout.trim();
      }
      if (process.platform === "win32") {
        const { stdout } = await this.dpapi("get", ref);
        return stdout.trim() || null;
      }
      return null;
    } catch { return null; }
  }
  async set(ref: string, value: string): Promise<void> {
    if (process.platform === "linux") {
      await this.exec("secret-tool", ["store", "--label", "noodlecup", "service", this.service, "ref", ref], value);
      return;
    }
    if (process.platform === "darwin") {
      await this.exec("security", ["add-generic-password", "-U", "-s", this.service, "-a", ref, "-w", value]);
      return;
    }
    if (process.platform === "win32") { await this.dpapi("set", ref, value); return; }
    throw new Error("keychain unavailable on this platform");
  }
  async delete(ref: string): Promise<void> {
    try {
      if (process.platform === "linux") await this.exec("secret-tool", ["clear", "service", this.service, "ref", ref]);
      else if (process.platform === "darwin") await this.exec("security", ["delete-generic-password", "-s", this.service, "-a", ref]);
      else if (process.platform === "win32") await this.dpapi("delete", ref);
    } catch { /* idempotent */ }
  }
  private async dpapi(op: string, ref: string, value = ""): Promise<{ stdout: string; stderr: string }> {
    // DPAPI via PowerShell ConvertTo-SecureString / ConvertFrom-SecureString.
    // Value is passed via env-like stdin script argument escaping single quotes.
    const esc = (s: string) => s.replace(/'/g, "''");
    const target = `$env:NOODLECUP_DPAPI_${op.toUpperCase()}`;
    const script = op === "set"
      ? `$s=ConvertTo-SecureString '${esc(value)}' -AsPlainText -Force; Set-ItemProperty -Path 'HKCU:\\Environment' -Name 'NOODLECUP_DPAPI_${esc(ref)}' -Value ($s|ConvertFrom-SecureString)`
      : op === "get"
        ? `$v=(Get-ItemProperty -Path 'HKCU:\\Environment' -Name 'NOODLECUP_DPAPI_${esc(ref)}' -ErrorAction Stop).'NOODLECUP_DPAPI_${esc(ref)}'; $sec=ConvertTo-SecureString $v; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))`
        : `Remove-ItemProperty -Path 'HKCU:\\Environment' -Name 'NOODLECUP_DPAPI_${esc(ref)}' -ErrorAction SilentlyContinue`;
    void target;
    return this.exec("powershell.exe", ["-NoProfile", "-Command", script]);
  }
}

interface VaultEntry { iv: string; tag: string; ciphertext: string }

class EncryptedFileStore implements SecretStore {
  private keyPromise: Promise<Buffer> | null = null;
  /** Serializes read-modify-write mutations so concurrent set()/delete() never drop keys. */
  private writeChain: Promise<void> = Promise.resolve();
  constructor(private keyFile: string, private vaultFile: string) {}
  backend(): SecretBackendName { return "encrypted-file"; }

  private withWriteLock(fn: () => Promise<void>): Promise<void> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.catch(() => {});
    return next;
  }

  private async key(): Promise<Buffer> {
    if (!this.keyPromise) {
      this.keyPromise = (async () => {
        try {
          const existing = (await readFile(this.keyFile, "utf8")).trim();
          const buf = Buffer.from(existing, "base64");
          if (buf.length === 32) return buf;
        } catch { /* generate below */ }
        const key = randomBytes(32);
        await mkdir(dirname(this.keyFile), { recursive: true, mode: 0o700 });
        await writeFile(this.keyFile, key.toString("base64") + "\n", { mode: 0o600 });
        await chmod(this.keyFile, 0o600).catch(() => {});
        return key;
      })();
    }
    return this.keyPromise;
  }
  private async readVault(): Promise<Record<string, VaultEntry>> {
    try {
      const raw = await readFile(this.vaultFile, "utf8");
      const parsed = JSON.parse(raw) as { entries?: Record<string, VaultEntry> };
      return parsed.entries ?? {};
    } catch { return {}; }
  }
  private async writeVault(entries: Record<string, VaultEntry>): Promise<void> {
    await mkdir(dirname(this.vaultFile), { recursive: true, mode: 0o700 });
    const payload = JSON.stringify({ version: 1, entries });
    const tmpFile = `${this.vaultFile}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await writeFile(tmpFile, payload, { mode: 0o600 });
      await chmod(tmpFile, 0o600).catch(() => {});
      await rename(tmpFile, this.vaultFile);
      await chmod(this.vaultFile, 0o600).catch(() => {});
    } catch (err) {
      await unlink(tmpFile).catch(() => {});
      throw err;
    }
  }
  async get(ref: string): Promise<string | null> {
    const entry = (await this.readVault())[ref];
    if (!entry) return null;
    const key = await this.key();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "base64"));
    decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(entry.ciphertext, "base64")), decipher.final()]);
    return plain.toString("utf8");
  }
  async set(ref: string, value: string): Promise<void> {
    const key = await this.key();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const entry: VaultEntry = { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
    return this.withWriteLock(async () => {
      const entries = await this.readVault();
      entries[ref] = entry;
      await this.writeVault(entries);
    });
  }
  async delete(ref: string): Promise<void> {
    return this.withWriteLock(async () => {
      const entries = await this.readVault();
      delete entries[ref];
      await this.writeVault(entries);
    });
  }
}

export async function createSecretStore(opts: SecretStoreOptions = {}): Promise<SecretStore> {
  const home = opts.homeDir ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const keyFile = opts.keyFile ?? process.env.NOODLECUP_SECRET_KEY_FILE ?? join(home, "secret.key");
  const vaultFile = opts.vaultFile ?? process.env.NOODLECUP_SECRETS_FILE ?? join(home, "secrets.enc");
  const service = opts.service ?? "noodlecup";
  const exec = opts.exec ?? defaultExec;
  if (opts.backend === "encrypted-file") return new EncryptedFileStore(keyFile, vaultFile);
  if (opts.backend === "keychain") return new KeychainStore(service, exec);
  if (await keychainAvailable(exec, service)) return new KeychainStore(service, exec);
  return new EncryptedFileStore(keyFile, vaultFile);
}

export async function vaultFileMode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}
