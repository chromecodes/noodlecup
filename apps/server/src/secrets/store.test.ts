import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSecretStore, defaultExec, vaultFileMode } from "./store.js";
import { openDb, createRepositories } from "@noodlecup/db";

describe("SecretStore (encrypted-file fallback)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "noodlecup-sec-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("round-trips and never leaks plaintext to vault or SQLite", async () => {
    const store = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
    expect(store.backend()).toBe("encrypted-file");
    const secret = "sk-live-TESTSECRET-do-not-leak-12345";
    await store.set("profile:abc:secret", secret);
    expect(await store.get("profile:abc:secret")).toBe(secret);

    const vaultRaw = readFileSync(join(dir, "secrets.enc"), "utf8");
    expect(vaultRaw).not.toContain(secret);
    expect(await vaultFileMode(join(dir, "secrets.enc"))).toBe(0o600);

    // DB stores only secretRef
    const db = openDb(join(dir, "app.db")); const repos = createRepositories(db);
    const prof = repos.profiles.create({ harnessId: "pi", name: "pi-x", authMethod: "api_key", envVarName: "OPENAI_API_KEY", credentialDir: dir });
    expect(prof.secretRef).toBeTruthy();
    db.close();
    const dbRaw = readFileSync(join(dir, "app.db"));
    expect(dbRaw.includes(Buffer.from(secret))).toBe(false);

    await store.delete("profile:abc:secret");
    expect(await store.get("profile:abc:secret")).toBeNull();
  });

  it("auto-selects a working backend without throwing", async () => {
    const store = await createSecretStore({ homeDir: dir });
    expect(["keychain", "encrypted-file"]).toContain(store.backend());
    const ref = `probe:${Date.now()}`;
    await store.set(ref, "v1");
    expect(await store.get(ref)).toBe("v1");
    await store.delete(ref);
  });

  it("serializes concurrent set/delete calls without losing entries or leaving temp files", async () => {
    const store = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => store.set(`profile:p${i}:secret`, `val-${i}`)),
    );
    await Promise.all([store.delete("profile:p2:secret"), store.set("profile:p12:secret", "val-12")]);
    for (let i = 0; i < 13; i++) {
      const expected = i === 2 ? null : `val-${i}`;
      expect(await store.get(`profile:p${i}:secret`)).toBe(expected);
    }
    expect(await vaultFileMode(join(dir, "secrets.enc"))).toBe(0o600);
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("defaultExec pipes stdin input and propagates non-zero exit codes", async () => {
    const res = await defaultExec(
      process.execPath,
      ["-e", "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>process.stdout.write(s));"],
      "secret-from-stdin",
    );
    expect(res.stdout).toBe("secret-from-stdin");
    await expect(
      defaultExec(process.execPath, ["-e", "process.stderr.write('boom');process.exit(2);"]),
    ).rejects.toMatchObject({ code: 2, message: "boom" });
  });
});
