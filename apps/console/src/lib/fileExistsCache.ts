/**
 * Coalesced, TTL-cached client verifier for project file existence.
 * Pure & React-free: multiple mentions inside the same render flush into a
 * single batched request (chunked at 64 paths) so prose like "Next.js" is
 * never rendered as a fake clickable file link.
 */

export const FILE_EXISTS_TTL_MS = 60_000;
export const FILE_EXISTS_BATCH_SIZE = 64;
const FILE_EXISTS_MAX_ENTRIES = 1024;

export type FileExistsFetcher = (
  projectId: string,
  paths: readonly string[],
) => Promise<Record<string, boolean>>;

interface CacheEntry {
  exists: boolean;
  expiresAt: number;
}

export class FileExistsCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Set<string>>();
  private readonly pending = new Map<string, Set<string>>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private flushScheduled = false;

  constructor(
    private readonly fetcher: FileExistsFetcher,
    private readonly opts: {
      ttlMs?: number;
      batchSize?: number;
      maxEntries?: number;
      now?: () => number;
      schedule?: (fn: () => void) => void;
    } = {},
  ) {}

  private key(projectId: string, path: string): string {
    return `${projectId}\0${path}`;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /** Synchronously read cached state (`null` = not yet verified or expired). */
  get(projectId: string, path: string): boolean | null {
    const k = this.key(projectId, path);
    const hit = this.entries.get(k);
    if (!hit) return null;
    if (this.now() >= hit.expiresAt) {
      this.entries.delete(k);
      return null;
    }
    return hit.exists;
  }

  /** Subscribe to resolution updates for one `(projectId, path)`. */
  subscribe(projectId: string, path: string, listener: () => void): () => void {
    const k = this.key(projectId, path);
    let set = this.listeners.get(k);
    if (!set) {
      set = new Set();
      this.listeners.set(k, set);
    }
    set.add(listener);
    return () => {
      const cur = this.listeners.get(k);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) this.listeners.delete(k);
    };
  }

  /** Request verification if uncached; returns cached boolean or `null` while pending. */
  ensure(projectId: string, path: string): boolean | null {
    const cached = this.get(projectId, path);
    if (cached !== null) return cached;
    const inflightSet = this.inflight.get(projectId);
    if (inflightSet?.has(path)) return null;
    let pendingSet = this.pending.get(projectId);
    if (!pendingSet) {
      pendingSet = new Set();
      this.pending.set(projectId, pendingSet);
    }
    pendingSet.add(path);
    this.scheduleFlush();
    return null;
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    const schedule = this.opts.schedule ?? ((fn: () => void) => queueMicrotask(fn));
    schedule(() => {
      this.flushScheduled = false;
      void this.flush();
    });
  }

  async flush(): Promise<void> {
    const batchSize = this.opts.batchSize ?? FILE_EXISTS_BATCH_SIZE;
    const ttlMs = this.opts.ttlMs ?? FILE_EXISTS_TTL_MS;
    const maxEntries = this.opts.maxEntries ?? FILE_EXISTS_MAX_ENTRIES;
    const jobs: Promise<void>[] = [];

    for (const [projectId, pathsSet] of [...this.pending.entries()]) {
      this.pending.delete(projectId);
      const allPaths = [...pathsSet];
      for (let i = 0; i < allPaths.length; i += batchSize) {
        const chunk = allPaths.slice(i, i + batchSize);
        let inflightSet = this.inflight.get(projectId);
        if (!inflightSet) {
          inflightSet = new Set();
          this.inflight.set(projectId, inflightSet);
        }
        for (const p of chunk) inflightSet.add(p);

        jobs.push(
          this.fetcher(projectId, chunk)
            .catch(() => ({} as Record<string, boolean>))
            .then((result) => {
              const expiresAt = this.now() + ttlMs;
              const curInflight = this.inflight.get(projectId);
              for (const p of chunk) {
                curInflight?.delete(p);
                const exists = result[p] === true;
                const k = this.key(projectId, p);
                if (this.entries.has(k)) this.entries.delete(k);
                this.entries.set(k, { exists, expiresAt });
                const subs = this.listeners.get(k);
                if (subs) {
                  for (const fn of [...subs]) fn();
                }
              }
              if (curInflight && curInflight.size === 0) this.inflight.delete(projectId);
              while (this.entries.size > maxEntries) {
                const oldest = this.entries.keys().next().value;
                if (oldest === undefined) break;
                this.entries.delete(oldest);
              }
            }),
        );
      }
    }
    await Promise.all(jobs);
  }

  clear(): void {
    this.entries.clear();
    this.pending.clear();
    this.inflight.clear();
  }
}
