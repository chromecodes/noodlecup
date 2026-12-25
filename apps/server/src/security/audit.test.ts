import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRepositories, openDb, type Repositories, type SqliteDb } from "@noodlecup/db";
import { auditLog, resolveAuditActor } from "./audit.js";
import { REDACTED } from "./redact.js";

let db: SqliteDb;
let repos: Repositories;

beforeEach(() => {
  db = openDb(":memory:");
  repos = createRepositories(db);
});

afterEach(() => {
  db.close();
});

describe("resolveAuditActor", () => {
  it("normalizes string/object actors and defaults to local-user", () => {
    expect(resolveAuditActor("alice")).toBe("alice");
    expect(resolveAuditActor("  alice  ")).toBe("alice");
    expect(resolveAuditActor("   ")).toBe("local-user");
    expect(resolveAuditActor({ actorId: "bob" })).toBe("bob");
    expect(resolveAuditActor({ actorId: "" })).toBe("local-user");
    expect(resolveAuditActor({ headers: {} } as any)).toBe("local-user");
    expect(resolveAuditActor(null)).toBe("local-user");
    expect(resolveAuditActor(undefined)).toBe("local-user");
  });
});

describe("auditLog", () => {
  it("always redacts sensitive metadata before persisting", () => {
    const meta = {
      password: "p@ssword",
      token: "tok-123",
      client_secret: "cs-value",
      authorization: "Bearer super.secret.jwt",
      nested: {
        apiKey: "api-key-value",
        note: "authorization Bearer abc.def and sk-abcdefgh12345",
        dsn: "postgres://user:pw123@db/app",
        count: 3,
      },
      safe: "visible",
    };
    const event = auditLog(
      repos,
      "tester",
      "secret.fulfill",
      { type: "secret_request", id: "sr-1" },
      "ok",
      meta,
    );
    expect(event.actorId).toBe("tester");
    expect(event.action).toBe("secret.fulfill");
    expect(event.targetType).toBe("secret_request");
    expect(event.targetId).toBe("sr-1");
    expect(event.outcome).toBe("ok");
    expect(event.meta).toEqual({
      password: REDACTED,
      token: REDACTED,
      client_secret: REDACTED,
      authorization: REDACTED,
      nested: {
        apiKey: REDACTED,
        note: `authorization Bearer ${REDACTED} and ${REDACTED}`,
        dsn: REDACTED,
        count: 3,
      },
      safe: "visible",
    });
    // Original input object is never mutated.
    expect(meta.password).toBe("p@ssword");
    expect(meta.nested.apiKey).toBe("api-key-value");

    const stored = repos.auditEvents.get(event.id)!;
    expect(stored).toEqual(event);
    const serialized = JSON.stringify(stored);
    for (const raw of ["p@ssword", "tok-123", "cs-value", "super.secret.jwt", "api-key-value", "pw123", "sk-abcdefgh12345"]) {
      expect(serialized).not.toContain(raw);
    }
  });

  it("defaults actor/meta and supports Fastify-like requests and all outcomes", () => {
    const reqLike = { headers: {}, id: "req-1" } as any;
    const denied = auditLog(repos, reqLike, "mcp.oauth.callback", { type: "mcp_server", id: "s1" }, "denied");
    expect(denied.actorId).toBe("local-user");
    expect(denied.meta).toEqual({});
    expect(denied.outcome).toBe("denied");

    const error = auditLog(repos, { actorId: "worker" }, "ssh.exec", null, "error", { exitCode: 2 });
    expect(error.actorId).toBe("worker");
    expect(error.targetType).toBeNull();
    expect(error.targetId).toBeNull();
    expect(error.outcome).toBe("error");
    expect(error.meta).toEqual({ exitCode: 2 });
    expect(repos.auditEvents.count()).toBe(2);
  });
});
