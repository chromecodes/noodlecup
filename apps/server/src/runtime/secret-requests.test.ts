import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type SqliteDb } from "@noodlecup/db";
import { createSecretStore, type SecretStore } from "../secrets/store.js";
import {
  dbConnectionSecretRef,
  SecretRequestError,
  SecretRequestsService,
  secretRequestTargetRef,
} from "./secret-requests.js";
import { mcpEnvSecretRef, mcpHeaderSecretRef } from "./mcp-gateway.js";

let dir: string;
let db: SqliteDb;
let secretStore: SecretStore;
let service: SecretRequestsService;
let broadcast: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "nc-secret-req-"));
  db = openDb(join(dir, "app.db"));
  secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
  broadcast = vi.fn();
  service = new SecretRequestsService({ repos: createRepositories(db), secretStore, broadcast });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("secret-requests", () => {
  it("maps target scopes to SecretStore refs and validates missing targets", () => {
    expect(secretRequestTargetRef({
      targetScope: "mcp_env", targetId: "srv1", envName: "API_KEY", label: "x",
    })).toEqual({ ref: mcpEnvSecretRef("srv1", "API_KEY"), mcpServerId: "srv1", mcpField: "envNames" });
    expect(secretRequestTargetRef({
      targetScope: "mcp_header", targetId: "srv1", envName: "Authorization", label: "x",
    })).toEqual({
      ref: mcpHeaderSecretRef("srv1", "Authorization"), mcpServerId: "srv1", mcpField: "headerNames",
    });
    expect(secretRequestTargetRef({
      targetScope: "database", targetId: "db1", envName: null, label: "x",
    })).toEqual({ ref: dbConnectionSecretRef("db1"), dbConnectionId: "db1" });
    expect(secretRequestTargetRef({
      targetScope: "global", targetId: null, envName: "GLOBAL_TOKEN", label: "x",
    })).toEqual({ ref: "global:GLOBAL_TOKEN" });
    expect(secretRequestTargetRef({
      targetScope: "global", targetId: null, envName: null, label: "My Label",
    })).toEqual({ ref: "global:My Label" });
    expect(secretRequestTargetRef({
      targetScope: "project", targetId: "proj1", envName: null, label: "PROJECT_KEY",
    })).toEqual({ ref: "project:proj1:PROJECT_KEY" });

    expect(() => secretRequestTargetRef({
      targetScope: "mcp_env", targetId: null, envName: "K", label: "x",
    })).toThrow(SecretRequestError);
    expect(() => secretRequestTargetRef({
      targetScope: "mcp_env", targetId: "srv", envName: null, label: "x",
    })).toThrow(/envName/);
    expect(() => secretRequestTargetRef({
      targetScope: "database", targetId: null, envName: null, label: "x",
    })).toThrow(/targetId/);
    expect(() => secretRequestTargetRef({
      targetScope: "project", targetId: "p", envName: null, label: "  ",
    })).toThrow(/envName or label/);
  });

  it("fulfills MCP env/header requests, ensures key names, stores values only in SecretStore, and broadcasts without values", async () => {
    const repos = createRepositories(db);
    const server = repos.mcpServers.create({
      name: "my-mcp",
      transport: "http",
      url: "https://mcp.example.com/mcp",
    });
    const envReq = service.create({
      label: "API key",
      reason: "needed for tool calls",
      envName: "API_TOKEN",
      targetScope: "mcp_env",
      targetId: server.id,
    });
    expect(envReq.status).toBe("pending");
    expect(broadcast).toHaveBeenLastCalledWith({ type: "secret_request_updated", request: envReq });
    expect(service.list({ status: "pending" }).map((r) => r.id)).toEqual([envReq.id]);

    const fulfilled = await service.fulfill(envReq.id, "env-super-secret");
    expect(fulfilled.status).toBe("fulfilled");
    expect(fulfilled.resolvedAt).not.toBeNull();
    expect(await secretStore.get(mcpEnvSecretRef(server.id, "API_TOKEN"))).toBe("env-super-secret");
    expect(repos.mcpServers.get(server.id)?.envNames).toContain("API_TOKEN");

    const lastBroadcast = broadcast.mock.calls.at(-1)![0];
    expect(lastBroadcast.type).toBe("secret_request_updated");
    expect(lastBroadcast.request.status).toBe("fulfilled");
    expect(JSON.stringify(lastBroadcast)).not.toContain("env-super-secret");
    expect(JSON.stringify(service.list())).not.toContain("env-super-secret");

    const headerReq = service.create({
      label: "Auth header",
      reason: "oauth header",
      envName: "Authorization",
      targetScope: "mcp_header",
      targetId: server.id,
    });
    const headerFulfilled = await service.fulfill(headerReq.id, "Bearer header-secret");
    expect(headerFulfilled.status).toBe("fulfilled");
    expect(await secretStore.get(mcpHeaderSecretRef(server.id, "Authorization"))).toBe("Bearer header-secret");
    expect(repos.mcpServers.get(server.id)?.headerNames).toContain("Authorization");
  });

  it("fulfills database/global/project requests and updates db hasSecret metadata", async () => {
    const repos = createRepositories(db);
    const conn = repos.dbConnections.create({
      label: "Prod DB", engine: "postgres", host: "db.example.com", databaseName: "app",
    });
    expect(conn.hasSecret).toBe(false);
    const dbReq = service.create({
      label: "DSN", reason: "connect to db", targetScope: "database", targetId: conn.id,
    });
    await service.fulfill(dbReq.id, "postgres://user:pass@db.example.com/app");
    expect(await secretStore.get(dbConnectionSecretRef(conn.id))).toBe("postgres://user:pass@db.example.com/app");
    expect(repos.dbConnections.get(conn.id)?.hasSecret).toBe(true);
    expect(JSON.stringify(repos.dbConnections.get(conn.id))).not.toContain("postgres://user:pass");

    const globalReq = service.create({
      label: "Global token", reason: "shared", envName: "SHARED_TOKEN", targetScope: "global",
    });
    await service.fulfill(globalReq.id, "global-secret-value");
    expect(await secretStore.get("global:SHARED_TOKEN")).toBe("global-secret-value");

    const projectReq = service.create({
      label: "Project key", reason: "project only", envName: "PROJ_KEY", targetScope: "project", targetId: "proj-1",
    });
    await service.fulfill(projectReq.id, "project-secret-value");
    expect(await secretStore.get("project:proj-1:PROJ_KEY")).toBe("project-secret-value");
    expect(JSON.stringify(broadcast.mock.calls)).not.toContain("secret-value");
  });

  it("cancels pending requests and rejects resolving again or unknown ids", async () => {
    const req = service.create({
      label: "Later", reason: "wait", targetScope: "global", envName: "LATER_KEY",
    });
    const cancelled = service.cancel(req.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.resolvedAt).not.toBeNull();
    expect(broadcast).toHaveBeenLastCalledWith({ type: "secret_request_updated", request: cancelled });

    await expect(service.fulfill(req.id, "x")).rejects.toMatchObject({ code: "invalid_state" });
    expect(() => service.cancel(req.id)).toThrow(SecretRequestError);
    expect(() => service.cancel("missing")).toThrow(/not found/);
    service.create({ label: "G", reason: "r", targetScope: "global", envName: "OTHER" });
    await expect(service.fulfill("missing", "x")).rejects.toMatchObject({ code: "not_found" });
  });

  it("fails with invalid_target when the referenced MCP server or DB connection is missing", async () => {
    const req = service.create({
      label: "X", reason: "y", envName: "KEY", targetScope: "mcp_env", targetId: "missing-server",
    });
    await expect(service.fulfill(req.id, "secret")).rejects.toMatchObject({ code: "invalid_target" });
    expect(service.get(req.id)?.status).toBe("pending");

    const dbReq = service.create({
      label: "DSN", reason: "y", targetScope: "database", targetId: "missing-db",
    });
    await expect(service.fulfill(dbReq.id, "dsn")).rejects.toMatchObject({ code: "invalid_target" });
  });
});
