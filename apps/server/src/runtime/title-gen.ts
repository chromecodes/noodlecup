import type { HarnessBridge, ProfileRecord, ThreadEventRecord, ThreadSettings } from "@noodlecup/domain";
import { homedir } from "node:os";
import { parseModelPreference } from "./thread-lifecycle.js";

export const TITLE_FALLBACK = "New Thread";
const MAX_TITLE_CHARS = 60;
const MAX_TITLE_WORDS = 7;

export interface TextGenerationTarget {
  profile: ProfileRecord;
  model: string | undefined;
}

/**
 * Resolve the profile + model configured in `settings.textGenerationModel`,
 * falling back honestly to the provided fallback profile (or null if none).
 */
export function resolveTextGenerationTarget(
  settings: Pick<ThreadSettings, "textGenerationModel">,
  profiles: readonly ProfileRecord[],
  fallbackProfileId?: string | null,
): TextGenerationTarget | null {
  const parsed = parseModelPreference(settings.textGenerationModel);
  if (parsed) {
    const profile = profiles.find((p) => p.id === parsed.profileId);
    if (profile && profile.status !== "needs_auth" && profile.status !== "error") {
      return { profile, model: parsed.modelId };
    }
  }
  if (fallbackProfileId) {
    const fb = profiles.find((p) => p.id === fallbackProfileId);
    if (fb && fb.status !== "needs_auth" && fb.status !== "error") {
      return { profile: fb, model: fb.defaultModel ?? undefined };
    }
  }
  return null;
}

/**
 * Run a single-shot prompt through the configured text-generation target
 * (skipping mock bridges and swallowing errors so callers fall back cleanly).
 */
export async function runTextGeneration(opts: {
  settings: Pick<ThreadSettings, "textGenerationModel">;
  profiles: readonly ProfileRecord[];
  bridges: Record<string, HarnessBridge | undefined>;
  resolveSecrets: (profileId: string) => Record<string, string>;
  fallbackProfileId?: string | null;
  prompt: string;
  maxChars?: number;
}): Promise<string | null> {
  const target = resolveTextGenerationTarget(opts.settings, opts.profiles, opts.fallbackProfileId);
  if (!target) return null;
  const bridge = opts.bridges[target.profile.harnessId];
  if (!bridge || target.profile.harnessId === "mock") return null;
  try {
    const session = await bridge.openSession({
      profile: target.profile,
      resolvedSecrets: opts.resolveSecrets(target.profile.id),
      cwd: homedir(),
      ...(target.model ? { model: target.model } : {}),
      permissionMode: "prompt",
    });
    let collected = "";
    const unsub = session.onEvent((ev) => {
      if (ev.type === "assistant_delta") collected += ev.text;
      else if (ev.type === "assistant_message" && !collected) collected = ev.text;
    });
    try {
      await session.sendMessage(opts.prompt);
    } finally {
      unsub();
      await session.close().catch(() => {});
    }
    const cleaned = collected.trim().replace(/^["']|["']$/g, "").split("\n")[0]?.trim() ?? "";
    const limit = opts.maxChars ?? 240;
    return cleaned.length > 0 && cleaned.length <= limit ? cleaned : null;
  } catch {
    return null;
  }
}

/** Strip markdown fences/code, links, URLs, and syntax noise from raw text. */
function cleanMessageText(raw: string): string {
  let t = raw;
  t = t.replace(/```[\s\S]*?```/g, " "); // fenced code blocks
  t = t.replace(/`([^`\n]*)`/g, "$1"); // inline code -> content
  t = t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"); // links/images -> label
  t = t.replace(/https?:\/\/\S+/g, " "); // bare URLs
  t = t.replace(/^\s*[-*+]\s+/gm, " "); // list bullets
  t = t.replace(/[#>*_~|]+/g, " "); // headings, quotes, emphasis, tables
  return t.replace(/\s+/g, " ").trim();
}

/**
 * Pure derivation of a concise thread title (3–7 words, max 60 chars) from the
 * first `user_message` in a thread's event list. Never throws: malformed or
 * missing payloads fall back to `"New Thread"`.
 */
export function deriveThreadTitle(events: ThreadEventRecord[]): string {
  const firstUser = events
    .filter((e) => e.type === "user_message")
    .sort((a, b) => a.seq - b.seq)[0];
  if (!firstUser) return TITLE_FALLBACK;

  let raw: unknown;
  try {
    raw = (JSON.parse(firstUser.payloadJson) as { text?: unknown }).text;
  } catch {
    return TITLE_FALLBACK;
  }
  if (typeof raw !== "string") return TITLE_FALLBACK;

  const cleaned = cleanMessageText(raw);
  if (!cleaned) return TITLE_FALLBACK;

  let words = cleaned.split(" ").filter(Boolean);
  if (words.length === 0) return TITLE_FALLBACK;
  words = words.slice(0, MAX_TITLE_WORDS);

  let title = words.join(" ");
  if (title.length > MAX_TITLE_CHARS) {
    // Truncate at a word boundary so the title never ends mid-word.
    let cut = title.slice(0, MAX_TITLE_CHARS - 1);
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > 0) cut = cut.slice(0, lastSpace);
    title = `${cut.trimEnd()}…`;
  }
  // Capitalize the first character for a title-case feel.
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return title;
}