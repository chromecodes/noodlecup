import { describe, expect, it } from "vitest";
import { createRepositories, openDb } from "@noodlecup/db";
import { OrchestratorLoop } from "./orchestrator-loop.js";

describe("OrchestratorLoop", () => {
  it("runs open -> plan -> dispatch -> verify -> done", async () => {
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "P", rootPath: "/tmp/nc-orch-pass" });
      const ticket = repos.tickets.create({
        projectId: project.id,
        task: "Fix login",
        type: "bug",
        criteria: ["tests pass"],
      });

      const prompts: string[] = [];
      const loop = new OrchestratorLoop(repos, {
        dispatch: async (_t, prompt) => {
          prompts.push(prompt);
          return { ok: true };
        },
        verify: async () => ({ ok: true, summary: "all green" }),
      });

      const finalTicket = await loop.run(ticket.id);
      expect(finalTicket?.status).toBe("done");
      expect(finalTicket?.outcome).toBe("all green");
      expect(finalTicket?.attemptCount).toBe(0);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("Fix login");
      const kinds = repos.ticketSteps.listByTicket(ticket.id).map((s) => s.kind);
      expect(kinds).toEqual(["plan", "dispatch", "verifying", "verification_passed", "done"]);
    } finally {
      db.close();
    }
  });

  it("retries up to verificationMaxAttempts (3) then escalates to blocked", async () => {
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "P", rootPath: "/tmp/nc-orch-fail" });
      const ticket = repos.tickets.create({
        projectId: project.id,
        task: "Flaky build",
        type: "bug",
      });

      let attempts = 0;
      const loop = new OrchestratorLoop(repos, {
        config: { verificationMaxAttempts: 3 },
        dispatch: async () => {
          attempts++;
          return { ok: true };
        },
        verify: async () => ({ ok: false, error: `boom #${attempts}` }),
      });

      const finalTicket = await loop.run(ticket.id);
      expect(attempts).toBe(3);
      expect(finalTicket?.status).toBe("blocked");
      expect(finalTicket?.attemptCount).toBe(3);
      expect(finalTicket?.blockers).toContain("Verification failed after 3 attempt(s)");
      expect(finalTicket?.leaseHolderId).toBeNull();
    } finally {
      db.close();
    }
  });

  it("resumes in_progress and verifying tickets purely from SQLite after restart", async () => {
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "P", rootPath: "/tmp/nc-orch-resume" });
      const t1 = repos.tickets.create({ projectId: project.id, task: "Resume A", type: "feature" });
      const t2 = repos.tickets.create({ projectId: project.id, task: "Resume B", type: "feature" });
      const tDone = repos.tickets.create({ projectId: project.id, task: "Already Done", type: "feature" });

      // Simulate pre-crash state written by a dead orchestrator instance.
      repos.ticketSteps.append({ ticketId: t1.id, actorId: "local-user", role: "orchestrator", kind: "plan", summary: "p1" });
      repos.tickets.update(t1.id, { status: "in_progress", attemptCount: 1 });
      repos.ticketSteps.append({ ticketId: t2.id, actorId: "local-user", role: "orchestrator", kind: "plan", summary: "p2" });
      repos.tickets.update(t2.id, { status: "verifying" });
      repos.tickets.update(tDone.id, { status: "done", outcome: "finished" });

      // Brand-new loop instance (zero in-memory state).
      const loop = new OrchestratorLoop(repos, {
        verify: async () => ({ ok: true, summary: "recovered" }),
      });
      const resumed = await loop.resumePending();
      expect(resumed.map((t) => t.id).sort()).toEqual([t1.id, t2.id].sort());
      expect(repos.tickets.get(t1.id)?.status).toBe("done");
      expect(repos.tickets.get(t2.id)?.status).toBe("done");
      expect(repos.tickets.get(tDone.id)?.outcome).toBe("finished");
    } finally {
      db.close();
    }
  });
});
