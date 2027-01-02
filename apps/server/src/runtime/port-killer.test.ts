import { describe, it, expect, vi } from "vitest";
import {
  PortKiller,
  PortKillError,
  listeningPortUrl,
  parseProcNetListenRows,
  parseSsListenPorts,
} from "./port-killer.js";

const SS_OUTPUT = [
  "Netid  State  Recv-Q  Send-Q  Local Address:Port  Peer Address:Port  Process",
  "tcp    LISTEN 0       511     127.0.0.1:4317        0.0.0.0:*        users:((\"node\",pid=4317,fd=20))",
  "tcp6   LISTEN 0       511         [::1]:5173           [::]:*        users:((\"vite\",pid=5173,fd=21))",
  "tcp    LISTEN 0       128           0.0.0.0:8080        0.0.0.0:*    users:((\"python3.12\",pid=8080,fd=3))",
  "tcp6   LISTEN 0       128             [::]:3000           [::]:*     users:((\"node\",pid=3000,fd=30))",
  "tcp    LISTEN 0       128                 *:9090            *:*",
  "",
].join("\n");

describe("parseSsListenPorts", () => {
  it("parses IPv4, IPv6, wildcard binds, process names, and skips the header", () => {
    const ports = parseSsListenPorts(SS_OUTPUT, 999_999);
    expect(ports).toHaveLength(5);
    expect(ports.map((p) => p.port)).toEqual([3000, 4317, 5173, 8080, 9090]); // sorted by port
    const node4317 = ports.find((p) => p.port === 4317)!;
    expect(node4317).toMatchObject({
      bind: "127.0.0.1",
      protocol: "tcp",
      pid: 4317,
      processName: "node",
      isSelf: false,
      url: "http://127.0.0.1:4317",
    });
    const vite = ports.find((p) => p.port === 5173)!;
    expect(vite).toMatchObject({ bind: "::1", protocol: "tcp6", pid: 5173, processName: "vite" });
    const wildcard = ports.find((p) => p.port === 9090)!;
    expect(wildcard).toMatchObject({ bind: "*", pid: null, processName: null, url: "http://127.0.0.1:9090" });
    const v6wildcard = ports.find((p) => p.port === 3000)!;
    expect(v6wildcard).toMatchObject({ bind: "::", protocol: "tcp6" });
  });

  it("keeps pid/processName null when ss reports no pid= (honest, never fabricated)", () => {
    const line = 'tcp    LISTEN 0 128 127.0.0.1:7777 *:* users:(("weird name",fd=5))';
    const ports = parseSsListenPorts(line, 999_999);
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ port: 7777, pid: null, processName: "weird name", isSelf: false });
  });

  it("dedupes by (port, bind, pid) and flags isSelf for the server pid", () => {
    const doubled = `${SS_OUTPUT}${SS_OUTPUT}`;
    const ports = parseSsListenPorts(doubled, 4317);
    expect(ports).toHaveLength(5);
    expect(ports.find((p) => p.port === 4317)!.isSelf).toBe(true);
    expect(ports.find((p) => p.port === 5173)!.isSelf).toBe(false);
  });

  it("ignores header and non-tcp rows", () => {
    const ports = parseSsListenPorts("Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\nudp UNCONN 0 0 *:53 *:*", 1);
    expect(ports).toEqual([]);
  });
});

describe("listeningPortUrl", () => {
  it("returns loopback/wildcard http urls and null for remote binds", () => {
    expect(listeningPortUrl("127.0.0.1", 4317)).toBe("http://127.0.0.1:4317");
    expect(listeningPortUrl("::1", 4317)).toBe("http://127.0.0.1:4317");
    expect(listeningPortUrl("0.0.0.0", 4317)).toBe("http://127.0.0.1:4317");
    expect(listeningPortUrl("*", 4317)).toBe("http://127.0.0.1:4317");
    expect(listeningPortUrl("::", 4317)).toBe("http://127.0.0.1:4317");
    expect(listeningPortUrl("192.168.1.50", 4317)).toBeNull();
    expect(listeningPortUrl("127.0.0.1", 0)).toBeNull();
  });
});

describe("parseProcNetListenRows", () => {
  it("parses LISTEN (0A) rows of /proc/net/tcp with hex local address and inode", () => {
    const content = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:10DD 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 123456 1 0000000000000000 100 0 0 10 0",
      "   1: 0100007F:0035 00000000:0000 01 00000000:00000000 00:00000000 00000000     0        0 123457 1 0000000000000000 100 0 0 10 0",
      "",
    ].join("\n");
    const rows = parseProcNetListenRows(content, "tcp");
    expect(rows).toEqual([
      { inode: "123456", port: 4317, bind: "127.0.0.1", protocol: "tcp" },
    ]);
  });

  it("parses /proc/net/tcp6 rows including the ::1 and :: wildcard forms", () => {
    const content = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000000000000000000001000000:1435 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 222222 1 0000000000000000 100 0 0 10 0",
      "   1: 00000000000000000000000000000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 333333 1 0000000000000000 100 0 0 10 0",
      "",
    ].join("\n");
    const rows = parseProcNetListenRows(content, "tcp6");
    expect(rows).toEqual([
      { inode: "222222", port: 5173, bind: "::1", protocol: "tcp6" },
      { inode: "333333", port: 3000, bind: "::", protocol: "tcp6" },
    ]);
  });
});

describe("PortKiller.listListeningPorts", () => {
  it("uses ss -ltnp as the primary source", async () => {
    const runCommand = vi.fn(async () => ({ code: 0, stdout: SS_OUTPUT, stderr: "" }));
    const killer = new PortKiller({ platform: "linux", runCommand });
    const ports = await killer.listListeningPorts({ selfPid: 999_999 });
    expect(runCommand).toHaveBeenCalledWith("ss", ["-ltnp"]);
    expect(ports).toHaveLength(5);
    expect(ports.map((p) => p.port)).toEqual([3000, 4317, 5173, 8080, 9090]);
  });

  it("falls back to /proc/net/tcp{,6} when ss fails, resolving inode → pid → comm", async () => {
    const procFs = {
      readFile: async (p: string) => {
        if (p.endsWith("/net/tcp")) {
          return [
            "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
            "   0: 0100007F:10DD 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 123456 1 0000000000000000 100 0 0 10 0",
            "",
          ].join("\n");
        }
        if (p.endsWith("/net/tcp6")) throw new Error("ENOENT");
        if (p.endsWith("/22/comm")) return "myserver\n";
        throw new Error("ENOENT");
      },
      readdir: async (p: string) => {
        if (p === "/fakeproc") return ["1", "22", "not-a-pid"];
        if (p === "/fakeproc/22/fd") return ["3", "4"];
        throw new Error("ENOENT");
      },
      readlink: async (p: string) => {
        if (p === "/fakeproc/22/fd/3") return "socket:[123456]";
        throw new Error("ENOENT");
      },
    };
    const killer = new PortKiller({
      platform: "linux",
      runCommand: async () => ({ code: 127, stdout: "", stderr: "ss: not found" }),
    });
    const ports = await killer.listListeningPorts({ selfPid: 22, procFs, procRoot: "/fakeproc" });
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({
      port: 4317,
      bind: "127.0.0.1",
      protocol: "tcp",
      pid: 22,
      processName: "myserver",
      isSelf: true,
      url: "http://127.0.0.1:4317",
    });
  });

  it("stays honest with pid/processName null when the socket owner is unreadable", async () => {
    const procFs = {
      readFile: async (p: string) => {
        if (p.endsWith("/net/tcp")) {
          return [
            "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
            "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000   1000        0 999999 1 0000000000000000 100 0 0 10 0",
            "",
          ].join("\n");
        }
        throw new Error("ENOENT");
      },
      readdir: async () => {
        throw new Error("EACCES");
      },
      readlink: async () => {
        throw new Error("EACCES");
      },
    };
    const killer = new PortKiller({ platform: "linux", runCommand: async () => ({ code: 1, stdout: "", stderr: "" }) });
    const ports = await killer.listListeningPorts({ selfPid: process.pid, procFs, procRoot: "/fakeproc" });
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ port: 8080, pid: null, processName: null, isSelf: false });
  });
});

describe("PortKiller.killPort self guard", () => {
  it("refuses to kill a port owned by the Noodlecup server's own pid", async () => {
    const signal = vi.fn();
    const killer = new PortKiller({
      findPids: async () => [process.pid],
      signal,
      isAlive: () => true,
      sleep: async () => {},
    });
    await expect(killer.killPort({ port: 4317, confirm: true })).rejects.toMatchObject({
      name: "PortKillError",
      statusCode: 409,
      code: "self_port",
    });
    await expect(killer.killPort({ port: 4317, confirm: true })).rejects.toThrow(/Noodlecup server itself/i);
    expect(signal).not.toHaveBeenCalled();
  });

  it("still requires confirm: true (existing gate intact)", async () => {
    const killer = new PortKiller({ findPids: async () => [4242] });
    const err = await killer.killPort({ port: 4317 }).catch((e) => e);
    expect(err).toBeInstanceOf(PortKillError);
    expect((err as PortKillError).code).toBe("confirm_required");
  });
});