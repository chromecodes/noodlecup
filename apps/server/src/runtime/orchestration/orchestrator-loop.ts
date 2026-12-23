import type { TicketRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { leaseTtlMs, resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";

export interface DispatchResult {
  ok?: boolean;
  error?: string;
  summary?: string;
}

export interface VerifyResult {
  ok: boolean;
  summary?: string;
  output?: string;
  error?: string;
}

export interface OrchestratorOptions {
  config?: Partial<OrchestrationConfig> | OrchestrationConfig;
  /** Dispatches one attempt (e.g. sends the prompt to the ticket's thread). */
  dispatch?: (
    ticket: TicketRecord,
    prompt: string,
  ) => Promise<DispatchResult | void> | DispatchResult | void;
  /** Optional verification step; absent means "pass". */
  verify?: (ticket: TicketRecord) => Promise<VerifyResult> | VerifyResult;
  now?: () => number;
  leaseHolderId?: string;
  actorId?: string;
  onTicketUpdate?: (ticket: TicketRecord) => void;
}

export function buildTicketPrompt(ticket: TicketRecord): string {
  const lines: string[] = [`Task: ${ticket.task}`, `Type: ${ticket.type}`];
  if (ticket.scope) lines.push(`Scope: ${ticket.scope}`);
  if (ticket.criteria.length > 0) {
    lines.push("Acceptance criteria:");
    for (const c of ticket.criteria) lines.push(`- ${c}`);
  }
  return lines.join("\n");
}

/**
 * Stateless 1st-order orchestrator loop (blueprint §5.10). All state lives in
 * `tickets` + `ticket_steps`, so `resumePending()` recovers cleanly after a
 * restart using DB state alone.
 *
 * State machine:
 *   open → plan step → in_progress (dispatch) → verifying → done
 *                                                   ↘ fail → increment attempt
 *                                                     up to verificationMaxAttempts
 *                                                     else blocked (human escalation)
 */
export class OrchestratorLoop {
  private readonly config: OrchestrationConfig;
  private readonly leaseHolder: string;
  private readonly actor: string;
  private readonly activeRuns = new Map<string, Promise<TicketRecord | null>>();

  constructor(
    private readonly repos: Repositories,
    private readonly opts: OrchestratorOptions = {},
  ) {
    this.config = resolveOrchestrationConfig(opts.config ?? {});
    this.leaseHolder = opts.leaseHolderId ?? "orchestrator";
    this.actor = opts.actorId ?? "local-user";
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private leaseFields(): { leaseHolderId: string; leaseExpiresAt: number } {
    return {
      leaseHolderId: this.leaseHolder,
      leaseExpiresAt: this.now() + leaseTtlMs(this.config),
    };
  }

  private step(
    ticketId: string,
    kind: string,
    summary: string,
    payload?: unknown,
  ): void {
    this.repos.ticketSteps.append({
      ticketId,
      actorId: this.actor,
      role: "orchestrator",
      kind,
      summary,
      payload: payload ?? {},
    });
  }

  private update(ticketId: string, patch: Parameters<Repositories["tickets"]["update"]>[1]): TicketRecord | null {
    const updated = this.repos.tickets.update(ticketId, patch);
    if (updated) this.opts.onTicketUpdate?.(updated);
    return updated;
  }

  private hasPlanStep(ticketId: string): boolean {
    return this.repos.ticketSteps.listByTicket(ticketId).some((s) => s.kind === "plan");
  }

  private ensurePlan(ticket: TicketRecord): TicketRecord {
    if (!this.hasPlanStep(ticket.id)) {
      this.step(ticket.id, "plan", `Plan for ticket: ${ticket.task.slice(0, 120)}`, {
        task: ticket.task,
        type: ticket.type,
        criteria: ticket.criteria,
        scope: ticket.scope,
      });
      const updated = this.update(ticket.id, {
        status: "in_progress",
        ...this.leaseFields(),
      });
      return updated ?? ticket;
    }
    if (ticket.status === "open") {
      const updated = this.update(ticket.id, {
        status: "in_progress",
        ...this.leaseFields(),
      });
      return updated ?? ticket;
    }
    return ticket;
  }

  /**
   * Begin/resume a ticket. Returns the ticket immediately (non-blocking);
   * `open` tickets synchronously get their plan step + in_progress status so
   * the API response reflects the updated record.
   */
  start(ticketId: string): TicketRecord | null {
    let ticket = this.repos.tickets.get(ticketId);
    if (!ticket) return null;
    if (ticket.status === "open") {
      ticket = this.ensurePlan(ticket);
    }
    if (
      ticket.status === "open" ||
      ticket.status === "in_progress" ||
      ticket.status === "verifying"
    ) {
      void this.run(ticketId).catch(() => undefined);
    }
    return this.repos.tickets.get(ticketId);
  }

  /** Run/resume the loop to completion (or human escalation). */
  async run(ticketId: string): Promise<TicketRecord | null> {
    const existing = this.activeRuns.get(ticketId);
    if (existing) return existing;
    const run = this.execute(ticketId).finally(() => {
      this.activeRuns.delete(ticketId);
    });
    this.activeRuns.set(ticketId, run);
    return run;
  }

  private async execute(ticketId: string): Promise<TicketRecord | null> {
    let ticket = this.repos.tickets.get(ticketId);
    if (!ticket) return null;

    // Terminal states are no-ops; blocked awaits human intervention.
    if (ticket.status === "done" || ticket.status === "failed" || ticket.status === "blocked") {
      return ticket;
    }

    let lastDispatchError: string | undefined;
    for (let guard = 0; guard < 64; guard++) {
      ticket = this.repos.tickets.get(ticketId);
      if (!ticket) return null;

      if (ticket.status === "open") {
        ticket = this.ensurePlan(ticket);
        continue;
      }

      if (ticket.status === "in_progress") {
        if (!this.hasPlanStep(ticketId)) {
          ticket = this.ensurePlan(ticket);
          continue;
        }
        ticket = this.update(ticketId, { ...this.leaseFields() }) ?? ticket;
        const prompt = buildTicketPrompt(ticket);
        const attempt = ticket.attemptCount + 1;
        this.step(ticketId, "dispatch", `Dispatch attempt ${attempt}`, {
          attempt,
          prompt,
          workspaceMode: ticket.workspaceMode,
        });
        lastDispatchError = undefined;
        if (this.opts.dispatch) {
          try {
            const result = await this.opts.dispatch(ticket, prompt);
            if (result && result.ok === false) {
              lastDispatchError = result.error ?? "dispatch failed";
            }
          } catch (e) {
            lastDispatchError = e instanceof Error ? e.message : String(e);
          }
        }
        this.update(ticketId, {
          status: "verifying",
          ...this.leaseFields(),
        });
        this.step(ticketId, "verifying", `Verifying attempt ${attempt}`, {
          attempt,
          ...(lastDispatchError ? { dispatchError: lastDispatchError } : {}),
        });
        continue;
      }

      if (ticket.status === "verifying") {
        const attempt = ticket.attemptCount + 1;
        let result: VerifyResult;
        if (lastDispatchError) {
          result = { ok: false, error: lastDispatchError };
        } else if (this.opts.verify) {
          try {
            result = await this.opts.verify(ticket);
          } catch (e) {
            result = { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        } else {
          result = { ok: true };
        }

        if (result.ok) {
          const summary = result.summary ?? result.output ?? "completed";
          this.step(ticketId, "verification_passed", `Verification passed: ${summary}`, {
            attempt,
            summary,
            ...(result.output !== undefined ? { output: result.output } : {}),
          });
          const done = this.update(ticketId, {
            status: "done",
            outcome: summary,
            blockers: null,
            leaseHolderId: null,
            leaseExpiresAt: null,
          });
          this.step(ticketId, "done", `Ticket completed: ${summary}`, { attempt, outcome: summary });
          return this.repos.tickets.get(ticketId) ?? done;
        }

        const error = result.error ?? result.summary ?? "verification failed";
        const nextAttemptCount = ticket.attemptCount + 1;
        this.step(ticketId, "verification_failed", `Verification failed: ${error}`, {
          attempt: nextAttemptCount,
          error,
          ...(result.output !== undefined ? { output: result.output } : {}),
        });

        if (nextAttemptCount >= this.config.verificationMaxAttempts) {
          const blockers = `Verification failed after ${nextAttemptCount} attempt(s): ${error}`;
          const blocked = this.update(ticketId, {
            status: "blocked",
            attemptCount: nextAttemptCount,
            blockers,
            leaseHolderId: null,
            leaseExpiresAt: null,
          });
          this.step(ticketId, "blocked", `Escalated to human: ${blockers}`, {
            attempts: nextAttemptCount,
            error,
          });
          return this.repos.tickets.get(ticketId) ?? blocked;
        }

        ticket =
          this.update(ticketId, {
            status: "in_progress",
            attemptCount: nextAttemptCount,
            ...this.leaseFields(),
          }) ?? ticket;
        lastDispatchError = undefined;
        continue;
      }

      // Unknown/terminal status: stop.
      return ticket;
    }
    return this.repos.tickets.get(ticketId);
  }

  /** Recover every open/in_progress/verifying ticket from DB state alone. */
  async resumePending(): Promise<TicketRecord[]> {
    const pending = this.repos.tickets
      .list()
      .filter((t) => t.status === "open" || t.status === "in_progress" || t.status === "verifying");
    const results: TicketRecord[] = [];
    for (const ticket of pending) {
      const res = await this.run(ticket.id);
      if (res) results.push(res);
    }
    return results;
  }

  isRunning(ticketId: string): boolean {
    return this.activeRuns.has(ticketId);
  }
}
