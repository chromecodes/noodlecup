import { build } from "esbuild";
import { access, cp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const common = {
  bundle: true,
  platform: "browser",
  target: "chrome116",
  format: "esm",
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
};

await build({
  ...common,
  entryPoints: [join(root, "src/background.ts")],
  outfile: join(dist, "background.js"),
});
await build({
  ...common,
  entryPoints: [join(root, "src/popup.ts")],
  outfile: join(dist, "popup.js"),
});

await cp(join(root, "src/popup.html"), join(dist, "popup.html"));
await cp(join(root, "src/popup.css"), join(dist, "popup.css"));
await cp(join(root, "manifest.json"), join(dist, "manifest.json"));
await cp(join(root, "assets/icon128.png"), join(dist, "icon128.png"));

const required = ["manifest.json", "background.js", "popup.js", "popup.html", "popup.css", "icon128.png"];
for (const file of required) {
  await access(join(dist, file));
}

const manifest = JSON.parse(await readFile(join(dist, "manifest.json"), "utf8"));
if (manifest.manifest_version !== 3) {
  throw new Error("dist/manifest.json must be Manifest V3");
}
if (!Array.isArray(manifest.host_permissions) || manifest.host_permissions.some((host) => !/^http:\/\/(127\.0\.0\.1|localhost)\/\*$/.test(host))) {
  throw new Error("dist/manifest.json host_permissions must be loopback-only");
}
console.log(`Built @noodlecup/extension -> ${dist} (${manifest.name} v${manifest.version})`);
