import { describe, expect, it } from "vitest";
import { normalizeProjectFilesResponse } from "./projectFiles.js";

describe("normalizeProjectFilesResponse", () => {
  it("normalizes canonical server { files: string[], truncated } payloads", () => {
    const result = normalizeProjectFilesResponse({
      files: ["README.md", "apps/console/src/App.tsx", "packages\\domain\\src\\index.ts"],
      truncated: false,
    });
    expect(result).toEqual([
      { path: "README.md", name: "README.md" },
      { path: "apps/console/src/App.tsx", name: "App.tsx" },
      { path: "packages\\domain\\src\\index.ts", name: "index.ts" },
    ]);
  });

  it("passes through already-structured ProjectFileEntry arrays", () => {
    const result = normalizeProjectFilesResponse([
      { path: "src", name: "src", isDirectory: true },
      { path: "src/index.ts", name: "index.ts" },
    ]);
    expect(result).toEqual([
      { path: "src", name: "src", isDirectory: true },
      { path: "src/index.ts", name: "index.ts" },
    ]);
  });

  it("normalizes raw string arrays and ignores invalid entries", () => {
    const result = normalizeProjectFilesResponse(["", "   ", "a/b.ts", null, 42, { name: "missing-path" }]);
    expect(result).toEqual([{ path: "a/b.ts", name: "b.ts" }]);
  });

  it("returns an empty array for null, undefined, or unexpected objects", () => {
    expect(normalizeProjectFilesResponse(null)).toEqual([]);
    expect(normalizeProjectFilesResponse(undefined)).toEqual([]);
    expect(normalizeProjectFilesResponse({ truncated: true })).toEqual([]);
    expect(normalizeProjectFilesResponse("oops")).toEqual([]);
  });
});
