import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  FileReadError,
  checkProjectFilesExist,
  isDeniedFileName,
  readProjectTextFile,
  resolveProjectRelativePath,
} from "./file-reader.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(prefix = "nc-file-reader-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeFile(path: string, content: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

async function readError(promise: Promise<unknown>): Promise<FileReadError> {
  try {
    await promise;
    throw new Error("expected readProjectTextFile to reject");
  } catch (e: unknown) {
    expect(e).toBeInstanceOf(FileReadError);
    return e as FileReadError;
  }
}

describe("readProjectTextFile", () => {
  it("reads files with spaces, route-group parens, and nested directories", async () => {
    const root = makeTempDir();
    const page = "export default function Page() {\n  return null;\n}\n";
    const notes = "# Notes\n\n- item\n";
    makeFile(join(root, "src", "app", "(client)", "page.tsx"), page);
    makeFile(join(root, "PR Doc", "notes.md"), notes);

    const paren = await readProjectTextFile(root, "src/app/(client)/page.tsx");
    expect(paren).toMatchObject({
      path: "src/app/(client)/page.tsx",
      content: page,
      bytes: Buffer.byteLength(page),
      sizeBytes: Buffer.byteLength(page),
    });
    const spaced = await readProjectTextFile(root, "PR Doc/notes.md");
    expect(spaced).toMatchObject({
      path: "PR Doc/notes.md",
      content: notes,
      bytes: Buffer.byteLength(notes),
      sizeBytes: Buffer.byteLength(notes),
    });
  });

  it("enforces the byte cap and allows files at the exact boundary", async () => {
    const root = makeTempDir();
    makeFile(join(root, "big.txt"), "a".repeat(20));
    makeFile(join(root, "exact.txt"), "a".repeat(10));

    const err = await readError(readProjectTextFile(root, "big.txt", { maxBytes: 10 }));
    expect({ statusCode: err.statusCode, code: err.code }).toEqual({
      statusCode: 413,
      code: "file_too_large",
    });
    await expect(readProjectTextFile(root, "exact.txt", { maxBytes: 10 })).resolves.toMatchObject({
      path: "exact.txt",
      content: "a".repeat(10),
    });
  });

  it("rejects directories, binary files, and invalid UTF-8 content", async () => {
    const root = makeTempDir();
    mkdirSync(join(root, "src", "app"), { recursive: true });
    makeFile(join(root, "bin.dat"), Buffer.from([0x61, 0x00, 0x62]));
    makeFile(join(root, "bad-utf8.txt"), Buffer.from([0xff, 0xfe, 0xfd]));

    const dirErr = await readError(readProjectTextFile(root, "src/app"));
    expect({ statusCode: dirErr.statusCode, code: dirErr.code }).toEqual({
      statusCode: 400,
      code: "is_directory",
    });
    const binErr = await readError(readProjectTextFile(root, "bin.dat"));
    expect({ statusCode: binErr.statusCode, code: binErr.code }).toEqual({
      statusCode: 415,
      code: "binary_file",
    });
    const utf8Err = await readError(readProjectTextFile(root, "bad-utf8.txt"));
    expect({ statusCode: utf8Err.statusCode, code: utf8Err.code }).toEqual({
      statusCode: 415,
      code: "binary_file",
    });
  });

  it("denies secret-like filename patterns even in nested directories", async () => {
    const root = makeTempDir();
    const denied = [
      ".env",
      ".env.local",
      "src/config/.env.production",
      "certs/server.pem",
      "certs/private.key",
      "secrets/secrets.enc",
      "mcp-auth.json",
      "ssh/id_rsa",
      "ssh/id_rsa.pub",
    ];
    for (const rel of denied) {
      makeFile(join(root, rel), "SECRET=do-not-read\n");
      const err = await readError(readProjectTextFile(root, rel));
      expect({ path: rel, statusCode: err.statusCode, code: err.code }).toEqual({
        path: rel,
        statusCode: 403,
        code: "denied_file",
      });
    }
    expect(isDeniedFileName(".env")).toBe(true);
    expect(isDeniedFileName("README.md")).toBe(false);
  });

  it("rejects traversal, absolute paths, NULs, empty paths, and overlong paths", async () => {
    const root = makeTempDir();
    makeFile(join(root, "src", "app.ts"), "export {};\n");

    for (const bad of [
      "../outside.txt",
      "src/../../outside.txt",
      "src/../app.ts",
      "/etc/passwd",
      "\\etc\\passwd",
      "src/a\u0000.ts",
      "",
      "   ",
      "a/".repeat(600) + "file.txt",
    ]) {
      const err = await readError(readProjectTextFile(root, bad));
      expect({ input: JSON.stringify(bad), statusCode: err.statusCode, code: err.code }).toEqual({
        input: JSON.stringify(bad),
        statusCode: 400,
        code: "invalid_path",
      });
    }
  });

  it("rejects missing roots and missing files with honest 404 codes", async () => {
    const root = makeTempDir();
    makeFile(join(root, "README.md"), "# hi\n");
    const missingRoot = join(tmpdir(), "nc-file-reader-missing-root-xyz");
    rmSync(missingRoot, { recursive: true, force: true });

    const rootErr = await readError(readProjectTextFile(missingRoot, "README.md"));
    expect({ statusCode: rootErr.statusCode, code: rootErr.code }).toEqual({
      statusCode: 404,
      code: "project_root_missing",
    });
    const emptyRootErr = await readError(readProjectTextFile("", "README.md"));
    expect({ statusCode: emptyRootErr.statusCode, code: emptyRootErr.code }).toEqual({
      statusCode: 404,
      code: "project_root_missing",
    });
    const missingErr = await readError(readProjectTextFile(root, "NOPE.md"));
    expect({ statusCode: missingErr.statusCode, code: missingErr.code }).toEqual({
      statusCode: 404,
      code: "file_not_found",
    });
  });

  it("rejects symlinks that escape the root or alias a denied file", async () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    const outsideFile = makeFile(join(outside, "outside.txt"), "TOPSECRET\n");
    makeFile(join(root, ".env"), "SECRET=1\n");
    makeFile(join(root, "visible.md"), "ok\n");
    symlinkSync(outsideFile, join(root, "link-out.txt"));
    symlinkSync(join(root, ".env"), join(root, "aliased.md"));
    symlinkSync(join(root, "visible.md"), join(root, "in-root-link.md"));

    const escapeErr = await readError(readProjectTextFile(root, "link-out.txt"));
    expect({ statusCode: escapeErr.statusCode, code: escapeErr.code }).toEqual({
      statusCode: 403,
      code: "path_escape",
    });
    const deniedErr = await readError(readProjectTextFile(root, "aliased.md"));
    expect({ statusCode: deniedErr.statusCode, code: deniedErr.code }).toEqual({
      statusCode: 403,
      code: "denied_file",
    });
    // A symlink staying inside the root is allowed and reports its real path.
    await expect(readProjectTextFile(root, "in-root-link.md")).resolves.toMatchObject({
      path: "visible.md",
      content: "ok\n",
    });
  });
});

describe("resolveProjectRelativePath", () => {
  it("resolves safe relative segments under the root", () => {
    expect(resolveProjectRelativePath("/tmp/proj", "src/app.ts")).toBe("/tmp/proj/src/app.ts");
    expect(resolveProjectRelativePath("/tmp/proj", "PR Doc/notes.md")).toBe("/tmp/proj/PR Doc/notes.md");
  });

  it("rejects traversal and absolute paths without touching the filesystem", () => {
    for (const bad of ["../x", "a/../../x", "/abs/x", "\\abs\\x", "", "a\u0000b"]) {
      expect(() => resolveProjectRelativePath("/tmp/proj", bad)).toThrow(FileReadError);
    }
  });
});

describe("checkProjectFilesExist", () => {
  it("reports true only for real in-root non-secret files", async () => {
    const root = makeTempDir();
    const outside = makeTempDir("nc-outside-");
    makeFile(join(root, "src", "app.ts"), "export const a = 1;\n");
    makeFile(join(root, "README.md"), "# Hi\n");
    makeFile(join(root, ".env"), "SECRET=1\n");
    mkdirSync(join(root, "src", "dir"), { recursive: true });
    makeFile(join(outside, "ext.ts"), "x\n");
    symlinkSync(join(outside, "ext.ts"), join(root, "escape.ts"));

    const res = await checkProjectFilesExist(root, [
      "src/app.ts",
      "README.md",
      "Next.js",
      "missing.ts",
      "src/dir",
      ".env",
      "../ext.ts",
      "/etc/passwd",
      "escape.ts",
    ]);
    expect(res).toEqual({
      "src/app.ts": true,
      "README.md": true,
      "Next.js": false,
      "missing.ts": false,
      "src/dir": false,
      ".env": false,
      "../ext.ts": false,
      "/etc/passwd": false,
      "escape.ts": false,
    });
  });
});
