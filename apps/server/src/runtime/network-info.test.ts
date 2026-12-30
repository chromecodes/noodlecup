import { describe, expect, it } from "vitest";
import type { NetworkInterfaceInfo } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { discoverNetworkInfo, extractLanIpv4s } from "./network-info.js";

function iface(address: string, family: "IPv4" | "IPv6", internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: family === "IPv4" ? "255.255.255.0" : "ffff:ffff:ffff:ffff::",
    family,
    mac: "00:00:00:00:00:00",
    internal,
    cidr: null,
    ...(family === "IPv6" ? { scopeid: 0 } : {}),
  } as NetworkInterfaceInfo;
}

function createTestRepos() {
  return createRepositories(openDb(":memory:"));
}

describe("network-info", () => {
  it("extracts deduplicated private non-internal IPv4 addresses only", () => {
    const ips = extractLanIpv4s({
      lo: [iface("127.0.0.1", "IPv4", true)],
      eth0: [iface("192.168.1.25", "IPv4"), iface("fe80::1", "IPv6")],
      wlan0: [iface("10.0.0.12", "IPv4"), iface("192.168.1.25", "IPv4")],
      docker0: [iface("172.18.0.1", "IPv4")],
      tailscale0: [iface("100.64.0.4", "IPv4")],
      apipa: [iface("169.254.1.2", "IPv4")],
      wan: [iface("8.8.8.8", "IPv4")],
    });
    expect(ips).toEqual(["10.0.0.12", "172.18.0.1", "192.168.1.25"]);
  });

  it("handles missing tailscale CLI gracefully and orders LAN + loopback fallback", async () => {
    const repos = createTestRepos();
    const info = await discoverNetworkInfo({
      port: 4317,
      repos,
      interfaces: () => ({ eth0: [iface("192.168.1.40", "IPv4")] }),
      exec: async () => ({ code: -1, stdout: "", stderr: "spawn tailscale ENOENT" }),
    });
    expect(info.port).toBe(4317);
    expect(info.tailscale).toMatchObject({
      installed: false,
      loggedIn: false,
      serveConfigured: false,
      httpsEnabled: false,
      suggestedUrl: null,
    });
    expect(info.headscale.configured).toBe(false);
    expect(info.recommendedUrls.map((u) => [u.kind, u.url, u.https])).toEqual([
      ["lan", "http://192.168.1.40:4317", false],
      ["loopback", "http://127.0.0.1:4317", false],
    ]);
  });

  it("detects active tailscale serve matching the server port and prioritizes HTTPS first", async () => {
    const repos = createTestRepos();
    const info = await discoverNetworkInfo({
      port: 4317,
      repos,
      interfaces: () => ({ eth0: [iface("192.168.1.40", "IPv4")] }),
      exec: async (_cmd, args) => {
        if (args[0] === "status") {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              BackendState: "Running",
              CertDomains: ["devbox.tail123.ts.net"],
              Self: { HostName: "devbox", DNSName: "devbox.tail123.ts.net." },
            }),
          };
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            Web: {
              "devbox.tail123.ts.net:443": {
                Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } },
              },
            },
          }),
        };
      },
    });
    expect(info.tailscale).toMatchObject({
      installed: true,
      loggedIn: true,
      dnsName: "devbox.tail123.ts.net",
      httpsEnabled: true,
      serveConfigured: true,
      suggestedUrl: "https://devbox.tail123.ts.net",
    });
    expect(info.recommendedUrls[0]).toEqual({
      label: "Tailscale HTTPS (active)",
      url: "https://devbox.tail123.ts.net",
      kind: "tailscale",
      https: true,
    });
  });

  it("reports serveConfigured=false when tailscale serve targets a different port", async () => {
    const repos = createTestRepos();
    const info = await discoverNetworkInfo({
      port: 4317,
      repos,
      interfaces: () => ({}),
      exec: async (_cmd, args) => {
        if (args[0] === "status") {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              BackendState: "Running",
              Self: { HostName: "devbox", DNSName: "devbox.tail123.ts.net." },
            }),
          };
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            Web: {
              "devbox.tail123.ts.net:443": {
                Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } },
              },
            },
          }),
        };
      },
    });
    expect(info.tailscale.serveConfigured).toBe(false);
    expect(info.tailscale.suggestedUrl).toBe("https://devbox.tail123.ts.net");
    expect(info.tailscale.note).toMatch(/another port/i);
  });

  it("surfaces Headscale mesh_settings guidance with Caddy DNS-01 recommendation", async () => {
    const repos = createTestRepos();
    repos.meshSettings.upsert({
      mode: "headscale_self_hosted",
      loginServerUrl: "https://hs.example.org",
      baseDomain: "mesh.example.org",
    });
    const info = await discoverNetworkInfo({
      port: 4317,
      repos,
      interfaces: () => ({ wlan0: [iface("10.0.0.8", "IPv4")] }),
      exec: async () => ({ code: -1, stdout: "", stderr: "spawn tailscale ENOENT" }),
    });
    expect(info.headscale).toMatchObject({
      configured: true,
      mode: "headscale_self_hosted",
      loginServerUrl: "https://hs.example.org",
      baseDomain: "mesh.example.org",
    });
    expect(info.headscale.note).toMatch(/Caddy/i);
    expect(info.headscale.note).toMatch(/4317/);
    expect(info.recommendedUrls[0]).toEqual({
      label: "Headscale HTTPS (via reverse proxy)",
      url: "https://mesh.example.org",
      kind: "headscale",
      https: true,
    });
  });
});
