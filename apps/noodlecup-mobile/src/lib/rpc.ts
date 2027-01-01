import type { RelayClient } from "../transport/relayClient.js";

export class RpcError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = "RpcError"; this.status = status; }
}

/** Typed RPC over the E2EE tunnel; throws RpcError on HTTP>=400. */
export async function rpc<T>(client: RelayClient, method: string, path: string, body?: unknown): Promise<T> {
  const res = await client.request(method, path, body);
  if (res.status >= 400) {
    const msg = (res.body as { error?: unknown; message?: unknown } | null)?.error
      ?? (res.body as { message?: unknown } | null)?.message;
    throw new RpcError(res.status, typeof msg === "string" ? msg : `${method} ${path} failed (${res.status})`);
  }
  return res.body as T;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { return false; }
}
