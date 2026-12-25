import type { AuditEventRecord, AuditOutcome } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import type { FastifyRequest } from "fastify";
import { redactObject } from "./redact.js";

export interface AuditTarget {
  type?: string | null;
  id?: string | null;
}

export type AuditActorInput = string | { actorId?: string | null } | FastifyRequest | null | undefined;

/** Resolve an audit actor id from a string or request-like object. */
export function resolveAuditActor(reqOrActor: AuditActorInput): string {
  if (typeof reqOrActor === "string") {
    const trimmed = reqOrActor.trim();
    return trimmed.length > 0 ? trimmed : "local-user";
  }
  if (reqOrActor && typeof reqOrActor === "object" && !("headers" in reqOrActor)) {
    const actor = (reqOrActor as { actorId?: unknown }).actorId;
    if (typeof actor === "string" && actor.trim().length > 0) return actor.trim();
  }
  return "local-user";
}

/**
 * Append a redacted audit event. `meta` is always passed through
 * `redactObject` before persistence — raw secrets/tokens/DSNs never reach
 * `audit_events`, logs, or API responses.
 */
export function auditLog(
  repos: Repositories,
  reqOrActor: AuditActorInput,
  action: string,
  target: AuditTarget | null | undefined,
  outcome: AuditOutcome,
  meta: Record<string, unknown> = {},
): AuditEventRecord {
  const safeMeta = redactObject(meta ?? {}) as Record<string, unknown>;
  return repos.auditEvents.append({
    actorId: resolveAuditActor(reqOrActor),
    action,
    targetType: target?.type ?? null,
    targetId: target?.id ?? null,
    outcome,
    meta: safeMeta,
  });
}
