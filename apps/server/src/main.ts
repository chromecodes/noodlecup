import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { augmentPath } from "@noodlecup/bridges";
import { checkpointSqliteWal, openDb, createRepositories, type SqliteDb } from "@noodlecup/db";
import { buildApp, type BuildAppOptions } from "./app.js";
import { assertBindAllowed, mobileAuthEnabledDefault } from "./runtime/mobile-auth.js";

export interface StartServerOptions {
  port?: number;
  host?: string;
  home?: string;
  dbPath?: string;
  logger?: boolean;
  /** Optional static console build directory (single-port prod + desktop). */
  staticDir?: string;
  /** Extra BuildAppOptions (repos is owned by startServer). */
  appOptions?: Omit<Partial<BuildAppOptions>, "repos" | "noodlecupHome" | "logger" | "staticDir">;
}

export interface RunningServer {
  /** Built app when this process owns the listener; null when attached to an existing server. */
  built: Awaited<ReturnType<typeof buildApp>> | null;
  host: string;
  port: number;
  url: string;
  /** True when the port was already in use (e.g. an external dev server) and we attached. */
  attached: boolean;
  close: () => Promise<void>;
}

/** Flush WAL frames and close SQLite safely (best-effort). */
export function closeDb(db: SqliteDb): void {
  try {
    checkpointSqliteWal(db);
  } catch {
    /* best-effort checkpoint */
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
}

/**
 * Start the Noodlecup HTTP/WS server, or attach cleanly when the requested
 * port is already in use (Electron dev mode reuses a running dev server).
 * Never throws on EADDRINUSE.
 */
export async function startServer(opts: StartServerOptions = {}): Promise<RunningServer> {
  // Ensure GUI-launched desktop apps / systemd servers inherit standard user CLI
  // bin dirs (~/.local/bin, ~/.opencode/bin, ~/.nvm/versions/node/*/bin, etc.).
  process.env.PATH = augmentPath(process.env.PATH);
  const home = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const dbPath = opts.dbPath ?? process.env.NOODLECUP_DB ?? join(home, "noodlecup.db");
  const portEnv = process.env.PORT ?? process.env.NOODLECUP_PORT ?? "4317";
  const port = opts.port ?? Number(portEnv);
  const host = opts.host ?? process.env.HOST ?? "127.0.0.1";
  assertBindAllowed(host, mobileAuthEnabledDefault());
  const staticDir = opts.staticDir ?? process.env.NOODLECUP_STATIC_DIR;

  const db = openDb(dbPath);
  let built: RunningServer["built"] = null;
  try {
    built = await buildApp({
      ...(opts.appOptions ?? {}),
      repos: createRepositories(db),
      noodlecupHome: home,
      logger: opts.logger ?? true,
      ...(staticDir ? { staticDir } : {}),
    });
    await built.app.listen({ port, host });
    const addr = built.app.server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    const loopbackHost =
      host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const url = `http://${loopbackHost}:${actualPort}`;
    built.setInternalMcpUrl(url);
    return {
      built,
      host,
      port: actualPort,
      url,
      attached: false,
      close: async () => {
        try {
          await built?.close().catch(() => {});
        } finally {
          closeDb(db);
        }
      },
    };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    if (code === "EADDRINUSE") {
      if (built) await built.close().catch(() => {});
      closeDb(db);
      return {
        built: null,
        host,
        port,
        url: `http://${host}:${port}`,
        attached: true,
        close: async () => {},
      };
    }
    if (built) await built.close().catch(() => {});
    closeDb(db);
    throw e;
  }
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
const selfPath = resolve(fileURLToPath(import.meta.url));
if (entryPath && entryPath === selfPath) {
  void (async () => {
    const running = await startServer({});
    // eslint-disable-next-line no-console
    console.log(
      `noodlecup server listening on ${running.url}` +
        (running.attached
          ? " (attached to an existing server)"
          : ` (secrets backend: ${running.built?.secretStore.backend()})`),
    );
    const shutdown = () => {
      void running.close().finally(() => process.exit(0));
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  })().catch((e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  });
}
