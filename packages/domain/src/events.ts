import { z } from "zod";

/** Normalized timeline event emitted by every harness bridge. */
export const NormalizedEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user_message"), text: z.string() }),
  z.object({ type: z.literal("assistant_delta"), text: z.string() }),
  z.object({ type: z.literal("assistant_message"), text: z.string() }),
  z.object({ type: z.literal("thinking"), text: z.string() }),
  z.object({
    type: z.literal("tool_call"),
    toolCallId: z.string(),
    name: z.string(),
    input: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("tool_result"),
    toolCallId: z.string(),
    name: z.string().optional(),
    output: z.string().optional(),
    error: z.string().optional(),
    isError: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("permission_request"),
    requestId: z.string(),
    title: z.string().optional(),
    description: z.string().optional(),
    toolCallId: z.string().optional(),
  }),
  z.object({
    type: z.literal("permission_response"),
    requestId: z.string(),
    decision: z.enum(["allow", "deny"]),
  }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({
    type: z.literal("status"),
    status: z.enum(["idle", "running", "error"]),
  }),
  /**
   * Calm compaction lifecycle row (blueprint §3B). Bridges must NEVER surface
   * raw compaction summary prose; the timeline renders one row per lifecycle.
   */
  z.object({
    type: z.literal("compaction"),
    compactionId: z.string().optional(),
    status: z.enum(["started", "in_progress", "completed", "failed", "cancelled"]),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("context_usage"),
    usedTokens: z.number().nonnegative(),
    limitTokens: z.number().positive(),
    usedPct: z.number().min(0).max(100),
  }),
  /**
   * Subtle timeline note: the next message on this profile carries a bounded
   * handoff summary because the thread switched profiles mid-conversation.
   */
  z.object({
    type: z.literal("handoff"),
    profileName: z.string(),
  }),
]);
export type NormalizedEvent = z.infer<typeof NormalizedEventSchema>;
export type NormalizedEventType = NormalizedEvent["type"];
