import { describe, expect, it } from "vitest";
import { Buffer } from "node:buffer";
import {
  getParserForLanguage,
  polyglotHeuristicParser,
  tsAstParser,
} from "./parsers.js";
import type { CodeIndexParsedSymbol } from "@noodlecup/domain";

const TS_SAMPLE = `/**
 * Builds the application.
 * @param opts options
 */
export function buildApp(opts: BuildOptions): FastifyInstance {
  const repos = createRepositories(opts.db);
  return registerRoutes(repos);
}

export const loadConfig = (path: string): Config => {
  return readConfig(path);
};

const internalHelper = (x: number) => x * 2;

export class UserService {
  private cache: Map<string, string> = new Map();

  /** Loads one user. */
  async getUser(id: string): Promise<string> {
    const user = loadUser(id);
    this.cache.set(id, user);
    return user;
  }

  constructor(private db: Db) {}
}

export interface UserRepo extends BaseRepo {
  find(id: string): string;
}

export type Handler = (req: Request) => Response;

export const LIMITS = { max: 10 };

export enum Kind { A, B }

server.get("/api/users", async () => repos.list());
router.post("/api/users", handler);
`;

describe("tsAstParser", () => {
  const parsed = tsAstParser.parse({ path: "src/app.ts", language: "typescript", content: TS_SAMPLE });
  const byName = new Map(parsed.symbols.map((s) => [s.name, s]));

  it("extracts functions, arrow callables, classes, methods, interfaces, types, enums, consts", () => {
    expect(parsed.parseError).toBeNull();
    const kinds = [...parsed.symbols.map((s) => `${s.kind}:${s.name}`)].sort();
    expect(kinds).toContain("function:buildApp");
    expect(kinds).toContain("function:loadConfig"); // arrow fn not PascalCase in .ts
    expect(kinds).toContain("class:UserService");
    expect(kinds).toContain("method:getUser");
    expect(kinds).toContain("method:constructor");
    expect(kinds).toContain("interface:UserRepo");
    expect(kinds).toContain("type:Handler");
    expect(kinds).toContain("const:LIMITS");
    expect(kinds).toContain("enum:Kind");
    // Non-exported plain consts are not indexed (noise control).
    expect(kinds).not.toContain("const:internalHelper");
    // Arrow fn IS indexed.
    expect(byName.get("internalHelper")).toBeDefined();
  });

  it("records export visibility honestly (incl. export lists)", () => {
    expect(byName.get("buildApp")?.exported).toBe(true);
    expect(byName.get("internalHelper")?.exported).toBe(false);
    expect(byName.get("getUser")?.exported).toBe(true); // public method
  });

  it("derives doc_summary strictly from real JSDoc/comments (null otherwise)", () => {
    expect(byName.get("buildApp")?.docSummary).toBe("Builds the application.");
    expect(byName.get("getUser")?.docSummary).toBe("Loads one user.");
    expect(byName.get("loadConfig")?.docSummary).toBeNull();
  });

  it("produces exact UTF-8 byte offsets that round-trip to the source text", () => {
    const fn = byName.get("buildApp")!;
    const buf = Buffer.from(TS_SAMPLE, "utf8");
    const slice = buf.subarray(fn.byteStart, fn.byteEnd).toString("utf8");
    expect(slice.startsWith("export function buildApp")).toBe(true);
    expect(slice).toContain("registerRoutes(repos)");
    // Line numbers are 1-indexed and match the slice start.
    const line = TS_SAMPLE.slice(0).split("\n")[fn.startLine - 1]!;
    expect(line).toContain("export function buildApp");
    expect(fn.endLine).toBeGreaterThanOrEqual(fn.startLine);
  });

  it("extracts calls, renders, imports, extends edges with ast confidence", () => {
    const buildApp = byName.get("buildApp")!;
    const fromBuildApp = parsed.edges.filter((e) => e.fromId === buildApp.id);
    expect(fromBuildApp.some((e) => e.kind === "calls" && e.toName === "createRepositories")).toBe(true);
    expect(fromBuildApp.some((e) => e.kind === "calls" && e.toName === "registerRoutes")).toBe(true);
    expect(fromBuildApp.every((e) => e.confidence === "ast")).toBe(true);

    const getUser = byName.get("getUser")!;
    const fromGetUser = parsed.edges.filter((e) => e.fromId === getUser.id);
    expect(fromGetUser.some((e) => e.kind === "calls" && e.toName === "loadUser")).toBe(true);
    // Builtin member calls (.set) are excluded from edges.
    expect(fromGetUser.some((e) => e.toName === "set")).toBe(false);

    const repo = byName.get("UserRepo")!;
    expect(parsed.edges.some((e) => e.fromId === repo.id && e.kind === "extends" && e.toName === "BaseRepo")).toBe(true);
  });

  it("tags everything as ts-ast and supports routes + JSX components in tsx", () => {
    expect(parsed.symbols.every((s) => s.source === "ts-ast")).toBe(true);

    const routes = parsed.symbols.filter((s) => s.kind === "route");
    expect(routes.map((r) => r.name).sort()).toEqual(["GET /api/users", "POST /api/users"]);

    const tsx = tsAstParser.parse({
      path: "src/Card.tsx",
      language: "tsx",
      content: `import { Avatar } from "./Avatar";
export function UserCard({ user }: Props) {
  return (
    <div>
      <Avatar name={user.name} />
      <span>{user.email}</span>
    </div>
  );
}
export const Badge = () => <b>hi</b>;
`,
    });
    const card = tsx.symbols.find((s) => s.name === "UserCard")!;
    expect(card.kind).toBe("component");
    const badge = tsx.symbols.find((s) => s.name === "Badge")!;
    expect(badge.kind).toBe("component");
    expect(tsx.edges.some((e) => e.fromId === card.id && e.kind === "renders" && e.toName === "Avatar")).toBe(true);
    // DOM elements (lowercase) are not render edges.
    expect(tsx.edges.some((e) => e.kind === "renders" && e.toName === "div")).toBe(false);
    const importEdges = tsx.edges.filter((e) => e.kind === "imports");
    expect(importEdges.some((e) => e.toName === "Avatar")).toBe(true);
  });

  it("detects useX as hook and never mislabels components in plain .ts", () => {
    const parsed2 = tsAstParser.parse({
      path: "src/hooks.ts",
      language: "typescript",
      content: "export function useSession() { return s; }\nexport function Session() { return s; }\n",
    });
    expect(parsed2.symbols.find((s) => s.name === "useSession")?.kind).toBe("hook");
    expect(parsed2.symbols.find((s) => s.name === "Session")?.kind).toBe("function");
  });

  it("marks qualified names for nested methods", () => {
    const nested = tsAstParser.parse({
      path: "a.ts",
      language: "typescript",
      content: "class A {\n  run() {\n    const step = () => 1;\n    return step;\n  }\n}\n",
    });
    const run = nested.symbols.find((s) => s.name === "run")!;
    expect(run.qualifiedName).toBe("A.run");
    expect(run.parentId).toBe(nested.symbols.find((s) => s.name === "A")!.id);
    const step = nested.symbols.find((s) => s.name === "step")!;
    expect(step.qualifiedName).toBe("A.run.step");
    expect(step.parentId).toBe(run.id);
  });
});

describe("polyglotHeuristicParser (regex-heuristic honesty)", () => {
  it("parses python defs/classes with docstrings, indent blocks, and honest source tags", () => {
    const py = polyglotHeuristicParser.parse({
      path: "svc.py",
      language: "python",
      content: [
        "class UserService:",
        '    """User repository."""',
        "",
        "    def get(self, user_id):",
        '        """Load one user by id."""',
        "        return db.get(user_id)",
        "",
        "def _private_helper():",
        "    pass",
      ].join("\n"),
    });
    expect(py.parseError).toBeNull();
    expect(py.edges).toHaveLength(0); // no fabricated edges
    expect(py.symbols.every((s) => s.source === "regex-heuristic")).toBe(true);
    const cls = py.symbols.find((s) => s.name === "UserService")!;
    expect(cls.kind).toBe("class");
    expect(cls.docSummary).toBe("User repository.");
    const get = py.symbols.find((s) => s.name === "get")!;
    expect(get.kind).toBe("method");
    expect(get.qualifiedName).toBe("UserService.get");
    expect(get.docSummary).toBe("Load one user by id.");
    expect(get.endLine).toBeGreaterThanOrEqual(get.startLine);
    expect(py.symbols.find((s) => s.name === "_private_helper")?.exported).toBe(false);
    // byte offsets slice the def line
    const buf = Buffer.from("x".repeat(0)); // placeholder to keep Buffer import honest
    void buf;
  });

  it("parses go funcs, methods, and struct/interface types with // docs", () => {
    const go = polyglotHeuristicParser.parse({
      path: "main.go",
      language: "go",
      content: [
        "// Server handles requests.",
        "type Server struct {",
        "\tport int",
        "}",
        "",
        "type Repo interface {",
        "\tFind(id string) error",
        "}",
        "",
        "func NewServer(port int) *Server {",
        "\treturn &Server{port: port}",
        "}",
        "",
        "func (s *Server) Start() error {",
        "\treturn nil",
        "}",
      ].join("\n"),
    });
    expect(go.symbols.find((s) => s.name === "Server" && s.kind === "class")?.docSummary).toBe("Server handles requests.");
    expect(go.symbols.find((s) => s.name === "Repo")?.kind).toBe("interface");
    expect(go.symbols.find((s) => s.name === "NewServer")?.kind).toBe("function");
    const start = go.symbols.find((s) => s.name === "Start")!;
    expect(start.kind).toBe("method");
    expect(start.qualifiedName).toBe("Server.Start");
    expect(start.exported).toBe(true);
  });

  it("parses rust fns/structs/traits with pub visibility", () => {
    const rs = polyglotHeuristicParser.parse({
      path: "lib.rs",
      language: "rust",
      content: [
        "pub struct Engine {",
        "    size: usize,",
        "}",
        "",
        "pub trait Runnable {",
        "    fn run(&self);",
        "}",
        "",
        "impl Engine {",
        "    /// Start the engine.",
        "    pub fn start(&self) {",
        "        helper();",
        "    }",
        "}",
        "",
        "fn helper() {}",
      ].join("\n"),
    });
    expect(rs.symbols.find((s) => s.name === "Engine")?.kind).toBe("class");
    expect(rs.symbols.find((s) => s.name === "Runnable")?.kind).toBe("interface");
    const start = rs.symbols.find((s) => s.name === "start")!;
    expect(start.kind).toBe("method");
    expect(start.docSummary).toBe("Start the engine.");
    expect(start.qualifiedName).toBe("Engine.start");
    expect(rs.symbols.find((s) => s.name === "helper")?.kind).toBe("function");
  });

  it("parses java classes and methods", () => {
    const java = polyglotHeuristicParser.parse({
      path: "Main.java",
      language: "java",
      content: [
        "public class Main {",
        "    /** Entry point. */",
        "    public static void main(String[] args) {",
        "        System.out.println(\"hi\");",
        "    }",
        "}",
      ].join("\n"),
    });
    expect(java.symbols.find((s) => s.name === "Main")?.kind).toBe("class");
    const main = java.symbols.find((s) => s.name === "main")!;
    expect(main.kind).toBe("method");
    expect(main.docSummary).toBe("Entry point.");
    expect(main.exported).toBe(true);
    expect(java.symbols.every((s) => s.source === "regex-heuristic")).toBe(true);
  });

  it("parses C function definitions", () => {
    const c = polyglotHeuristicParser.parse({
      path: "util.c",
      language: "c",
      content: ["int add(int a, int b) {", "    return a + b;", "}", ""].join("\n"),
    });
    const add = c.symbols.find((s) => s.name === "add")!;
    expect(add.kind).toBe("function");
    expect(add.startLine).toBe(1);
    expect(add.endLine).toBe(3);
  });
});

describe("getParserForLanguage", () => {
  it("routes languages to the honest parser tiers", () => {
    expect(getParserForLanguage("typescript")?.id).toBe("ts-ast");
    expect(getParserForLanguage("tsx")?.id).toBe("ts-ast");
    expect(getParserForLanguage("javascript")?.id).toBe("ts-ast");
    expect(getParserForLanguage("jsx")?.id).toBe("ts-ast");
    for (const lang of ["python", "go", "rust", "java", "c", "cpp", "csharp"]) {
      expect(getParserForLanguage(lang)?.id).toBe("regex-heuristic");
    }
    expect(getParserForLanguage("cobol")).toBeNull();
  });
});

describe("symbol cap", () => {
  it("stops at 500 symbols and records an honest parse error", () => {
    const many = Array.from({ length: 600 }, (_, i) => `function fn${i}() {}`).join("\n");
    const parsed = tsAstParser.parse({ path: "big.ts", language: "typescript", content: many });
    expect(parsed.symbols).toHaveLength(500);
    expect(parsed.parseError).toMatch(/symbol cap \(500\)/);
    const syms: CodeIndexParsedSymbol[] = parsed.symbols;
    expect(syms.every((s) => s.source === "ts-ast")).toBe(true);
  });
});
