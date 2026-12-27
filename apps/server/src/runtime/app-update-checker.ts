import { NOODLECUP_VERSION } from "@noodlecup/domain";

export type AppUpdateStatusKind =
  | "up_to_date"
  | "update_available"
  | "no_releases"
  | "unavailable"
  | "disabled";

export interface AppUpdateStatus {
  status: AppUpdateStatusKind;
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  checkedAt: number;
  message: string;
  cached: boolean;
}

export interface AppUpdateCheckerDeps {
  currentVersion?: string;
  /** `owner/repo` slug on GitHub. Empty string disables remote checks cleanly. */
  repo?: string;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  cacheTtlMs?: number;
  timeoutMs?: number;
}

const DEFAULT_REPO = "chromecodes/noodlecup";
const DEFAULT_CACHE_TTL_MS = 15 * 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

function parseSemver(raw: string): ParsedSemver | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  return { major, minor, patch, prerelease: match[4] ?? null };
}

/**
 * Strict semver comparison (`-1` if current < latest, `0` if equal, `1` if current > latest,
 * `null` if either version cannot be parsed cleanly).
 */
export function compareSemver(current: string, latest: string): -1 | 0 | 1 | null {
  const a = parseSemver(current);
  const b = parseSemver(latest);
  if (!a || !b) return null;
  for (const [x, y] of [
    [a.major, b.major],
    [a.minor, b.minor],
    [a.patch, b.patch],
  ] as const) {
    if (x < y) return -1;
    if (x > y) return 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  // A release without prerelease ranks ahead of a prerelease on the same X.Y.Z.
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

let cachedEntry: { repo: string; value: AppUpdateStatus } | null = null;

/** Test helper to clear the in-memory release-check cache. */
export function resetAppUpdateCache(): void {
  cachedEntry = null;
}

/**
 * Honestly checks GitHub Releases for a newer Noodlecup release.
 * Never fabricates availability when no release exists, offline, or disabled.
 */
export async function checkAppUpdate(
  opts: { refresh?: boolean } = {},
  deps: AppUpdateCheckerDeps = {},
): Promise<AppUpdateStatus> {
  const currentVersion = deps.currentVersion ?? NOODLECUP_VERSION;
  const rawRepo = deps.repo !== undefined ? deps.repo : (process.env.NOODLECUP_RELEASE_REPO ?? DEFAULT_REPO);
  const repo = rawRepo.trim();
  const nowMs = (deps.now ?? Date.now)();
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = deps.fetch ?? globalThis.fetch;

  if (!repo || !REPO_SLUG_RE.test(repo)) {
    return {
      status: "disabled",
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      publishedAt: null,
      releaseNotes: null,
      checkedAt: nowMs,
      message: repo
        ? "Invalid NOODLECUP_RELEASE_REPO format — release check disabled."
        : "Release update checks are disabled.",
      cached: false,
    };
  }

  if (
    !opts.refresh &&
    cachedEntry &&
    cachedEntry.repo === repo &&
    cachedEntry.value.currentVersion === currentVersion &&
    nowMs - cachedEntry.value.checkedAt < cacheTtlMs
  ) {
    return { ...cachedEntry.value, cached: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  let result: AppUpdateStatus;
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `noodlecup/${currentVersion}`,
      },
      signal: controller.signal,
    });

    if (res.status === 404) {
      result = {
        status: "no_releases",
        currentVersion,
        latestVersion: null,
        releaseUrl: `https://github.com/${repo}/releases`,
        publishedAt: null,
        releaseNotes: null,
        checkedAt: nowMs,
        message: "No published GitHub releases yet. Pull origin/main and rebuild to update from source.",
        cached: false,
      };
    } else if (!res.ok) {
      result = {
        status: "unavailable",
        currentVersion,
        latestVersion: null,
        releaseUrl: null,
        publishedAt: null,
        releaseNotes: null,
        checkedAt: nowMs,
        message: `Release check failed (HTTP ${res.status}).`,
        cached: false,
      };
    } else {
      const payload = (await res.json()) as {
        tag_name?: unknown;
        html_url?: unknown;
        published_at?: unknown;
        body?: unknown;
      };
      const tag = typeof payload.tag_name === "string" ? payload.tag_name.trim() : "";
      const latestVersion = tag.replace(/^v/i, "") || null;
      const releaseUrl = safeHttpsUrl(payload.html_url);
      const publishedAt = typeof payload.published_at === "string" ? payload.published_at : null;
      const rawNotes = typeof payload.body === "string" ? payload.body.trim() : "";
      const releaseNotes = rawNotes ? rawNotes.slice(0, 400) : null;
      const cmp = latestVersion ? compareSemver(currentVersion, latestVersion) : null;

      if (cmp === -1) {
        result = {
          status: "update_available",
          currentVersion,
          latestVersion,
          releaseUrl,
          publishedAt,
          releaseNotes,
          checkedAt: nowMs,
          message: `Version ${latestVersion} is available (running ${currentVersion}).`,
          cached: false,
        };
      } else if (cmp === 0 || cmp === 1) {
        result = {
          status: "up_to_date",
          currentVersion,
          latestVersion,
          releaseUrl,
          publishedAt,
          releaseNotes,
          checkedAt: nowMs,
          message: `Noodlecup v${currentVersion} is up to date.`,
          cached: false,
        };
      } else {
        result = {
          status: "unavailable",
          currentVersion,
          latestVersion,
          releaseUrl,
          publishedAt,
          releaseNotes: null,
          checkedAt: nowMs,
          message: "Latest release tag could not be compared to current version.",
          cached: false,
        };
      }
    }
  } catch (e) {
    result = {
      status: "unavailable",
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      publishedAt: null,
      releaseNotes: null,
      checkedAt: nowMs,
      message: e instanceof Error && e.name === "AbortError"
        ? "Release check timed out."
        : "Unable to reach GitHub releases.",
      cached: false,
    };
  } finally {
    clearTimeout(timer);
  }

  cachedEntry = { repo, value: result };
  return result;
}
