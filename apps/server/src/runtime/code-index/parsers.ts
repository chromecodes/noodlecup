/**
 * Symbol parsers for the Code Symbol Index (blueprint §7.3): the exact
 * TypeScript-compiler-API parser for TS/JS/TSX/JSX (source `"ts-ast"`, edge
 * confidence `"ast"`) and the honest regex-heuristic polyglot baseline for
 * Python/Go/Rust/Java/C/C++/C# (source `"regex-heuristic"` — never presented
 * as compiler-exact).
 *
 * `doc_summary` comes strictly from real JSDoc/docstring/leading comments
 * (`null` when absent — zero LLM-fabricated descriptions). Byte offsets are
 * UTF-8 (0-indexed start, exclusive end) so `symbol_read` can O(1)-slice the
 * real file.
 */
import { Buffer } from "node:buffer";
import ts from "typescript";
import {
  CODE_INDEX_MAX_SYMBOLS_PER_FILE,
  firstDocLine,
  makeSymbolId,
  truncateSignature,
  type CodeIndexParsedEdge,
  type CodeIndexParsedFile,
  type CodeIndexParsedSymbol,
  type CodeSymbolKind,
  type SymbolParser,
} from "@noodlecup/domain";

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/** Languages handled exactly by the TypeScript compiler API parser. */
export const TS_PARSER_LANGUAGES = ["typescript", "tsx", "javascript", "jsx"] as const;
/** Languages handled by the polyglot regex-heuristic baseline parser. */
export const POLYGLOT_PARSER_LANGUAGES = ["python", "go", "rust", "java", "c", "cpp", "csharp"] as const;

export const tsAstParser: SymbolParser = {
  id: "ts-ast",
  languages: TS_PARSER_LANGUAGES,
  parse: parseTsLike,
};

export const polyglotHeuristicParser: SymbolParser = {
  id: "regex-heuristic",
  languages: POLYGLOT_PARSER_LANGUAGES,
  parse: parsePolyglot,
};

/** Pick the parser for a language tag; null when the language is not indexed. */
export function getParserForLanguage(language: string): SymbolParser | null {
  if ((TS_PARSER_LANGUAGES as readonly string[]).includes(language)) return tsAstParser;
  if ((POLYGLOT_PARSER_LANGUAGES as readonly string[]).includes(language)) return polyglotHeuristicParser;
  return null;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** UTF-8 byte offset of every UTF-16 code-unit index (+1 sentinel slot). */
export function buildByteOffsets(content: string): Int32Array {
  const offsets = new Int32Array(content.length + 1);
  let byte = 0;
  for (let i = 0; i < content.length; i += 1) {
    offsets[i] = byte;
    const code = content.charCodeAt(i);
    const prev = i > 0 ? content.charCodeAt(i - 1) : 0;
    if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      // Low surrogate already counted with its high surrogate.
      continue;
    }
    if (code < 0x80) byte += 1;
    else if (code < 0x800) byte += 2;
    else if (code >= 0xd800 && code <= 0xdbff) byte += 4; // pair (or honest over-count for lone highs)
    else byte += 3;
  }
  offsets[content.length] = byte;
  return offsets;
}

/** UTF-8 byte offsets of every line start (`content.split("\n")` layout). */
export function buildLineStartBytes(lines: readonly string[]): Int32Array {
  const starts = new Int32Array(lines.length + 1);
  let byte = 0;
  for (let i = 0; i < lines.length; i += 1) {
    starts[i] = byte;
    byte += Buffer.byteLength(lines[i]!, "utf8") + 1; // + the "\n"
  }
  starts[lines.length] = byte;
  return starts;
}

/** Extract the doc summary strictly from real leading comments. */
export function extractLeadingDoc(content: string, fullStart: number, start: number): string | null {
  const trivia = content.slice(fullStart, start);
  const jsdocs = trivia.match(/\/\*\*[\s\S]*?\*\//g);
  if (jsdocs && jsdocs.length > 0) return firstDocLine(jsdocs[jsdocs.length - 1]!);
  const lines = trivia.split(/\r?\n/);
  const commentLines: string[] = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const t = lines[i]!.trim();
    if (t.startsWith("//")) commentLines.unshift(t);
    else break; // comment must sit directly above the declaration
  }
  if (commentLines.length === 0) return null;
  return firstDocLine(commentLines.join("\n"));
}

// ---------------------------------------------------------------------------
// TS/JS/TSX/JSX — exact TypeScript compiler API parse
// ---------------------------------------------------------------------------

function scriptKindFor(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(mts|cts)$/.test(path)) return ts.ScriptKind.TS;
  if (/\.(mjs|cjs)$/.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Hook = `useX`; component = PascalCase in a TSX/JSX file; else function. */
function classifyCallable(name: string, path: string): CodeSymbolKind {
  if (/^use[A-Z0-9]/.test(name)) return "hook";
  if (/^[A-Z]/.test(name) && (path.endsWith(".tsx") || path.endsWith(".jsx"))) return "component";
  return "function";
}

/** Conventional route receiver names (Fastify/Express/Koa style registrations). */
const ROUTE_RECEIVERS = new Set(["app", "server", "router", "fastify", "api", "instance", "route"]);
const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "all"]);

/** Standard-library member calls excluded from `calls` edges (keep refs meaningful). */
const BUILTIN_MEMBER_NAMES = new Set([
  "push", "pop", "shift", "unshift", "slice", "splice", "map", "filter", "reduce", "reduceRight",
  "forEach", "find", "findIndex", "findLast", "findLastIndex", "some", "every", "includes",
  "indexOf", "lastIndexOf", "join", "split", "trim", "trimStart", "trimEnd", "replace",
  "replaceAll", "toLowerCase", "toUpperCase", "toLocaleLowerCase", "toLocaleUpperCase", "charAt",
  "charCodeAt", "codePointAt", "concat", "flat", "flatMap", "sort", "reverse", "keys", "values",
  "entries", "has", "hasOwnProperty", "get", "set", "delete", "clear", "add", "then", "catch",
  "finally", "bind", "call", "apply", "toString", "toLocaleString", "toJSON", "padStart",
  "padEnd", "repeat", "match", "matchAll", "test", "exec", "substring", "substr", "startsWith",
  "endsWith", "at", "fill", "copyWithin", "of", "from", "fromEntries", "assign", "stringify",
  "parse", "now", "round", "floor", "ceil", "abs", "min", "max", "random", "next", "return",
]);

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return (
    ts.getModifiers(node)?.some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DefaultKeyword,
    ) ?? false
  );
}

function hasAnyModifier(node: ts.Node, kinds: readonly ts.SyntaxKind[]): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return ts.getModifiers(node)?.some((m) => kinds.includes(m.kind)) ?? false;
}

interface StackEntry {
  id: string;
  name: string;
}

function parseTsLike(input: { path: string; language: string; content: string }): CodeIndexParsedFile {
  const { content, path } = input;
  try {
    const sf = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, scriptKindFor(path));
    const byteOffsets = buildByteOffsets(content);
    const symbols: CodeIndexParsedSymbol[] = [];
    const edges: CodeIndexParsedEdge[] = [];
    const edgeSeen = new Set<string>();
    let capped = false;

    // Pre-pass: `export { a, b as c }` lists (re-exports with no specifier)
    // and top-level ES module imports (mapped to symbols that reference them).
    const exportedNames = new Set<string>();
    const moduleImports = new Map<string, { importedName: string; line: number }>();
    const collectExportNames = (node: ts.Node): void => {
      if (
        ts.isExportDeclaration(node) &&
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        !node.moduleSpecifier
      ) {
        for (const el of node.exportClause.elements) exportedNames.add(el.name.text);
      } else if (ts.isImportDeclaration(node) && node.importClause) {
        const line = lineOf(node.getStart(sf));
        if (node.importClause.name) {
          moduleImports.set(node.importClause.name.text, { importedName: node.importClause.name.text, line });
        }
        const bindings = node.importClause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            moduleImports.set(el.name.text, { importedName: el.propertyName?.text ?? el.name.text, line });
          }
        } else if (bindings && ts.isNamespaceImport(bindings)) {
          moduleImports.set(bindings.name.text, { importedName: bindings.name.text, line });
        }
      }
      ts.forEachChild(node, collectExportNames);
    };
    const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;
    collectExportNames(sf);

    const addEdge = (
      fromId: string,
      toName: string,
      kind: CodeIndexParsedEdge["kind"],
      confidence: CodeIndexParsedEdge["confidence"],
      line: number,
    ): void => {
      if (!toName || capped) return;
      const key = `${fromId}|${kind}|${toName}`;
      if (edgeSeen.has(key)) return;
      edgeSeen.add(key);
      edges.push({ fromId, toName, toSymbolId: null, kind, confidence, line });
    };

    const pushSymbol = (
      node: ts.Node,
      name: string,
      kind: CodeSymbolKind,
      exported: boolean,
      stack: readonly StackEntry[],
    ): CodeIndexParsedSymbol | null => {
      if (capped) return null;
      if (symbols.length >= CODE_INDEX_MAX_SYMBOLS_PER_FILE) {
        capped = true;
        return null;
      }
      const qual = [...stack.map((s) => s.name), name].join(".");
      const start = node.getStart(sf);
      const end = node.getEnd();
      const startLine = lineOf(start);
      const endLine = lineOf(end);
      const symbol: CodeIndexParsedSymbol = {
        id: makeSymbolId(path, kind, qual, startLine),
        name,
        qualifiedName: qual,
        kind,
        exported,
        startLine,
        endLine,
        byteStart: byteOffsets[start]!,
        byteEnd: byteOffsets[end]!,
        signature: signatureOf(node),
        docSummary: extractLeadingDoc(content, node.getFullStart(), start),
        parentId: stack.length > 0 ? stack[stack.length - 1]!.id : null,
        source: "ts-ast",
      };
      symbols.push(symbol);
      return symbol;
    };

    const signatureOf = (node: ts.Node): string => {
      const body = (node as Partial<ts.FunctionLikeDeclaration>).body;
      let end = body ? body.getStart(sf) : node.getEnd();
      if (!body) {
        const text = node.getText(sf);
        const brace = text.indexOf("{");
        if (brace > 0) end = node.getStart(sf) + brace;
      }
      return truncateSignature(content.slice(node.getStart(sf), end));
    };

    const isRouteCall = (node: ts.CallExpression): boolean => {
      const expr = node.expression;
      if (!ts.isPropertyAccessExpression(expr) || !ts.isIdentifier(expr.expression)) return false;
      if (!ROUTE_METHODS.has(expr.name.text)) return false;
      if (!ROUTE_RECEIVERS.has(expr.expression.text)) return false;
      const first = node.arguments[0];
      return first !== undefined && ts.isStringLiteral(first) && first.text.startsWith("/");
    };

    const calleeName = (expr: ts.LeftHandSideExpression): string | null => {
      if (ts.isIdentifier(expr)) return expr.text;
      if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) return expr.name.text;
      return null;
    };

    const visit = (node: ts.Node, stack: readonly StackEntry[]): void => {
      if (capped) return;

      if (ts.isCallExpression(node)) {
        const from = stack.length > 0 ? stack[stack.length - 1]!.id : null;
        if (isRouteCall(node)) {
          const path2 = (node.arguments[0] as ts.StringLiteral).text;
          const method = (node.expression as ts.PropertyAccessExpression).name.text.toUpperCase();
          const name = `${method} ${path2}`;
          if (!capped && symbols.length < CODE_INDEX_MAX_SYMBOLS_PER_FILE) {
            const qual = [...stack.map((s) => s.name), name].join(".");
            const start = node.getStart(sf);
            const startLine = lineOf(start);
            symbols.push({
              id: makeSymbolId(path, "route", qual, startLine),
              name,
              qualifiedName: qual,
              kind: "route",
              exported: false,
              startLine,
              endLine: lineOf(node.getEnd()),
              byteStart: byteOffsets[start]!,
              byteEnd: byteOffsets[node.getEnd()]!,
              signature: truncateSignature(node.getText(sf)),
              docSummary: extractLeadingDoc(content, node.getFullStart(), start),
              parentId: stack.length > 0 ? stack[stack.length - 1]!.id : null,
              source: "ts-ast",
            });
          }
        } else if (from) {
          const isMemberCall = ts.isPropertyAccessExpression(node.expression);
          const target = calleeName(node.expression);
          if (target && (!isMemberCall || !BUILTIN_MEMBER_NAMES.has(target))) {
            addEdge(from, target, "calls", "ast", lineOf(node.getStart(sf)));
          }
        }
      } else if (ts.isNewExpression(node)) {
        const from = stack.length > 0 ? stack[stack.length - 1]!.id : null;
        const target = node.expression ? calleeName(node.expression) : null;
        if (from && target && !BUILTIN_MEMBER_NAMES.has(target)) {
          addEdge(from, target, "calls", "ast", lineOf(node.getStart(sf)));
        }
      } else if (ts.isImportDeclaration(node)) {
        const from = stack.length > 0 ? stack[stack.length - 1]!.id : null;
        if (from && node.importClause) {
          const line = lineOf(node.getStart(sf));
          if (node.importClause.name) addEdge(from, node.importClause.name.text, "imports", "ast", line);
          const bindings = node.importClause.namedBindings;
          if (bindings && ts.isNamedImports(bindings)) {
            for (const el of bindings.elements) {
              addEdge(from, el.propertyName?.text ?? el.name.text, "imports", "ast", line);
            }
          } else if (bindings && ts.isNamespaceImport(bindings)) {
            addEdge(from, bindings.name.text, "imports", "ast", line);
          }
        }
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
        const from = stack.length > 0 ? stack[stack.length - 1]!.id : null;
        if (from) {
          const line = lineOf(node.getStart(sf));
          for (const el of node.exportClause.elements) {
            addEdge(from, el.propertyName?.text ?? el.name.text, "imports", "ast", line);
          }
        }
      } else if (ts.isIdentifier(node)) {
        const from = stack.length > 0 ? stack[stack.length - 1]!.id : null;
        if (from && moduleImports.has(node.text)) {
          const imp = moduleImports.get(node.text)!;
          addEdge(from, imp.importedName, "imports", "ast", imp.line);
        }
      } else if (
        (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
        ts.isIdentifier(node.tagName)
      ) {
        const from = stack.length > 0 ? stack[stack.length - 1]!.id : null;
        const tag = node.tagName.text;
        if (from && moduleImports.has(tag)) {
          const imp = moduleImports.get(tag)!;
          addEdge(from, imp.importedName, "imports", "ast", imp.line);
        }
        if (from && /^[A-Z]/.test(tag)) {
          addEdge(from, tag, "renders", "ast", lineOf(node.getStart(sf)));
        }
      } else if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
        if (node.name) {
          const name = node.name.text;
          const isInterface = ts.isInterfaceDeclaration(node);
          const kind: CodeSymbolKind = isInterface ? "interface" : "class";
          const exported = hasExportModifier(node) || exportedNames.has(name);
          const sym = pushSymbol(node, name, kind, exported, stack);
          if (sym && node.heritageClauses) {
            for (const clause of node.heritageClauses) {
              const edgeKind: CodeIndexParsedEdge["kind"] =
                clause.token === ts.SyntaxKind.ImplementsKeyword ? "implements" : "extends";
              for (const heritageType of clause.types) {
                if (ts.isIdentifier(heritageType.expression)) {
                  addEdge(sym.id, heritageType.expression.text, edgeKind, "ast", lineOf(clause.getStart(sf)));
                }
              }
            }
          }
          if (sym && !isInterface) {
            const memberStack = [...stack, { id: sym.id, name }];
            const methodBodies: Array<{ body: ts.Node; stack: StackEntry[] }> = [];
            for (const member of node.members) {
              if (
                (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
                member.name &&
                ts.isIdentifier(member.name)
              ) {
                const isPrivate = hasAnyModifier(member, [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword]);
                const ms = pushSymbol(member, member.name.text, "method", !isPrivate, memberStack);
                if (ms && member.body) methodBodies.push({ body: member.body, stack: [...memberStack, { id: ms.id, name: ms.name }] });
              } else if (ts.isConstructorDeclaration(member)) {
                const ms = pushSymbol(member, "constructor", "method", false, memberStack);
                if (ms && member.body) methodBodies.push({ body: member.body, stack: [...memberStack, { id: ms.id, name: "constructor" }] });
              }
            }
            // Property initializers + method bodies carry call/render edges.
            for (const member of node.members) {
              if (ts.isPropertyDeclaration(member) && member.initializer) visit(member.initializer, memberStack);
            }
            for (const m of methodBodies) visit(m.body, m.stack);
          }
          return;
        }
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        const name = node.name.text;
        const exported = hasExportModifier(node) || exportedNames.has(name);
        const kind = classifyCallable(name, path);
        const sym = pushSymbol(node, name, kind, exported, stack);
        if (sym && node.body) {
          visit(node.body, [...stack, { id: sym.id, name }]);
        }
        return;
      } else if (ts.isVariableStatement(node)) {
        const stmtExported = hasExportModifier(node);
        for (const decl of node.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) continue;
          const name = decl.name.text;
          const init = decl.initializer;
          if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
            const kind = classifyCallable(name, path);
            const sym = pushSymbol(decl, name, kind, stmtExported || exportedNames.has(name), stack);
            if (sym && init.body) visit(init.body, [...stack, { id: sym.id, name }]);
          } else if (stmtExported || exportedNames.has(name)) {
            pushSymbol(decl, name, "const", true, stack);
            if (init) visit(init, stack);
          } else if (init) {
            visit(init, stack);
          }
        }
        return;
      } else if (ts.isTypeAliasDeclaration(node)) {
        const name = node.name.text;
        pushSymbol(node, name, "type", hasExportModifier(node) || exportedNames.has(name), stack);
        return;
      } else if (ts.isEnumDeclaration(node)) {
        const name = node.name.text;
        pushSymbol(node, name, "enum", hasExportModifier(node) || exportedNames.has(name), stack);
        return;
      } else if (ts.isModuleDeclaration(node) && node.body) {
        // Namespace/module: recurse without symbol creation (children keep own names).
        ts.forEachChild(node.body, (child) => visit(child, stack));
        return;
      }

      ts.forEachChild(node, (child) => visit(child, stack));
    };

    visit(sf, []);
    return {
      symbols,
      edges,
      parseError: capped ? `symbol cap (${CODE_INDEX_MAX_SYMBOLS_PER_FILE}) reached; file truncated in index` : null,
    };
  } catch (err) {
    return { symbols: [], edges: [], parseError: err instanceof Error ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------------------
// Polyglot baseline — honest regex heuristics (Python/Go/Rust/Java/C/C++/C#)
// ---------------------------------------------------------------------------

interface ParsedLine {
  text: string;
  indent: number;
}

function toParsedLines(content: string): ParsedLine[] {
  return content.split("\n").map((text) => ({
    text,
    indent: text.replace(/\t/g, "    ").search(/\S/),
  }));
}

function exportedFromName(name: string): boolean {
  return /^[A-Z]/.test(name); // go-style convention; per-language rules override
}

function parsePolyglot(input: { path: string; language: string; content: string }): CodeIndexParsedFile {
  const { content, path, language } = input;
  try {
    const lines = toParsedLines(content);
    const lineStarts = buildLineStartBytes(lines.map((l) => l.text));
    const symbols: CodeIndexParsedSymbol[] = [];
    let capped = false;

    const addSymbol = (opts: {
      name: string;
      kind: CodeSymbolKind;
      exported: boolean;
      startLine: number; // 1-indexed
      endLine: number; // 1-indexed inclusive
      signature: string;
      docSummary: string | null;
      qualifiedName: string;
    }): void => {
      if (capped) return;
      if (symbols.length >= CODE_INDEX_MAX_SYMBOLS_PER_FILE) {
        capped = true;
        return;
      }
      const leading = /^\s*/.exec(lines[opts.startLine - 1]!.text)![0];
      const byteStart = lineStarts[opts.startLine - 1]! + Buffer.byteLength(leading, "utf8");
      const endText = lines[opts.endLine - 1]!.text;
      const byteEnd = lineStarts[opts.endLine - 1]! + Buffer.byteLength(endText, "utf8");
      symbols.push({
        id: makeSymbolId(path, opts.kind, opts.qualifiedName, opts.startLine),
        name: opts.name,
        qualifiedName: opts.qualifiedName,
        kind: opts.kind,
        exported: opts.exported,
        startLine: opts.startLine,
        endLine: opts.endLine,
        byteStart,
        byteEnd,
        signature: truncateSignature(opts.signature),
        docSummary: opts.docSummary,
        parentId: null,
        source: "regex-heuristic",
      });
    };

    const docsAbove = (idx: number, prefix: RegExp): string | null => {
      const collected: string[] = [];
      for (let i = idx - 1; i >= 0; i -= 1) {
        const t = lines[i]!.text.trim();
        if (prefix.test(t)) collected.unshift(t);
        else break;
      }
      return collected.length > 0 ? firstDocLine(collected.join("\n")) : null;
    };

    /** Brace-matching end line for `{`-delimited blocks (heuristic: strings not parsed). */
    const braceEndLine = (startIdx: number): number => {
      let depth = 0;
      let seen = false;
      for (let i = startIdx; i < lines.length; i += 1) {
        for (const ch of lines[i]!.text) {
          if (ch === "{") {
            depth += 1;
            seen = true;
          } else if (ch === "}") {
            depth -= 1;
          }
        }
        if (seen && depth <= 0) return i + 1; // 1-indexed inclusive
        if (!seen && lines[i]!.text.includes(";")) return i + 1; // declaration-only line
        if (i - startIdx > 400) return i + 1; // runaway guard
      }
      return Math.min(startIdx + 1, lines.length);
    };

    if (language === "python") {
      const classStack: Array<{ name: string; indent: number }> = [];
      for (let i = 0; i < lines.length; i += 1) {
        const { text, indent } = lines[i]!;
        if (text.trim() === "" || indent < 0) continue; // blank lines stay inside class blocks
        while (classStack.length > 0 && indent <= classStack[classStack.length - 1]!.indent) classStack.pop();
        const def = /^(?:\s*)async\s+def\s+([A-Za-z_]\w*)\s*\(/.exec(text) ?? /^(\s*)def\s+([A-Za-z_]\w*)\s*\(/.exec(text);
        const cls = /^\s*class\s+([A-Za-z_]\w*)/.exec(text);
        if (cls) {
          const name = cls[1]!;
          classStack.push({ name, indent });
          const end = pythonBlockEnd(lines, i);
          addSymbol({
            name,
            kind: "class",
            exported: !name.startsWith("_"),
            startLine: i + 1,
            endLine: end,
            signature: text.trim(),
            docSummary: pythonDocstring(lines, i + 1),
            qualifiedName: [...classStack.slice(0, -1).map((c) => c.name), name].join("."),
          });
          continue;
        }
        if (def) {
          const name = (def[2] ?? def[1])!;
          const qual = [...classStack.map((c) => c.name), name].join(".");
          const end = pythonBlockEnd(lines, i);
          addSymbol({
            name,
            kind: classStack.length > 0 ? "method" : "function",
            exported: !name.startsWith("_"),
            startLine: i + 1,
            endLine: end,
            signature: text.trim(),
            docSummary: pythonDocstring(lines, i + 1),
            qualifiedName: qual,
          });
        }
      }
    } else if (language === "go") {
      for (let i = 0; i < lines.length; i += 1) {
        const text = lines[i]!.text;
        const fn = /^func\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*\(/.exec(text);
        if (fn) {
          const recv = fn[1]?.trim() ?? "";
          const name = fn[2]!;
          const recvType = recv ? /(\w+)\s*(?:\*)?\s*$/.exec(recv)?.[1] ?? "" : "";
          addSymbol({
            name,
            kind: recvType ? "method" : "function",
            exported: exportedFromName(name),
            startLine: i + 1,
            endLine: braceEndLine(i),
            signature: text.trim(),
            docSummary: docsAbove(i, /^\/\/\s?/),
            qualifiedName: recvType ? `${recvType}.${name}` : name,
          });
          continue;
        }
        const type = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(text);
        if (type) {
          addSymbol({
            name: type[1]!,
            kind: type[2] === "struct" ? "class" : "interface",
            exported: exportedFromName(type[1]!),
            startLine: i + 1,
            endLine: braceEndLine(i),
            signature: text.trim(),
            docSummary: docsAbove(i, /^\/\/\s?/),
            qualifiedName: type[1]!,
          });
        }
      }
    } else if (language === "rust") {
      let inImplDepth: number | null = null;
      let implType = "";
      let depth = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const text = stripRustComment(lines[i]!.text);
        const prevDepth = depth;
        for (const ch of text) {
          if (ch === "{") depth += 1;
          else if (ch === "}") depth -= 1;
        }
        if (inImplDepth !== null && depth <= inImplDepth) {
          inImplDepth = null;
          implType = "";
        }
        const impl = /^\s*impl\b[^{]*?\b([A-Za-z_]\w*)\s*\{/.exec(text);
        if (impl) {
          inImplDepth = prevDepth; // depth outside the impl block
          implType = impl[1]!;
          continue;
        }
        const fn = /^\s*(pub(?:\([^)]*\))?\s+)?(const\s+)?(async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/.exec(text);
        if (fn) {
          const name = fn[4]!;
          addSymbol({
            name,
            kind: inImplDepth !== null ? "method" : "function",
            exported: fn[1] !== undefined,
            startLine: i + 1,
            endLine: braceEndLine(i),
            signature: text.trim(),
            docSummary: docsAbove(i, /^\/\/\/\s?|^\/\/\s?/),
            qualifiedName: inImplDepth !== null && implType ? `${implType}.${name}` : name,
          });
          continue;
        }
        const decl = /^\s*(pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/.exec(text);
        if (decl) {
          addSymbol({
            name: decl[3]!,
            kind: decl[2] === "struct" ? "class" : decl[2] === "trait" ? "interface" : "enum",
            exported: decl[1] !== undefined,
            startLine: i + 1,
            endLine: braceEndLine(i),
            signature: text.trim(),
            docSummary: docsAbove(i, /^\/\/\/\s?|^\/\/\s?/),
            qualifiedName: decl[3]!,
          });
        }
      }
    } else {
      // Java / C# / C / C++ — brace-delimited family.
      const isJavaFamily = language === "java" || language === "csharp";
      const typeStack: Array<{ name: string; depth: number }> = [];
      let depth = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const raw = lines[i]!.text;
        const prevDepth = depth;
        for (const ch of raw) {
          if (ch === "{") depth += 1;
          else if (ch === "}") depth -= 1;
        }
        while (typeStack.length > 0 && depth <= typeStack[typeStack.length - 1]!.depth) typeStack.pop();

        if (isJavaFamily) {
          const type = /^\s*(?:(?:public|private|protected|static|final|abstract|sealed|internal|partial)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/.exec(raw);
          if (type) {
            const name = type[1]!;
            const kind: CodeSymbolKind = /\binterface\s/.test(raw) ? "interface" : /\benum\s/.test(raw) ? "enum" : "class";
            const end = braceEndLine(i);
            addSymbol({
              name,
              kind,
              exported: /^\s*public\b/.test(raw),
              startLine: i + 1,
              endLine: end,
              signature: raw.trim(),
              docSummary: docsAbove(i, /^\/\*\*?|^\/\/\s?/),
              qualifiedName: [...typeStack.map((t) => t.name), name].join("."),
            });
            typeStack.push({ name, depth: prevDepth });
            continue;
          }
          const method = javaMethodRe(raw);
          if (method) {
            const name = method.name;
            const end = braceEndLine(i);
            addSymbol({
              name,
              kind: typeStack.length > 0 ? "method" : "function",
              exported: /^\s*public\b/.test(raw),
              startLine: i + 1,
              endLine: end,
              signature: raw.trim(),
              docSummary: docsAbove(i, /^\/\*\*?|^\/\/\s?/),
              qualifiedName: [...typeStack.map((t) => t.name), name].join("."),
            });
          }
          continue;
        }

        // C / C++
        const cls = /^\s*(?:class|struct)\s+([A-Za-z_]\w*)[^;{]*\{?\s*$/.exec(raw);
        const cppClass = language === "cpp" ? cls : null;
        if (cppClass) {
          const name = cppClass[1]!;
          const end = braceEndLine(i);
          addSymbol({
            name,
            kind: "class",
            exported: false,
            startLine: i + 1,
            endLine: end,
            signature: raw.trim(),
            docSummary: docsAbove(i, /^\/\*\*?|^\/\/\s?/),
            qualifiedName: name,
          });
          typeStack.push({ name, depth: prevDepth });
          continue;
        }
        const fn = cFamilyFunctionRe(raw);
        if (fn) {
          const end = braceEndLine(i);
          addSymbol({
            name: fn,
            kind: typeStack.length > 0 ? "method" : "function",
            exported: !/\bstatic\b/.test(raw),
            startLine: i + 1,
            endLine: end,
            signature: raw.trim(),
            docSummary: docsAbove(i, /^\/\*\*?|^\/\/\s?/),
            qualifiedName: typeStack.length > 0 ? `${typeStack[typeStack.length - 1]!.name}.${fn}` : fn,
          });
        }
      }
    }

    return {
      symbols,
      edges: [], // polyglot baseline extracts symbols only — no fabricated edges
      parseError: capped ? `symbol cap (${CODE_INDEX_MAX_SYMBOLS_PER_FILE}) reached; file truncated in index` : null,
    };
  } catch (err) {
    return { symbols: [], edges: [], parseError: err instanceof Error ? err.message : String(err) };
  }
}

function stripRustComment(line: string): string {
  const idx = line.indexOf("//");
  return idx >= 0 ? line.slice(0, idx) : line;
}

function pythonBlockEnd(lines: readonly ParsedLine[], defIdx: number): number {
  const defIndent = lines[defIdx]!.indent;
  let end = defIdx + 1;
  for (let i = defIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.text.trim() === "") continue; // blank lines stay inside
    if (line.indent <= defIndent) break;
    end = i + 1;
  }
  return end; // 1-indexed inclusive
}

function pythonDocstring(lines: readonly ParsedLine[], blockEndLine: number): string | null {
  for (let i = blockEndLine; i < Math.min(blockEndLine + 6, lines.length); i += 1) {
    const text = lines[i]!.text.trim();
    if (text === "") continue;
    const m = /^("""|''')([\s\S]*?)("""|''')/.exec(text);
    if (m) return firstDocLine(m[2]!) ?? firstDocLine(text.replace(/^("""|''')|("""|''')$/g, ""));
    if (/^("""|''')/.test(text)) {
      // Multi-line docstring: first line is the opener.
      const rest = text.replace(/^("""|''')/, "");
      if (rest.trim()) return firstDocLine(rest);
      if (i + 1 < lines.length) return firstDocLine(lines[i + 1]!.text);
      return null;
    }
    return null; // first statement is not a docstring
  }
  return null;
}

const JAVA_METHOD_KEYWORDS = new Set([
  "if", "for", "while", "switch", "catch", "return", "new", "else", "do", "try", "synchronized",
  "throw", "assert", "super", "this",
]);

/** Match `visibility* type name(args) {` / `... );` — returns the method name or null. */
function javaMethodRe(line: string): { name: string } | null {
  if (!/\(\s*$|\)\s*(?:\{|;)?\s*$|\)\s*throws\b/.test(line.trim()) && !/\(/.test(line)) return null;
  const m =
    /^\s*(?:(?:public|private|protected|static|final|abstract|synchronized|native|virtual|override|sealed|async|partial|unsafe|extern|internal|readonly|new)\s+)*(?:[\w<>[\],.?]+\s+)+([A-Za-z_]\w*)\s*\(/.exec(
      line,
    );
  if (!m) return null;
  const name = m[1]!;
  if (JAVA_METHOD_KEYWORDS.has(name)) return null;
  if (line.includes(";") && !line.includes("{") && name === "return") return null;
  return { name };
}

const C_KEYWORDS = new Set([
  "if", "for", "while", "switch", "return", "else", "do", "sizeof", "case", "default", "new",
  "delete", "catch", "try", "throw",
]);

/** Match a C/C++ function definition line `type name(args) {`. */
function cFamilyFunctionRe(line: string): string | null {
  const m = /^[A-Za-z_][\w\s\*&:<>,]*?[\s\*&]([A-Za-z_]\w*)\s*\(/.exec(line);
  if (!m) return null;
  const name = m[1]!;
  if (C_KEYWORDS.has(name)) return null;
  // Must look like a definition (brace on this or a nearby line, no `;` before it).
  if (line.includes(";") && !line.includes("{")) return null;
  return name;
}
