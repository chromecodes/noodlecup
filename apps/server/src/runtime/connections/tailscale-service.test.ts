import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  disableTailscaleServe,
  enableTailscaleServe,
  getTailscaleStatus,
  parseTailscaleServeUrl,
} from "./tailscale-service.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-ts-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
const DEFAULT_SERVE_STATUS =
  '{"Web":{"box.tail.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:4317"}}}}}';

function writeTailscale(dir: string, serveStatusJson: string = DEFAULT_SERVE_STATUS): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "tailscale");
  writeFileSync(
    p,
    `#!/bin/sh
if [ -n "$FAKE_TS_LOG" ]; then
  for a in "$@"; do echo "$a"; done >> "$FAKE_TS_LOG"
fi
if [ "$1" = "status" ]; then
  echo '{"BackendState":"Running","Self":{"HostName":"box","DNSName":"box.tail.ts.net.","TailscaleIPs":["100.64.0.1"]},"Peer":{"p1":{"HostName":"laptop","DNSName":"laptop.tail.ts.net.","TailscaleIPs":["100.64.0.2"],"Online":true,"OS":"linux"},"p2":{"HostName":"phone","DNSName":"phone.tail.ts.net.","TailscaleIPs":["100.64.0.3"],"Online":false,"OS":"ios"}}}'
  exit 0
fi
if [ "$1" = "serve" ] && [ "$2" = "status" ]; then
  echo '${serveStatusJson}'
  exit 0
fi
if [ "$1" = "serve" ] && [ "$2" = "--bg" ]; then
  case "$*" in
    *--https=8443*) echo "Available within your tailnet: https://box.tail.ts.net:8443/" ;;
    *) echo "Available within your tailnet: https://box.tail.ts.net:443/" ;;
  esac
  exit 0
fi
if [ "$1" = "serve" ] && [ "$3" = "off" ]; then
  echo "serve off"
  exit 0
fi
if [ "$1" = "serve" ] && [ "$2" = "off" ]; then
  echo "serve off"
  exit 0
fi
echo "unknown args: $*" >&2
exit 1
`,
  );
  chmodSync(p, 0o755);
  return p;
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("tailscale-service", () => {
  it("parses status JSON into self/peers/loggedIn and detects serve URL", async () => {
    const dir = tempDir();
    writeTailscale(join(dir, "bin"));
    const status = await getTailscaleStatus({ env: { ...process.env, PATH: join(dir, "bin") } });
    expect(status.installed).toBe(true);
    expect(status.loggedIn).toBe(true);
    expect(status.error).toBeNull();
    expect(status.self).toEqual({ name: "box", dnsName: "box.tail.ts.net.", ips: ["100.64.0.1"] });
    expect(status.peers).toEqual([
      { name: "laptop", dnsName: "laptop.tail.ts.net.", ips: ["100.64.0.2"], online: true, os: "linux" },
      { name: "phone", dnsName: "phone.tail.ts.net.", ips: ["100.64.0.3"], online: false, os: "ios" },
    ]);
    expect(status.serveUrl).toBe("https://box.tail.ts.net/");
  });

  it("returns honest installed:false when the tailscale CLI is missing", async () => {
    const dir = tempDir();
    const empty = join(dir, "empty");
    mkdirSync(empty, { recursive: true });
    const status = await getTailscaleStatus({ env: { ...process.env, PATH: empty } });
    expect(status).toEqual({
      installed: false,
      loggedIn: false,
      self: null,
      peers: [],
      serveUrl: null,
      error: "tailscale CLI not installed",
    });
  });

  it("requires explicit confirm:true before enabling serve", async () => {
    const dir = tempDir();
    const empty = join(dir, "empty");
    mkdirSync(empty, { recursive: true });
    const refused = await enableTailscaleServe(4317, false, { env: { ...process.env, PATH: empty } });
    expect(refused.ok).toBe(false);
    expect(refused.error).toMatch(/confirm/i);
    const refusedUndef = await enableTailscaleServe(4317, undefined as unknown as boolean, {
      env: { ...process.env, PATH: empty },
    });
    expect(refusedUndef.ok).toBe(false);
    expect(refusedUndef.error).toMatch(/confirm/i);
  });

  it("enables and disables serve with spawn tailscale, reporting URLs honestly", async () => {
    const dir = tempDir();
    const bin = join(dir, "bin");
    writeTailscale(bin);
    const env = { ...process.env, PATH: bin };
    const enabled = await enableTailscaleServe(4317, true, { env });
    expect(enabled.ok).toBe(true);
    expect(enabled.error).toBeNull();
    expect(enabled.serveUrl).toBe("https://box.tail.ts.net/");
    expect(enabled.output).toContain("Available within your tailnet");

    const disabled = await disableTailscaleServe({ env });
    expect(disabled.ok).toBe(true);
    expect(disabled.serveUrl).toBeNull();
    expect(disabled.error).toBeNull();
  });

  it("returns honest missing-CLI errors for serve on/off", async () => {
    const dir = tempDir();
    const empty = join(dir, "empty");
    mkdirSync(empty, { recursive: true });
    const env = { ...process.env, PATH: empty };
    const enabled = await enableTailscaleServe(4317, true, { env });
    expect(enabled.ok).toBe(false);
    expect(enabled.error).toBe("tailscale CLI not installed");
    const disabled = await disableTailscaleServe({ env });
    expect(disabled.ok).toBe(false);
    expect(disabled.error).toBe("tailscale CLI not installed");
  });

  it("extracts serve URLs from JSON Web maps and plain text", () => {
    expect(parseTailscaleServeUrl('{"Web":{"box.tail.ts.net:443":{}}}')).toBe("https://box.tail.ts.net/");
    expect(parseTailscaleServeUrl("https://box.tail.ts.net:443/path")).toBe("https://box.tail.ts.net/path");
    expect(parseTailscaleServeUrl("no url here")).toBeNull();
    expect(parseTailscaleServeUrl("")).toBeNull();
  });

  it("target-matches serve URLs to the Noodlecup port, never unrelated routes", () => {
    const multiRoute = JSON.stringify({
      Web: {
        "box.tail.ts.net:443": { Handlers: { "/pvvault": { Proxy: "http://127.0.0.1:8787" } } },
        "box.tail.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } },
      },
    });
    // The :8443 route proxies to Noodlecup (4317) — that is the honest serveUrl.
    expect(parseTailscaleServeUrl(multiRoute, 4317)).toBe("https://box.tail.ts.net:8443");
    // A target with no matching handler stays null instead of reporting /pvvault.
    expect(parseTailscaleServeUrl(multiRoute, 9999)).toBeNull();
    // Legacy first-key behavior without a target port is unchanged.
    expect(parseTailscaleServeUrl(multiRoute)).toBe("https://box.tail.ts.net/");
    // 443 target keeps the trailing-slash normalization.
    const only443 = JSON.stringify({
      Web: { "box.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } } },
    });
    expect(parseTailscaleServeUrl(only443, 4317)).toBe("https://box.tail.ts.net/");
  });

  it("reports target-matched serveUrl in status and null for unrelated routes", async () => {
    const dir = tempDir();
    const bin = join(dir, "bin");
    writeTailscale(
      bin,
      JSON.stringify({
        Web: {
          "box.tail.ts.net:443": { Handlers: { "/pvvault": { Proxy: "http://127.0.0.1:8787" } } },
          "box.tail.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } },
        },
      }),
    );
    const env = { ...process.env, PATH: bin };
    const matched = await getTailscaleStatus({ env, serveTargetPort: 4317 });
    expect(matched.serveUrl).toBe("https://box.tail.ts.net:8443");
    const unmatched = await getTailscaleStatus({ env, serveTargetPort: 9999 });
    expect(unmatched.serveUrl).toBeNull();
  });

  it("passes --https=<port> safely via spawn argv and validates it", async () => {
    const dir = tempDir();
    const bin = join(dir, "bin");
    writeTailscale(bin);
    const log = join(dir, "ts-args.log");
    const env = { ...process.env, PATH: bin, FAKE_TS_LOG: log };

    const enabled = await enableTailscaleServe(4317, true, { env, httpsPort: 8443 });
    expect(enabled.ok).toBe(true);
    expect(enabled.error).toBeNull();
    // Text-output fallback keeps the CLI's trailing slash (same as the :443 path).
    expect(enabled.serveUrl).toBe("https://box.tail.ts.net:8443/");

    const disabled = await disableTailscaleServe({ env, httpsPort: 8443 });
    expect(disabled.ok).toBe(true);
    expect(disabled.error).toBeNull();

    const logged = readFileSync(log, "utf8").split("\n").filter(Boolean);
    expect(logged).toEqual(
      expect.arrayContaining(["serve", "--bg", "--https=8443", "4317", "--https=8443", "off"]),
    );
    // No shell metacharacters ever reach argv (single --https token, no interpolation).
    expect(logged.some((line) => line.includes(" ") || /[;&|`$]/.test(line))).toBe(false);

    // Invalid https ports are refused before spawning anything.
    for (const bad of [0, 70000, 1.5, -1]) {
      const refused = await enableTailscaleServe(4317, true, { env, httpsPort: bad });
      expect(refused.ok).toBe(false);
      expect(refused.error).toBe("Invalid https port");
      const refusedOff = await disableTailscaleServe({ env, httpsPort: bad });
      expect(refusedOff.ok).toBe(false);
      expect(refusedOff.error).toBe("Invalid https port");
    }

    // Legacy default (no httpsPort) keeps the original argv shape.
    const legacyOn = await enableTailscaleServe(4317, true, { env });
    expect(legacyOn.ok).toBe(true);
    expect(legacyOn.serveUrl).toBe("https://box.tail.ts.net/");
    const legacyOff = await disableTailscaleServe({ env });
    expect(legacyOff.ok).toBe(true);
    const loggedAfter = readFileSync(log, "utf8").split("\n").filter(Boolean);
    expect(loggedAfter.slice(-5)).toEqual(["serve", "--bg", "4317", "serve", "off"]);
  });
});
