import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { augmentPath } from "./util.js";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-path-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("augmentPath", () => {
  it("preserves existing PATH entries and appends existing user CLI bin dirs without duplicates", () => {
    const home = makeTempHome();
    const localBin = join(home, ".local", "bin");
    const opencodeBin = join(home, ".opencode", "bin");
    mkdirSync(localBin, { recursive: true });
    mkdirSync(opencodeBin, { recursive: true });

    const out = augmentPath(`/usr/bin:${localBin}:/usr/bin`, home);
    const parts = out.split(":");

    expect(parts.indexOf("/usr/bin")).toBe(0);
    expect(parts.filter((p) => p === "/usr/bin")).toHaveLength(1);
    expect(parts.filter((p) => p === localBin)).toHaveLength(1);
    expect(parts).toContain(opencodeBin);
    expect(parts).not.toContain(join(home, ".bun", "bin"));
  });

  it("includes nvm node bin directories ordered newest-first", () => {
    const home = makeTempHome();
    const v18 = join(home, ".nvm", "versions", "node", "v18.20.0", "bin");
    const v26 = join(home, ".nvm", "versions", "node", "v26.14.0", "bin");
    const v22 = join(home, ".nvm", "versions", "node", "v22.5.0", "bin");
    mkdirSync(v18, { recursive: true });
    mkdirSync(v26, { recursive: true });
    mkdirSync(v22, { recursive: true });

    const parts = augmentPath("/usr/bin", home).split(":");
    expect(parts.indexOf(v26)).toBeGreaterThan(-1);
    expect(parts.indexOf(v26)).toBeLessThan(parts.indexOf(v22));
    expect(parts.indexOf(v22)).toBeLessThan(parts.indexOf(v18));
  });
});
