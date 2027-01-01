import { describe } from "vitest";
import { createPureRouterFixture, runRoomRouterConformance } from "./conformance.js";

describe("RelayRoomRouter conformance (pure core)", () => {
  runRoomRouterConformance(createPureRouterFixture);
});
