import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { createRepositories, openDb } from "@noodlecup/db";
import { defaultTimeSettings } from "@noodlecup/domain";
import { createSecretStore } from "../secrets/store.js";
import { buildApp } from "../app.js";

async function withBackend(
  fn: (ctx: {
    repos: ReturnType<typeof createRepositories>;
    j: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
    close: () => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-cal-"));
  const db = openDb(join(dir, "app.db"));
  const repos = createRepositories(db);
  const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
  const built = await buildApp({
    repos,
    secretStore,
    noodlecupHome: dir,
    allowMock: true,
    sessionIdleMs: 0,
  });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = built.app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  const j = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-json */
    }
    return { status: res.status, json };
  };
  await fn({
    repos,
    j,
    close: async () => {
      await built.close().catch(() => {});
      try {
        db.close();
      } catch {
        /* already closed */
      }
      rmSync(dir, { recursive: true, force: true });
    },
  });
}

describe("time & calendar routes", () => {
  it("serves /api/time/now with the effective settings snapshot", async () => {
    await withBackend(async ({ repos, j, close }) => {
      try {
        repos.timeSettings.put({
          ...defaultTimeSettings("Asia/Dubai"),
          timezone: "Asia/Dubai",
          autoDetectTimezone: false,
        });
        const res = await j("GET", "/api/time/now");
        expect(res.status).toBe(200);
        expect(res.json.snapshot.timezone).toBe("Asia/Dubai");
        expect(res.json.settings.injectTimeContext).toBe(true);
        expect(res.json.snapshot.utcIso).toBe(new Date(res.json.snapshot.epochMs).toISOString());
      } finally {
        await close();
      }
    });
  });

  it("GET/PUT /api/settings/time validates IANA timezones and working-hours ordering", async () => {
    await withBackend(async ({ j, close }) => {
      try {
        const initial = await j("GET", "/api/settings/time");
        expect(initial.status).toBe(200);
        expect(initial.json.detectedTimezone).toBeTruthy();
        expect(initial.json.settings.weekStartsOn).toBe(1);

        const badTz = await j("PUT", "/api/settings/time", {
          ...initial.json.settings,
          timezone: "Mars/Olympus",
        });
        expect(badTz.status).toBe(400);
        expect(badTz.json.error).toContain("IANA");

        const badHours = await j("PUT", "/api/settings/time", {
          ...initial.json.settings,
          timezone: "UTC",
          workingHoursStart: "18:00",
          workingHoursEnd: "09:00",
        });
        expect(badHours.status).toBe(400);
        expect(badHours.json.error).toContain("workingHoursEnd");

        const ok = await j("PUT", "/api/settings/time", {
          ...initial.json.settings,
          timezone: "Europe/Paris",
          autoDetectTimezone: false,
          timeFormat: "12h",
        });
        expect(ok.status).toBe(200);
        expect(ok.json.settings.timezone).toBe("Europe/Paris");
        expect(ok.json.settings.timeFormat).toBe("12h");

        const reread = await j("GET", "/api/settings/time");
        expect(reread.json.settings.timezone).toBe("Europe/Paris");
      } finally {
        await close();
      }
    });
  });

  it("POST/PATCH/DELETE /api/calendar/events with optional linked scheduled prompt", async () => {
    await withBackend(async ({ j, close }) => {
      try {
        const startAt = Date.now() + 3_600_000;
        const created = await j("POST", "/api/calendar/events", {
          title: "Blueprint review",
          startAt,
          endAt: startAt + 30 * 60_000,
          timezone: "UTC",
          colorToken: "warning",
          schedulePrompt: "Prepare the review checklist",
        });
        expect(created.status).toBe(201);
        const event = created.json;
        expect(event.scheduledTaskId).toBeTruthy();

        // The linked prompt is a real scheduled_tasks row anchored at startAt.
        const schedules = await j("GET", "/api/schedules");
        const linked = schedules.json.find((s: any) => s.id === event.scheduledTaskId);
        expect(linked).toBeTruthy();
        expect(linked.prompt).toBe("Prepare the review checklist");
        expect(linked.runAt).toBe(startAt);

        // Range listing merges event + schedule into unified items.
        const listed = await j(
          "GET",
          `/api/calendar/events?from=${startAt - 60_000}&to=${startAt + 60 * 60_000}&includeSchedules=1`,
        );
        expect(listed.status).toBe(200);
        expect(listed.json.events.map((e: any) => e.id)).toEqual([event.id]);
        expect(listed.json.items.some((i: any) => i.kind === "event" && i.id === event.id)).toBe(true);
        expect(listed.json.items.some((i: any) => i.kind === "schedule" && i.id === event.scheduledTaskId)).toBe(true);
        expect(listed.json.time.timezone).toBeTruthy();

        const patched = await j("PATCH", `/api/calendar/events/${event.id}`, { status: "completed" });
        expect(patched.status).toBe(200);
        expect(patched.json.status).toBe("completed");

        const inverted = await j("PATCH", `/api/calendar/events/${event.id}`, {
          startAt: patched.json.endAt + 10,
          endAt: patched.json.endAt,
        });
        expect(inverted.status).toBe(400);

        const deleted = await j("DELETE", `/api/calendar/events/${event.id}?cancelSchedule=1`);
        expect(deleted.status).toBe(200);
        expect(deleted.json.scheduleCancelled).toBe(true);
        expect((await j("GET", "/api/schedules")).json.find((s: any) => s.id === event.scheduledTaskId)).toBeUndefined();

        const missing = await j("GET", "/api/calendar/events");
        expect(missing.status).toBe(200);
        expect(missing.json.events).toEqual([]);
      } finally {
        await close();
      }
    });
  });
});
