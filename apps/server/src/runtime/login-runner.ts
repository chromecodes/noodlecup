import type { LoginEvent, LoginFlowHandle } from "@noodlecup/domain";

export type LoginListener = (loginId: string, event: LoginEvent) => void;

/** Tracks interactive CLI login flows and replays their output to late subscribers. */
export class LoginRunner {
  private flows = new Map<string, { handle: LoginFlowHandle; log: LoginEvent[]; listeners: Set<LoginListener> }>();

  start(handle: LoginFlowHandle, onEvent: LoginListener): string {
    const entry = { handle, log: [] as LoginEvent[], listeners: new Set<LoginListener>([onEvent]) };
    this.flows.set(handle.loginId, entry);
    handle.onEvent((e) => {
      entry.log.push(e);
      for (const l of entry.listeners) { try { l(handle.loginId, e); } catch { /* isolation */ } }
    });
    return handle.loginId;
  }

  subscribe(loginId: string, listener: LoginListener): LoginEvent[] {
    const entry = this.flows.get(loginId);
    if (!entry) return [];
    entry.listeners.add(listener);
    return [...entry.log];
  }

  unsubscribe(loginId: string, listener: LoginListener): void {
    this.flows.get(loginId)?.listeners.delete(listener);
  }

  writeInput(loginId: string, text: string): boolean {
    const entry = this.flows.get(loginId);
    if (!entry) return false;
    entry.handle.writeInput(text);
    return true;
  }

  async cancel(loginId: string): Promise<void> {
    await this.flows.get(loginId)?.handle.cancel();
  }

  log(loginId: string): LoginEvent[] {
    return [...(this.flows.get(loginId)?.log ?? [])];
  }
}
