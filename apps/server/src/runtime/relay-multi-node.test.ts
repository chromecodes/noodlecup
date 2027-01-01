import { describe, expect, it } from "vitest";
import {
  PeerHostDescriptorSchema,
  RelayMultiNodeRegistry,
  selectBestTransport,
  type PeerHostDescriptor,
} from "./relay-multi-node.js";

const now = 1_700_000_000_000;
const host: PeerHostDescriptor = {
  id: "host-mac-studio",
  label: "Mac Studio",
  role: "inference",
  transports: [
    { kind: "direct-lan", endpoint: "https://192.168.1.20:4317" },
    { kind: "tailscale", endpoint: "https://mac-studio.tailnet.example.test" },
    { kind: "e2ee-relay", endpoint: "wss://relay.example.test/room-1", roomId: "room-1", hostPubFingerprint: "fp_AbC123" },
  ],
  lastSeenAt: now - 5_000,
  latencyMs: 12,
};

describe("PeerHostDescriptorSchema", () => {
  it("accepts a valid descriptor", () => {
    expect(PeerHostDescriptorSchema.safeParse(host).success).toBe(true);
  });

  it("rejects inline key material fields (strict)", () => {
    expect(PeerHostDescriptorSchema.safeParse({ ...host, privateKey: "nope" }).success).toBe(false);
    expect(PeerHostDescriptorSchema.safeParse({
      ...host,
      transports: [{ kind: "e2ee-relay", endpoint: "wss://relay.example.test/r", credential: "raw-value" }],
    }).success).toBe(false);
  });

  it("rejects endpoint protocol mismatched to kind", () => {
    expect(PeerHostDescriptorSchema.safeParse({
      ...host,
      transports: [{ kind: "tailscale", endpoint: "http://plain.example.test" }],
    }).success).toBe(false);
    expect(PeerHostDescriptorSchema.safeParse({
      ...host,
      transports: [{ kind: "e2ee-relay", endpoint: "https://relay.example.test/room" }],
    }).success).toBe(false);
  });

  it("allows a SecretStore secretRef on a transport", () => {
    const parsed = PeerHostDescriptorSchema.safeParse({
      ...host,
      transports: [{ kind: "e2ee-relay", endpoint: "wss://relay.example.test/r", secretRef: "relay.host1.credential" }],
    });
    expect(parsed.success).toBe(true);
  });
});

describe("selectBestTransport", () => {
  it("picks direct-lan by default for a fresh host", () => {
    const s = selectBestTransport(host, { now });
    expect(s.transport?.kind).toBe("direct-lan");
    expect(s.stale).toBe(false);
    expect(s.latencyMs).toBe(12);
  });

  it("respects user preference order", () => {
    const s = selectBestTransport(host, { now, preferredKinds: ["tailscale", "direct-lan"] });
    expect(s.transport?.kind).toBe("tailscale");
    expect(s.reason).toBe("user_preferred");
  });

  it("falls back to e2ee-relay when host is stale, labelled honestly", () => {
    const staleHost = { ...host, lastSeenAt: now - 60 * 60 * 1000, latencyMs: null };
    const s = selectBestTransport(staleHost, { now });
    expect(s.transport?.kind).toBe("e2ee-relay");
    expect(s.reason).toBe("relay_fallback_stale_host");
    expect(s.stale).toBe(true);
    expect(s.latencyMs).toBeNull();
  });

  it("returns null transport when stale, no relay, and requireFresh", () => {
    const staleHost = { ...host, lastSeenAt: null, transports: [{ kind: "direct-lan", endpoint: "https://192.168.1.20:4317" }] };
    const s = selectBestTransport(staleHost, { now, requireFresh: true });
    expect(s.transport).toBeNull();
    expect(s.reason).toBe("host_stale_requires_fresh");
  });

  it("returns null transport when relay fallback is disabled for a stale host", () => {
    const staleHost = { ...host, lastSeenAt: null };
    const s = selectBestTransport(staleHost, { now, allowRelayFallback: false });
    expect(s.transport).toBeNull();
  });

  it("honours preferred kinds missing -> relay fallback", () => {
    const relayOnlyPref = selectBestTransport(
      { ...host, transports: [{ kind: "e2ee-relay", endpoint: "wss://relay.example.test/r" }] },
      { now, preferredKinds: ["direct-lan"] },
    );
    expect(relayOnlyPref.transport?.kind).toBe("e2ee-relay");
    expect(relayOnlyPref.reason).toBe("relay_fallback_preferred_unavailable");
  });

  it("rejects invalid descriptor without fabricating a transport", () => {
    const s = selectBestTransport({ id: "x" }, { now });
    expect(s.transport).toBeNull();
    expect(s.reason).toBe("invalid_host_descriptor");
    expect(s.latencyMs).toBeNull();
  });
});

describe("RelayMultiNodeRegistry", () => {
  it("registers, lists, selects, and removes hosts", () => {
    const reg = new RelayMultiNodeRegistry();
    expect(reg.register(host).ok).toBe(true);
    expect(reg.register({ id: "bad" }).ok).toBe(false);
    expect(reg.get(host.id)?.label).toBe("Mac Studio");
    expect(reg.list().map((h) => h.id)).toEqual([host.id]);
    expect(reg.selectFor(host.id, { now }).transport?.kind).toBe("direct-lan");
    expect(reg.selectFor("unknown", { now }).transport).toBeNull();
    expect(reg.remove(host.id)).toBe(true);
    expect(reg.get(host.id)).toBeNull();
  });
});
