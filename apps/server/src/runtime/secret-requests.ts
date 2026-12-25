import type {
  CreateSecretRequestInput,
  SecretRequestRecord,
  SecretTargetScope,
} from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import type { SecretStore } from "../secrets/store.js";
import { mcpEnvSecretRef, mcpHeaderSecretRef } from "./mcp-gateway.js";

export type SecretRequestErrorCode = "not_found" | "invalid_state" | "invalid_target";

export class SecretRequestError extends Error {
  constructor(
    public readonly code: SecretRequestErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SecretRequestError";
  }
}

export interface SecretRequestsServiceOptions {
  repos: Repositories;
  secretStore: SecretStore;
  /** WS broadcast hook (payload never includes the secret value). */
  broadcast?: (payload: unknown) => void;
}

export function dbConnectionSecretRef(connectionId: string): string {
  return `db:${connectionId}:dsn`;
}

/**
 * Resolves the SecretStore ref for a request + ensures the target record
 * metadata (key names / hasSecret) reflects the stored secret WITHOUT ever
 * persisting the value outside SecretStore.
 */
export function secretRequestTargetRef(
  request: Pick<SecretRequestRecord, "targetScope" | "targetId" | "envName" | "label">,
): { ref: string; mcpServerId?: string; mcpField?: "envNames" | "headerNames"; dbConnectionId?: string } {
  const scope: SecretTargetScope = request.targetScope;
  const labelOrEnv = (request.envName ?? request.label ?? "").trim();
  if (scope === "mcp_env" || scope === "mcp_header") {
    const serverId = request.targetId?.trim();
    const key = request.envName?.trim();
    if (!serverId) throw new SecretRequestError("invalid_target", "Secret request is missing MCP server targetId");
    if (!key) {
      throw new SecretRequestError(
        "invalid_target",
        `Secret request is missing envName for ${scope === "mcp_env" ? "MCP env" : "MCP header"} target`,
      );
    }
    return {
      ref: scope === "mcp_env" ? mcpEnvSecretRef(serverId, key) : mcpHeaderSecretRef(serverId, key),
      mcpServerId: serverId,
      mcpField: scope === "mcp_env" ? "envNames" : "headerNames",
    };
  }
  if (scope === "database") {
    const connectionId = request.targetId?.trim();
    if (!connectionId) throw new SecretRequestError("invalid_target", "Database secret request requires targetId");
    return { ref: dbConnectionSecretRef(connectionId), dbConnectionId: connectionId };
  }
  if (scope === "project") {
    const projectId = request.targetId?.trim();
    if (!projectId) throw new SecretRequestError("invalid_target", "Project secret request requires targetId");
    if (!labelOrEnv) throw new SecretRequestError("invalid_target", "Project secret request requires envName or label");
    return { ref: `project:${projectId}:${labelOrEnv}` };
  }
  // global
  if (!labelOrEnv) throw new SecretRequestError("invalid_target", "Global secret request requires envName or label");
  return { ref: `global:${labelOrEnv}` };
}

/**
 * Coordinates `secret_requests` rows + SecretStore fulfillment + WS broadcast.
 * Secret values enter only through `fulfill(value)` and are written straight
 * to SecretStore — never SQLite, logs, or the `secret_request_updated` event.
 */
export class SecretRequestsService {
  private readonly repos: Repositories;
  private readonly secretStore: SecretStore;
  private readonly broadcast: (payload: unknown) => void;

  constructor(opts: SecretRequestsServiceOptions) {
    this.repos = opts.repos;
    this.secretStore = opts.secretStore;
    this.broadcast = opts.broadcast ?? (() => {});
  }

  list(filter: { status?: string } = {}): SecretRequestRecord[] {
    return this.repos.secretRequests.list(filter.status ? { status: filter.status } : {});
  }

  get(id: string): SecretRequestRecord | null {
    return this.repos.secretRequests.get(id);
  }

  create(input: CreateSecretRequestInput): SecretRequestRecord {
    const created = this.repos.secretRequests.create({
      ...(input.actorId !== undefined ? { actorId: input.actorId } : {}),
      threadId: input.threadId ?? null,
      label: input.label,
      reason: input.reason,
      envName: input.envName ?? null,
      targetScope: input.targetScope,
      targetId: input.targetId ?? null,
    });
    this.broadcast({ type: "secret_request_updated", request: created });
    return created;
  }

  async fulfill(id: string, value: string): Promise<SecretRequestRecord> {
    const request = this.repos.secretRequests.get(id);
    if (!request) throw new SecretRequestError("not_found", "Secret request not found");
    if (request.status !== "pending") {
      throw new SecretRequestError("invalid_state", `Secret request is already ${request.status}`);
    }
    const target = secretRequestTargetRef(request);
    if (target.mcpServerId) {
      const server = this.repos.mcpServers.get(target.mcpServerId);
      if (!server) throw new SecretRequestError("invalid_target", "MCP server not found for secret request");
      const key = request.envName!.trim();
      if (target.mcpField === "envNames") {
        if (!server.envNames.includes(key)) {
          this.repos.mcpServers.patch(server.id, { envNames: [...server.envNames, key] });
        }
      } else if (!server.headerNames.includes(key)) {
        this.repos.mcpServers.patch(server.id, { headerNames: [...server.headerNames, key] });
      }
    }
    if (target.dbConnectionId) {
      const conn = this.repos.dbConnections.get(target.dbConnectionId);
      if (!conn) throw new SecretRequestError("invalid_target", "Database connection not found for secret request");
      if (!conn.hasSecret) this.repos.dbConnections.patch(conn.id, { hasSecret: true });
    }
    await this.secretStore.set(target.ref, value);
    const resolved = this.repos.secretRequests.resolve(id, "fulfilled");
    if (!resolved) throw new SecretRequestError("not_found", "Secret request not found");
    this.broadcast({ type: "secret_request_updated", request: resolved });
    return resolved;
  }

  cancel(id: string): SecretRequestRecord {
    const request = this.repos.secretRequests.get(id);
    if (!request) throw new SecretRequestError("not_found", "Secret request not found");
    if (request.status !== "pending") {
      throw new SecretRequestError("invalid_state", `Secret request is already ${request.status}`);
    }
    const resolved = this.repos.secretRequests.resolve(id, "cancelled");
    if (!resolved) throw new SecretRequestError("not_found", "Secret request not found");
    this.broadcast({ type: "secret_request_updated", request: resolved });
    return resolved;
  }
}
