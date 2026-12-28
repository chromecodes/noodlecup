import { build } from "esbuild";
import { access, cp, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const repoRoot = resolve(root, "../..");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

// Bundle workspace packages from source so a standalone desktop build never
// depends on prebuilt package dist/ output.
const workspaceAliases = {
  "@noodlecup/server": resolve(repoRoot, "apps/server/src/index.ts"),
  "@noodlecup/browser": resolve(repoRoot, "packages/browser/src/index.ts"),
  "@noodlecup/bridges": resolve(repoRoot, "packages/bridges/src/index.ts"),
  "@noodlecup/domain": resolve(repoRoot, "packages/domain/src/index.ts"),
  "@noodlecup/db": resolve(repoRoot, "packages/db/src/index.ts"),
};

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
  external: ["electron"],
  alias: workspaceAliases,
};

// Main process: ESM (Electron supports ESM main when package.json has
// "type": "module"; import.meta.url stays intact for runtime paths).
await build({
  ...common,
  format: "esm",
  entryPoints: [join(root, "src/main.ts")],
  outfile: join(dist, "main.mjs"),
  // playwright-core is loaded lazily via dynamic import at runtime; bundling
  // it works but keeping it external avoids optional native warnings. It is
  // resolved from the workspace node_modules in dev and packaged via
  // electron-builder in production.
  banner: {
    js: "import { createRequire as __noodlecupCreateRequire } from 'node:module'; const require = __noodlecupCreateRequire(import.meta.url);",
  },
});

// Sandboxed preload must be CommonJS.
await build({
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  entryPoints: [join(root, "src/preload.ts")],
  outfile: join(dist, "preload.cjs"),
  external: ["electron"],
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
});

// The server's TerminalManager resolves pty-bridge.py next to import.meta.url;
// bundling the server into dist/main.mjs means the helper must live beside it.
await cp(join(repoRoot, "apps/server/src/runtime/pty-bridge.py"), join(dist, "pty-bridge.py"));

// Bundle all three built-in stdio MCP servers beside dist/main.mjs so
// McpGateway finds and spawns them from app.asar.unpacked inside the desktop app.
const mcpBanner = {
  js: "import { createRequire as __noodlecupCreateRequire } from 'node:module'; const require = __noodlecupCreateRequire(import.meta.url);",
};
await build({
  ...common,
  format: "esm",
  entryPoints: [join(repoRoot, "apps/server/src/runtime/devtools-mcp-server.ts")],
  outfile: join(dist, "devtools-mcp-server.js"),
  banner: mcpBanner,
});
await build({
  ...common,
  format: "esm",
  entryPoints: [join(repoRoot, "apps/server/src/runtime/orchestration/mcp-server.ts")],
  outfile: join(dist, "orchestration-mcp-server.js"),
  banner: mcpBanner,
});
await build({
  ...common,
  format: "esm",
  external: ["electron", "playwright-core"],
  entryPoints: [join(repoRoot, "packages/browser/src/cli.ts")],
  outfile: join(dist, "browser-mcp-cli.js"),
  banner: mcpBanner,
});

await access(join(dist, "main.mjs"));
await access(join(dist, "preload.cjs"));
await access(join(dist, "pty-bridge.py"));
await access(join(dist, "devtools-mcp-server.js"));
await access(join(dist, "orchestration-mcp-server.js"));
await access(join(dist, "browser-mcp-cli.js"));

console.log(`Built @noodlecup/desktop -> ${dist}`);
