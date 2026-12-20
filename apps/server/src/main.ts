import { join } from "node:path";
import { homedir } from "node:os";
import { openDb, createRepositories } from "@noodlecup/db";
import { buildApp } from "./app.js";

async function main() {
  const home = process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const dbPath = process.env.NOODLECUP_DB ?? join(home, "noodlecup.db");
  const port = Number(process.env.PORT ?? process.env.NOODLECUP_PORT ?? 4317);
  const host = process.env.HOST ?? "127.0.0.1";
  const db = openDb(dbPath);
  const built = await buildApp({ repos: createRepositories(db), noodlecupHome: home, logger: true });
  const shutdown = async () => {
    await built.close().catch(() => {});
    try { db.close(); } catch { /* noop */ }
    process.exit(0);
  };
  process.on("SIGTERM", () => { void shutdown(); });
  process.on("SIGINT", () => { void shutdown(); });
  await built.app.listen({ port, host });
  // eslint-disable-next-line no-console
  console.log(`noodlecup server listening on http://${host}:${port} (secrets backend: ${built.secretStore.backend()})`);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
