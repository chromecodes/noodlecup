import { describe, expect, it } from "vitest";
import {
  normalizeArrayResponse,
  normalizeMeshNodes,
  normalizeMeshStatus,
} from "./connectionsNormalize.js";

describe("normalizeArrayResponse", () => {
  it("returns arrays as-is and coerces non-arrays to []", () => {
    expect(normalizeArrayResponse([1, 2])).toEqual([1, 2]);
    expect(normalizeArrayResponse(null)).toEqual([]);
    expect(normalizeArrayResponse(undefined)).toEqual([]);
    expect(normalizeArrayResponse({ items: [1] })).toEqual([]);
  });
});

describe("normalizeMeshNodes", () => {
  const sampleNode = {
    id: "n1",
    name: "laptop",
    dnsName: "laptop.example.ts.net",
    ips: ["100.64.0.1"],
    online: true,
    userLabel: null,
    lastSeenAt: null,
  };

  it("handles bare MeshNode[] arrays", () => {
    expect(normalizeMeshNodes([sampleNode])).toEqual([sampleNode]);
  });

  it("unwraps HeadscaleNodeSyncResult envelope ({ ok, installed, synced, nodes: [...] })", () => {
    expect(
      normalizeMeshNodes({ ok: false, installed: false, synced: false, nodes: [sampleNode] }),
    ).toEqual([sampleNode]);
  });

  it("returns [] on invalid shapes so .filter()/.map() never crash", () => {
    expect(normalizeMeshNodes({})).toEqual([]);
    expect(normalizeMeshNodes(null)).toEqual([]);
    expect(normalizeMeshNodes("nope")).toEqual([]);
  });
});

describe("normalizeMeshStatus", () => {
  it("passes through flat MeshStatus shapes", () => {
    expect(
      normalizeMeshStatus({
        installed: true,
        running: false,
        mode: "headscale_self_hosted",
        version: "0.23.0",
        nodeCount: 2,
        tailscaleInstalled: true,
        error: null,
      }),
    ).toEqual({
      installed: true,
      running: false,
      mode: "headscale_self_hosted",
      version: "0.23.0",
      nodeCount: 2,
      tailscaleInstalled: true,
      error: null,
    });
  });

  it("normalizes nested server fullStatus() shape", () => {
    expect(
      normalizeMeshStatus({
        mode: "local_only",
        headscale: {
          installed: true,
          managedRunning: true,
          version: "0.23.0",
          error: null,
        },
        tailscale: { installed: false },
        nodes: [{ id: "1" }, { id: "2" }, { id: "3" }],
      }),
    ).toEqual({
      installed: true,
      running: true,
      mode: "local_only",
      version: "0.23.0",
      nodeCount: 3,
      tailscaleInstalled: false,
      error: null,
    });
  });

  it("returns null for non-object or unrecognized payloads", () => {
    expect(normalizeMeshStatus(null)).toBeNull();
    expect(normalizeMeshStatus([])).toBeNull();
    expect(normalizeMeshStatus({ foo: "bar" })).toBeNull();
  });
});
