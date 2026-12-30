import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { buildBrainstormTemplate, estimateTokens } from "@noodlecup/domain";
import { registerBrainstormRoutes } from "./brainstorm-routes.js";

async function withServer(
  fn: (ctx: {
    app: ReturnType<typeof Fastify>;
    repos: ReturnType<typeof createRepositories>;
    dir: string;
    broadcasts: Array<Record<string, any>>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-brainstorm-routes-"));
  const db = openDb(join(dir, "app.db"));
  const repos = createRepositories(db);
  const broadcasts: Array<Record<string, any>> = [];
  const app = Fastify();
  registerBrainstormRoutes(app, {
    repos,
    broadcast: (payload) => broadcasts.push(payload as Record<string, any>),
  });
  await app.ready();
  try {
    await fn({ app, repos, dir, broadcasts });
  } finally {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("brainstorm routes — boards", () => {
  it("supports templates, explicit scenes, search/filter, optimistic concurrency, compile-on-patch, and broadcasts", async () => {
    await withServer(async ({ app, repos, dir, broadcasts }) => {
      const project = repos.projects.create({ name: "Demo", rootPath: join(dir, "demo") });

      // Invalid payloads → 400.
      expect(
        (await app.inject({ method: "POST", url: "/api/brainstorms", payload: {} })).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/brainstorms",
            payload: { title: "Bad template", templateId: "unknown" },
          })
        ).statusCode,
      ).toBe(400);

      // Template board.
      const created = await app.inject({
        method: "POST",
        url: "/api/brainstorms",
        payload: {
          title: "Checkout flow",
          projectId: project.id,
          threadId: "thread-1",
          templateId: "flowchart",
        },
      });
      expect(created.statusCode).toBe(201);
      const flow = created.json().board;
      expect(flow).toMatchObject({
        projectId: project.id,
        threadId: "thread-1",
        title: "Checkout flow",
        version: 1,
      });
      expect(JSON.parse(flow.semanticJson).nodes).toHaveLength(4);
      expect(flow.asciiCache).toContain("Start");
      expect(broadcasts).toHaveLength(1);
      expect(broadcasts[0]).toEqual({
        type: "brainstorm_updated",
        boardId: flow.id,
        threadId: "thread-1",
        projectId: project.id,
        version: 1,
        updatedAt: flow.updatedAt,
      });

      // Default blank template.
      const blankRes = await app.inject({
        method: "POST",
        url: "/api/brainstorms",
        payload: { title: "Blank board", projectId: project.id },
      });
      expect(blankRes.statusCode).toBe(201);
      const blank = blankRes.json().board;
      expect(blank.threadId).toBeNull();
      expect(JSON.parse(blank.semanticJson)).toEqual({ nodes: [], edges: [] });
      expect(blank.version).toBe(1);

      // Explicit scene JSON accepted as a serialized string or an object.
      const sequenceScene = buildBrainstormTemplate("sequence").sceneJson;
      const explicitRes = await app.inject({
        method: "POST",
        url: "/api/brainstorms",
        payload: { title: "Custom sequence", sceneJson: sequenceScene },
      });
      expect(explicitRes.statusCode).toBe(201);
      expect(JSON.parse(explicitRes.json().board.semanticJson).nodes).toHaveLength(3);

      const objectScene = {
        type: "excalidraw",
        elements: [
          {
            id: "only-box",
            type: "rectangle",
            x: 10,
            y: 10,
            width: 120,
            height: 60,
          },
        ],
      };
      const objectRes = await app.inject({
        method: "POST",
        url: "/api/brainstorms",
        payload: { title: "Object scene", sceneJson: objectScene },
      });
      expect(objectRes.statusCode).toBe(201);
      expect(JSON.parse(objectRes.json().board.semanticJson).nodes).toHaveLength(1);

      // List + filters + search.
      const listAll = await app.inject({ method: "GET", url: "/api/brainstorms" });
      expect(listAll.statusCode).toBe(200);
      expect(listAll.json().boards).toHaveLength(4);
      const byProject = await app.inject({
        method: "GET",
        url: `/api/brainstorms?projectId=${project.id}`,
      });
      expect(byProject.json().boards).toHaveLength(2);
      const byThread = await app.inject({
        method: "GET",
        url: "/api/brainstorms?threadId=thread-1",
      });
      expect(byThread.json().boards.map((b: any) => b.id)).toEqual([flow.id]);
      const byQuery = await app.inject({ method: "GET", url: "/api/brainstorms?q=CHECKOUT" });
      expect(byQuery.json().boards.map((b: any) => b.id)).toEqual([flow.id]);

      // Detail + 404.
      const detail = await app.inject({ method: "GET", url: `/api/brainstorms/${flow.id}` });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({
        board: { id: flow.id },
        decisions: [],
        tasks: [],
      });
      expect(
        (await app.inject({ method: "GET", url: "/api/brainstorms/missing" })).statusCode,
      ).toBe(404);

      // PATCH invalid / missing.
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: `/api/brainstorms/${flow.id}`,
            payload: { expectedVersion: 0 },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: "/api/brainstorms/missing",
            payload: { title: "Nope" },
          })
        ).statusCode,
      ).toBe(404);

      // PATCH title bumps version and broadcasts.
      const renamed = await app.inject({
        method: "PATCH",
        url: `/api/brainstorms/${flow.id}`,
        payload: { title: "Checkout flow v2", expectedVersion: 1 },
      });
      expect(renamed.statusCode).toBe(200);
      expect(renamed.json().board).toMatchObject({
        title: "Checkout flow v2",
        version: 2,
        sceneJson: flow.sceneJson,
      });
      expect(broadcasts.at(-1)).toMatchObject({
        type: "brainstorm_updated",
        boardId: flow.id,
        version: 2,
      });

      // Stale expectedVersion → 409 conflict, no mutation, no broadcast.
      const beforeConflict = broadcasts.length;
      const stale = await app.inject({
        method: "PATCH",
        url: `/api/brainstorms/${flow.id}`,
        payload: { title: "Clobber", expectedVersion: 1 },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({
        statusCode: 409,
        currentVersion: 2,
        board: { id: flow.id, title: "Checkout flow v2", version: 2 },
      });
      expect(repos.brainstorm.get(flow.id)?.title).toBe("Checkout flow v2");
      expect(broadcasts).toHaveLength(beforeConflict);

      // PATCH sceneJson recompiles semantic + ascii and bumps version.
      const patched = await app.inject({
        method: "PATCH",
        url: `/api/brainstorms/${flow.id}`,
        payload: { sceneJson: sequenceScene, expectedVersion: 2 },
      });
      expect(patched.statusCode).toBe(200);
      const next = patched.json().board;
      expect(next.version).toBe(3);
      expect(JSON.parse(next.semanticJson).nodes).toHaveLength(3);
      expect(next.asciiCache).toContain("Database");
      expect(broadcasts.at(-1)).toMatchObject({ boardId: flow.id, version: 3 });

      // Re-link thread/project (nullable fields) still bumps version.
      const moved = await app.inject({
        method: "PATCH",
        url: `/api/brainstorms/${flow.id}`,
        payload: { threadId: "thread-2", projectId: null, expectedVersion: 3 },
      });
      expect(moved.statusCode).toBe(200);
      expect(moved.json().board).toMatchObject({
        version: 4,
        threadId: "thread-2",
        projectId: null,
      });
      expect(broadcasts.at(-1)).toMatchObject({
        boardId: flow.id,
        threadId: "thread-2",
        projectId: null,
        version: 4,
      });

      // DELETE → 204 + broadcast; repeated delete → 404.
      const del = await app.inject({ method: "DELETE", url: `/api/brainstorms/${flow.id}` });
      expect(del.statusCode).toBe(204);
      expect(broadcasts.at(-1)).toMatchObject({
        type: "brainstorm_updated",
        boardId: flow.id,
      });
      expect((await app.inject({ method: "DELETE", url: `/api/brainstorms/${flow.id}` })).statusCode).toBe(404);
      const remaining = await app.inject({ method: "GET", url: "/api/brainstorms" });
      expect(remaining.json().boards.some((b: any) => b.id === flow.id)).toBe(false);
    });
  });
});

describe("brainstorm routes — compiled views", () => {
  it("returns ascii/mermaid/semantic with honest token estimates and rejects invalid formats", async () => {
    await withServer(async ({ app, repos }) => {
      const board = repos.brainstorm.create({
        title: "Flow",
        sceneJson: buildBrainstormTemplate("flowchart").sceneJson,
      });

      const ascii = await app.inject({
        method: "GET",
        url: `/api/brainstorms/${board.id}/compiled`,
      });
      expect(ascii.statusCode).toBe(200);
      const asciiJson = ascii.json();
      expect(asciiJson).toMatchObject({
        boardId: board.id,
        version: 1,
        format: "ascii",
        estimated: true,
      });
      expect(asciiJson.content).toContain("Start");
      expect(asciiJson.approxTokens).toBe(estimateTokens(asciiJson.content));
      expect(asciiJson.approxTokens).toBeGreaterThan(0);

      const mermaid = await app.inject({
        method: "GET",
        url: `/api/brainstorms/${board.id}/compiled?format=mermaid`,
      });
      expect(mermaid.statusCode).toBe(200);
      expect(mermaid.json().format).toBe("mermaid");
      expect(mermaid.json().content.startsWith("flowchart TD")).toBe(true);
      expect(mermaid.json().content).toContain("Start");

      const semantic = await app.inject({
        method: "GET",
        url: `/api/brainstorms/${board.id}/compiled?format=semantic`,
      });
      expect(semantic.statusCode).toBe(200);
      expect(semantic.json().format).toBe("semantic");
      expect(JSON.parse(semantic.json().content)).toEqual(JSON.parse(board.semanticJson));
      expect(semantic.json().approxTokens).toBe(estimateTokens(semantic.json().content));

      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/brainstorms/${board.id}/compiled?format=xml`,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (await app.inject({ method: "GET", url: "/api/brainstorms/missing/compiled" })).statusCode,
      ).toBe(404);

      // Compiled output tracks version/scene updates.
      repos.brainstorm.update(board.id, {
        sceneJson: buildBrainstormTemplate("sequence").sceneJson,
        expectedVersion: 1,
      });
      const updated = await app.inject({
        method: "GET",
        url: `/api/brainstorms/${board.id}/compiled?format=ascii`,
      });
      expect(updated.json()).toMatchObject({ version: 2, format: "ascii" });
      expect(updated.json().content).toContain("Database");
    });
  });
});

describe("brainstorm routes — decisions, tasks, calendar", () => {
  it("manages decisions and tasks with ownership checks, broadcasts, and send-to-calendar linking", async () => {
    await withServer(async ({ app, repos, dir, broadcasts }) => {
      const project = repos.projects.create({ name: "Demo", rootPath: join(dir, "demo") });
      const boardRes = await app.inject({
        method: "POST",
        url: "/api/brainstorms",
        payload: {
          title: "Plan",
          projectId: project.id,
          threadId: "thread-x",
          templateId: "flowchart",
        },
      });
      const board = boardRes.json().board;
      const baseBroadcasts = broadcasts.length;

      // ---- Decisions ----
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/brainstorms/missing/decisions",
            payload: { title: "x" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/decisions`,
            payload: { title: "" },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/decisions`,
            payload: { title: "Bad status", status: "maybe" },
          })
        ).statusCode,
      ).toBe(400);

      const d1Res = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${board.id}/decisions`,
        payload: { title: "Pick database" },
      });
      expect(d1Res.statusCode).toBe(201);
      const d1 = d1Res.json().decision;
      expect(d1).toMatchObject({
        boardId: board.id,
        nodeId: null,
        title: "Pick database",
        status: "open",
        rationale: "",
      });
      expect(broadcasts).toHaveLength(baseBroadcasts + 1);
      expect(broadcasts.at(-1)).toMatchObject({
        type: "brainstorm_updated",
        boardId: board.id,
        threadId: "thread-x",
        projectId: project.id,
        version: board.version,
        updatedAt: repos.brainstorm.get(board.id)!.updatedAt,
      });

      const d2Res = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${board.id}/decisions`,
        payload: {
          title: "Use SQLite",
          status: "accepted",
          rationale: "local-first",
          nodeId: "fc-check",
        },
      });
      expect(d2Res.statusCode).toBe(201);
      const d2 = d2Res.json().decision;
      expect(d2).toMatchObject({
        title: "Use SQLite",
        status: "accepted",
        rationale: "local-first",
        nodeId: "fc-check",
      });

      const d1Patch = await app.inject({
        method: "PATCH",
        url: `/api/brainstorms/${board.id}/decisions/${d1.id}`,
        payload: { status: "rejected", rationale: "too heavy" },
      });
      expect(d1Patch.statusCode).toBe(200);
      expect(d1Patch.json().decision).toMatchObject({
        id: d1.id,
        title: "Pick database",
        status: "rejected",
        rationale: "too heavy",
      });
      expect(broadcasts.at(-1)).toMatchObject({ boardId: board.id, version: board.version });

      // Cross-board decision ownership → 404.
      const otherBoardRes = await app.inject({
        method: "POST",
        url: "/api/brainstorms",
        payload: { title: "Other", templateId: "blank" },
      });
      const otherBoard = otherBoardRes.json().board;
      const otherDecisionRes = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${otherBoard.id}/decisions`,
        payload: { title: "Other decision" },
      });
      const otherDecision = otherDecisionRes.json().decision;
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: `/api/brainstorms/${board.id}/decisions/${otherDecision.id}`,
            payload: { status: "accepted" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/api/brainstorms/${board.id}/decisions/${otherDecision.id}`,
          })
        ).statusCode,
      ).toBe(404);

      const d1Del = await app.inject({
        method: "DELETE",
        url: `/api/brainstorms/${board.id}/decisions/${d1.id}`,
      });
      expect(d1Del.statusCode).toBe(204);
      expect(broadcasts.at(-1)).toMatchObject({ boardId: board.id });
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/api/brainstorms/${board.id}/decisions/${d1.id}`,
          })
        ).statusCode,
      ).toBe(404);

      // ---- Tasks ----
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/brainstorms/missing/tasks",
            payload: { title: "x" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/tasks`,
            payload: { title: "Bad estimate", estTokensP50: -1 },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/tasks`,
            payload: { title: "Bad status", status: "doing" },
          })
        ).statusCode,
      ).toBe(400);

      const t1Res = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${board.id}/tasks`,
        payload: {
          title: "Build API",
          description: "Initial route",
          dependsOn: [],
          taskKind: "backend",
          estTokensP50: 1200,
          estTokensP90: 2400,
        },
      });
      expect(t1Res.statusCode).toBe(201);
      const t1 = t1Res.json().task;
      expect(t1).toMatchObject({
        boardId: board.id,
        title: "Build API",
        description: "Initial route",
        dependsOn: [],
        taskKind: "backend",
        estTokensP50: 1200,
        estTokensP90: 2400,
        actualTokens: null,
        calendarEventId: null,
        status: "draft",
      });
      expect(broadcasts.at(-1)).toMatchObject({ boardId: board.id, version: board.version });

      const t2Res = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${board.id}/tasks`,
        payload: { title: "Wire UI", dependsOn: [t1.id] },
      });
      expect(t2Res.statusCode).toBe(201);
      const t2 = t2Res.json().task;
      expect(t2).toMatchObject({
        title: "Wire UI",
        dependsOn: [t1.id],
        taskKind: "general",
        estTokensP50: null,
        estTokensP90: null,
        status: "draft",
      });

      const t1Patch = await app.inject({
        method: "PATCH",
        url: `/api/brainstorms/${board.id}/tasks/${t1.id}`,
        payload: { description: "Initial route + tests", status: "done", actualTokens: 1100 },
      });
      expect(t1Patch.statusCode).toBe(200);
      expect(t1Patch.json().task).toMatchObject({
        id: t1.id,
        description: "Initial route + tests",
        status: "done",
        actualTokens: 1100,
      });
      expect(broadcasts.at(-1)).toMatchObject({ boardId: board.id, version: board.version });

      // Cross-board task ownership → 404.
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: `/api/brainstorms/${otherBoard.id}/tasks/${t1.id}`,
            payload: { status: "draft" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/api/brainstorms/${otherBoard.id}/tasks/${t1.id}`,
          })
        ).statusCode,
      ).toBe(404);

      // ---- Send to calendar ----
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/tasks/${t1.id}/send-to-calendar`,
            payload: { startAt: 2_000, endAt: 1_000 },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/tasks/${t1.id}/send-to-calendar`,
            payload: { startAt: 1_000, endAt: 2_000, timezone: "Mars/Olympus" },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/brainstorms/${board.id}/tasks/missing/send-to-calendar`,
            payload: { startAt: 1_000, endAt: 2_000 },
          })
        ).statusCode,
      ).toBe(404);

      const startAt = 1_700_000_000_000;
      const endAt = startAt + 3_600_000;
      const calRes = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${board.id}/tasks/${t1.id}/send-to-calendar`,
        payload: { startAt, endAt, timezone: "America/New_York" },
      });
      expect(calRes.statusCode).toBe(200);
      const linked = calRes.json();
      expect(linked.task).toMatchObject({
        id: t1.id,
        status: "scheduled",
        calendarEventId: linked.calendarEvent.id,
      });
      expect(linked.calendarEvent).toMatchObject({
        actorId: "brainstorm",
        projectId: project.id,
        threadId: "thread-x",
        title: "Build API",
        description: "Initial route + tests",
        startAt,
        endAt,
        allDay: false,
        timezone: "America/New_York",
        colorToken: "primary",
        reminderMinutes: null,
        status: "scheduled",
      });
      expect(repos.calendarEvents.get(linked.calendarEvent.id)).toEqual(linked.calendarEvent);
      expect(broadcasts.at(-1)).toMatchObject({
        type: "brainstorm_updated",
        boardId: board.id,
        threadId: "thread-x",
        projectId: project.id,
        version: board.version,
        updatedAt: repos.brainstorm.get(board.id)!.updatedAt,
      });

      // Default timezone resolves through the shared time service.
      const calDefault = await app.inject({
        method: "POST",
        url: `/api/brainstorms/${board.id}/tasks/${t2.id}/send-to-calendar`,
        payload: { startAt, endAt },
      });
      expect(calDefault.statusCode).toBe(200);
      expect(calDefault.json().calendarEvent.timezone.length).toBeGreaterThan(0);
      expect(calDefault.json().task.status).toBe("scheduled");

      // Task delete + detail reflect final state.
      const t2Del = await app.inject({
        method: "DELETE",
        url: `/api/brainstorms/${board.id}/tasks/${t2.id}`,
      });
      expect(t2Del.statusCode).toBe(204);
      expect(broadcasts.at(-1)).toMatchObject({ boardId: board.id });

      const detail = await app.inject({ method: "GET", url: `/api/brainstorms/${board.id}` });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().decisions.map((d: any) => d.id)).toEqual([d2.id]);
      expect(detail.json().tasks.map((t: any) => t.id)).toEqual([t1.id]);
      expect(detail.json().tasks[0]).toMatchObject({
        status: "scheduled",
        calendarEventId: linked.calendarEvent.id,
      });
    });
  });
});
