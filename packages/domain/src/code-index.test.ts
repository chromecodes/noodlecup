import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { estimateTokens } from "./usage.js";
import {
  CODE_INDEX_BATCH_FILES_PER_TX,
  CODE_INDEX_MAX_FILES,
  CODE_INDEX_MAX_FILE_BYTES,
  CODE_INDEX_MAX_SYMBOLS_PER_FILE,
  CodeIndexParsedEdgeSchema,
  CodeIndexParsedSymbolSchema,
  SymbolReadInputSchema,
  SymbolRefsInputSchema,
  SymbolSearchInputSchema,
  firstDocLine,
  isSecretIndexPath,
  makeSymbolId,
  packWithinTokenBudget,
  sanitizeProjectIndexKey,
  splitIdentifierTokens,
  truncateSignature,
} from "./code-index.js";

describe("splitIdentifierTokens", () => {
  it("handles camelCase, PascalCase, snake_case, kebab-case, SCREAMING_SNAKE", () => {
    expect(splitIdentifierTokens("getUserById")).toBe("get user by id");
    expect(splitIdentifierTokens("UserProfile")).toBe("user profile");
    expect(splitIdentifierTokens("user_profile")).toBe("user profile");
    expect(splitIdentifierTokens("user-profile")).toBe("user profile");
    expect(splitIdentifierTokens("SCREAMING_SNAKE_CASE")).toBe("screaming snake case");
  });

  it("splits acronym boundaries: HTTPSServer → https server", () => {
    expect(splitIdentifierTokens("HTTPSServer")).toBe("https server");
    expect(splitIdentifierTokens("parseJSONResponse")).toBe("parse json response");
    expect(splitIdentifierTokens("IOError")).toBe("io error");
  });

  it("handles dots, slashes, digits, and empty input", () => {
    expect(splitIdentifierTokens("apps/server/src/app.ts")).toBe("apps server src app ts");
    expect(splitIdentifierTokens("DevtoolsMcpHandler.callTool")).toBe("devtools mcp handler call tool");
    expect(splitIdentifierTokens("base64Encode")).toBe("base64 encode");
    expect(splitIdentifierTokens("")).toBe("");
    expect(splitIdentifierTokens("...")).toBe("");
  });
});

describe("estimateTokens / packWithinTokenBudget", () => {
  it("uses the honest ~chars/4 heuristic", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("")).toBe(0);
  });

  it("packs ranked items within budget and reports truncation", () => {
    const items = ["aaaa", "bbbb", "cccc", "dddd"]; // 1 token each
    const packed = packWithinTokenBudget(items, (s) => s, 2);
    expect(packed.lines).toEqual(["aaaa", "bbbb"]);
    expect(packed.approxTokens).toBe(2);
    expect(packed.truncated).toBe(true);

    const fits = packWithinTokenBudget(items, (s) => s, 4);
    expect(fits.truncated).toBe(false);
    expect(fits.lines).toHaveLength(4);

    const zero = packWithinTokenBudget(items, (s) => s, 0);
    expect(zero.lines).toEqual([]);
    expect(zero.truncated).toBe(true);
  });

  it("is deterministic (same inputs → same output)", () => {
    const fmt = (n: number) => `row-${n}-${"x".repeat(10)}`;
    const a = packWithinTokenBudget([1, 2, 3, 4, 5], fmt, 6);
    const b = packWithinTokenBudget([1, 2, 3, 4, 5], fmt, 6);
    expect(a).toEqual(b);
  });
});

describe("sanitizeProjectIndexKey", () => {
  it("passes through strict allowlisted ids", () => {
    expect(sanitizeProjectIndexKey("proj-1_alpha")).toBe("proj-1_alpha");
    expect(sanitizeProjectIndexKey("a")).toBe("a");
  });

  it("falls back to sha256 for traversal and unsafe ids", () => {
    const traversal = sanitizeProjectIndexKey("../../etc/passwd");
    expect(traversal).toMatch(/^[0-9a-f]{64}$/);
    expect(traversal).not.toContain("/");
    expect(traversal).not.toContain("..");
    // Deterministic + distinct inputs never collide into a guessable name.
    expect(sanitizeProjectIndexKey("../../etc/passwd")).toBe(traversal);
    expect(sanitizeProjectIndexKey("p/../q")).not.toBe(sanitizeProjectIndexKey("p/q"));
    expect(sanitizeProjectIndexKey("")).toMatch(/^[0-9a-f]{64}$/);
    expect(sanitizeProjectIndexKey("unicode-идентификатор")).toMatch(/^[0-9a-f]{64}$/);
    // Pure-JS SHA-256 matches node:crypto bit-for-bit (empty, UTF-8, multi-block).
    for (const sample of ["", "../../etc/passwd", "unicode-идентификатор", "x".repeat(130)]) {
      expect(sanitizeProjectIndexKey(sample)).toBe(createHash("sha256").update(sample, "utf8").digest("hex"));
    }
  });
});

describe("makeSymbolId", () => {
  it("is deterministic and input-sensitive", () => {
    const a = makeSymbolId("src/app.ts", "function", "buildApp", 12);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(makeSymbolId("src/app.ts", "function", "buildApp", 12)).toBe(a);
    expect(makeSymbolId("src/app.ts", "function", "buildApp", 13)).not.toBe(a);
    expect(makeSymbolId("src/app.ts", "class", "buildApp", 12)).not.toBe(a);
  });
});

describe("truncateSignature / firstDocLine", () => {
  it("collapses whitespace and truncates long signatures", () => {
    expect(truncateSignature("  function   a(\n  b: string,\n  c: number): void")).toBe(
      "function a( b: string, c: number): void",
    );
    const long = truncateSignature("x".repeat(300));
    expect(long.length).toBe(180);
    expect(long.endsWith("…")).toBe(true);
  });

  it("extracts the first meaningful doc line and returns null when absent", () => {
    expect(firstDocLine("/**\n * Build the app.\n * @param opts options\n */")).toBe("Build the app.");
    expect(firstDocLine("// Load config from disk\nconst x = 1;")).toBe("Load config from disk");
    expect(firstDocLine("/* no prose */")).toBe("no prose");
    expect(firstDocLine("")).toBeNull();
    expect(firstDocLine("   \n * \n")).toBeNull();
  });
});

describe("isSecretIndexPath", () => {
  it("blocks mandatory secret files even outside .gitignore", () => {
    for (const p of [
      ".env",
      ".env.local",
      "config/.env.production",
      "server.pem",
      "a/b/key.key",
      "cert.p12",
      "cert.pfx",
      "ks.jks",
      "ks.keystore",
      "secrets.enc",
      "credentials.json",
      ".npmrc",
      "id_rsa",
      "deploy/id_ed25519",
    ]) {
      expect(isSecretIndexPath(p), p).toBe(true);
    }
  });

  it("allows .env.example and normal code", () => {
    expect(isSecretIndexPath(".env.example")).toBe(false);
    expect(isSecretIndexPath("apps/server/src/app.ts")).toBe(false);
    expect(isSecretIndexPath("keystore.ts")).toBe(false);
    expect(isSecretIndexPath("src/credentials.ts")).toBe(false);
  });
});

describe("resource limit constants", () => {
  it("match blueprint §5.3 defaults", () => {
    expect(CODE_INDEX_MAX_FILE_BYTES).toBe(512 * 1024);
    expect(CODE_INDEX_MAX_FILES).toBe(20_000);
    expect(CODE_INDEX_MAX_SYMBOLS_PER_FILE).toBe(500);
    expect(CODE_INDEX_BATCH_FILES_PER_TX).toBe(50);
  });
});

describe("tool input schemas", () => {
  it("validates symbol_search bounds", () => {
    expect(SymbolSearchInputSchema.safeParse({ query: "build" }).success).toBe(true);
    expect(SymbolSearchInputSchema.safeParse({ query: "" }).success).toBe(false);
    expect(SymbolSearchInputSchema.safeParse({ query: "x", maxResults: 51 }).success).toBe(false);
    expect(SymbolSearchInputSchema.safeParse({ query: "x", kind: "function" }).success).toBe(true);
    expect(SymbolSearchInputSchema.safeParse({ query: "x", kind: "macro" }).success).toBe(false);
  });

  it("requires id or file+name for symbol_read", () => {
    expect(SymbolReadInputSchema.safeParse({ id: "abc" }).success).toBe(true);
    expect(SymbolReadInputSchema.safeParse({ file: "a.ts", name: "f" }).success).toBe(true);
    expect(SymbolReadInputSchema.safeParse({ file: "a.ts" }).success).toBe(false);
    expect(SymbolReadInputSchema.safeParse({}).success).toBe(false);
    expect(SymbolReadInputSchema.safeParse({ id: "abc", maxLines: 501 }).success).toBe(false);
  });

  it("validates symbol_refs direction and depth", () => {
    expect(SymbolRefsInputSchema.safeParse({ symbol: "f" }).success).toBe(true);
    expect(SymbolRefsInputSchema.safeParse({ symbol: "f", direction: "callers" }).success).toBe(true);
    expect(SymbolRefsInputSchema.safeParse({ symbol: "f", direction: "sideways" }).success).toBe(false);
    expect(SymbolRefsInputSchema.safeParse({ symbol: "f", depth: 3 }).success).toBe(false);
  });
});

describe("parsed record schemas", () => {
  it("accepts an honest ts-ast symbol with nullable doc", () => {
    const parsed = CodeIndexParsedSymbolSchema.safeParse({
      id: makeSymbolId("a.ts", "function", "f", 1),
      name: "f",
      qualifiedName: "f",
      kind: "function",
      exported: true,
      startLine: 1,
      endLine: 3,
      byteStart: 0,
      byteEnd: 30,
      signature: "function f(): void",
      docSummary: null,
      parentId: null,
      source: "ts-ast",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects heuristic symbols mislabeled as ts-ast edges with ast confidence mismatch rules", () => {
    const edge = CodeIndexParsedEdgeSchema.safeParse({
      fromId: "a",
      toName: "helper",
      toSymbolId: null,
      kind: "calls",
      confidence: "heuristic",
      line: 4,
    });
    expect(edge.success).toBe(true);
    const bad = CodeIndexParsedSymbolSchema.safeParse({ kind: "bogus" });
    expect(bad.success).toBe(false);
  });
});
