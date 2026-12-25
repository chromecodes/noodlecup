import { describe, it, expect } from "vitest";
import {
  REDACTED,
  redactError,
  redactObject,
  redactSecrets,
  safeErrorResponse,
  SENSITIVE_KEY_RE,
} from "./redact.js";

describe("redactSecrets", () => {
  it("masks token prefixes, Bearer headers, and DSN credentials", () => {
    expect(redactSecrets("key sk-abc123456789 done")).toBe(`key ${REDACTED} done`);
    expect(redactSecrets("ghp_abcdef123456")).toBe(REDACTED);
    expect(redactSecrets("gho_abcdef123456")).toBe(REDACTED);
    expect(redactSecrets("xoxb-1234-5678")).toBe(REDACTED);
    expect(redactSecrets("Authorization: Bearer eyJhbGciOi.payload.sig")).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
    expect(redactSecrets("postgres://user:supersecret@db.local:5432/app")).toBe(
      "postgres://user:***@db.local:5432/app",
    );
  });

  it("leaves ordinary text and empty input untouched", () => {
    expect(redactSecrets("")).toBe("");
    expect(redactSecrets("hello world, task complete")).toBe("hello world, task complete");
  });
});

describe("redactObject", () => {
  it("masks sensitive keys recursively and does not mutate the input", () => {
    const sensitiveKeys = [
      "secret",
      "mySecret",
      "token",
      "refresh_token",
      "access_token",
      "client_secret",
      "password",
      "passwd",
      "apiKey",
      "api-key",
      "api_key",
      "authorization",
      "cookie",
      "dsn",
      "private_key",
    ];
    for (const key of sensitiveKeys) {
      expect(SENSITIVE_KEY_RE.test(key)).toBe(true);
    }

    const input = {
      action: "test",
      password: "p@ss",
      nested: {
        client_secret: "client-secret-value",
        apiKey: "key-123",
        list: [{ authorization: "Bearer abc.def" }, "plain"],
        note: "uses sk-secretvalue123 here",
        dsn: "postgres://u:p@h/db",
      },
      cookie: "session=abc",
    };
    const copy = JSON.parse(JSON.stringify(input));
    const out = redactObject(input);
    expect(input).toEqual(copy);
    expect(out.password).toBe(REDACTED);
    expect(out.nested.client_secret).toBe(REDACTED);
    expect(out.nested.apiKey).toBe(REDACTED);
    expect(out.nested.list[0]).toEqual({ authorization: REDACTED });
    expect(out.nested.note).toBe(`uses ${REDACTED} here`);
    expect(out.nested.dsn).toBe(REDACTED);
    expect(out.cookie).toBe(REDACTED);
    expect(out.action).toBe("test");
  });

  it("handles arrays, errors, primitives, and circular references safely", () => {
    const err = new Error("failed with Bearer abc.def");
    const obj: Record<string, unknown> = { list: ["ok", "sk-abcdef1234"], err };
    obj.self = obj;
    const out = redactObject(obj) as Record<string, unknown>;
    expect(out.list).toEqual(["ok", REDACTED]);
    expect(out.err).toEqual({ name: "Error", message: `failed with Bearer ${REDACTED}` });
    expect(out.self).toBe("[Circular]");
    expect(redactObject(null)).toBeNull();
    expect(redactObject(42)).toBe(42);
    expect(redactObject(true)).toBe(true);
  });
});

describe("redactError + safeErrorResponse", () => {
  it("redacts error messages and names", () => {
    const out = redactError(new Error("connect postgres://u:pw123@h/db failed"));
    expect(out.name).toBe("Error");
    expect(out.message).not.toContain("pw123");
    expect(out.message).toContain("postgres://u:***@");
    expect(redactError("plain secret sk-abcdefgh").message).not.toContain("sk-abcdefgh");
    expect(redactError(undefined).message).toBe("unknown error");
  });

  it("returns generic message for 5xx and redacted message for 4xx", () => {
    expect(safeErrorResponse(new Error("db password hunter2 failed"))).toEqual({
      statusCode: 500,
      error: "internal server error",
    });
    expect(safeErrorResponse(new Error("boom"), 503)).toEqual({
      statusCode: 503,
      error: "internal server error",
    });
    const bad = safeErrorResponse(new Error("bad token Bearer abc.def"), 400);
    expect(bad.statusCode).toBe(400);
    expect(bad.error).not.toContain("abc.def");
    expect(bad.error).toContain("bad token");
    const withStatus = Object.assign(new Error("missing field"), { statusCode: 422 });
    expect(safeErrorResponse(withStatus)).toEqual({ statusCode: 422, error: "missing field" });
    expect(safeErrorResponse({ message: "dsn postgres://u:pw@h/db" }, 400).error).not.toContain("pw@");
    expect(safeErrorResponse(undefined).statusCode).toBe(500);
  });
});
