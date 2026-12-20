export { NOODLECUP_VERSION } from "@noodlecup/domain";
export * from "./util.js";
export * from "./acp/client.js";
export * from "./antigravity/index.js";
export * from "./opencode/index.js";
export * from "./pi/index.js";
export * from "./mock/index.js";

import type { HarnessBridge, HarnessId } from "@noodlecup/domain";
import { AntigravityBridge } from "./antigravity/index.js";
import { OpencodeBridge } from "./opencode/index.js";
import { PiBridge } from "./pi/index.js";
import { MockBridge } from "./mock/index.js";

export function createBridge(harnessId: HarnessId): HarnessBridge {
  switch (harnessId) {
    case "pi": return new PiBridge();
    case "antigravity": return new AntigravityBridge();
    case "opencode": return new OpencodeBridge();
    case "mock": return new MockBridge();
  }
}

export function createAllBridges(): Record<HarnessId, HarnessBridge> {
  return { pi: new PiBridge(), antigravity: new AntigravityBridge(), opencode: new OpencodeBridge(), mock: new MockBridge() };
}
