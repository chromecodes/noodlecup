/**
 * Pure trigger parser + item filter for the composer `@` / `/` autocomplete
 * popover (blueprint §4.1.3). React-free: the Composer owns caret state and
 * rendering; this module owns the grammar and the filtering rules.
 */

export type ComposerTriggerKind = "@" | "/";

export interface ComposerTrigger {
  kind: ComposerTriggerKind;
  /** Text between the trigger character and the caret. */
  query: string;
  /** Index of the trigger character inside the full text. */
  start: number;
  /** Index just past the query (normally the caret position). */
  end: number;
}

/** Characters allowed inside a trigger token (paths, ids, hyphens, dots). */
const TOKEN_CHAR_RE = /[\w.\-/@:]/;

/**
 * Detect the active `@query` or `/query` token at `caret`.
 *
 * The token is the maximal run of token characters ending at the caret that
 * starts with `@` or `/` AND begins at a word boundary (start of text or
 * preceded by whitespace). That boundary rule is what ignores email
 * addresses (`me@host` — the run starts with `m`) and mid-word slashes
 * (`and/or` — the run starts with `a`).
 */
export function parseComposerTrigger(text: string, caret: number): ComposerTrigger | null {
  const pos = Math.max(0, Math.min(Math.trunc(caret), text.length));
  let start = pos;
  while (start > 0 && TOKEN_CHAR_RE.test(text[start - 1]!)) start -= 1;
  if (start === pos) return null; // nothing under the caret
  const first = text[start]!;
  if (first !== "@" && first !== "/") return null;
  if (start > 0 && !/\s/.test(text[start - 1]!)) return null; // mid-word: email / path fragment
  return { kind: first, query: text.slice(start + 1, pos), start, end: pos };
}

/** Replace the active trigger token with `replacement`, preserving surrounding text. */
export function applyComposerTrigger(text: string, trigger: ComposerTrigger, replacement: string): string {
  return text.slice(0, trigger.start) + replacement + text.slice(trigger.end);
}

/** Action commands the palette can run after replacing the token. */
export type ComposerCommandAction = "prompts" | "skills" | "compact" | "reset" | "export" | "clear";

export interface ComposerPaletteItem {
  id: string;
  kind: "file" | "thread" | "command" | "skill";
  label: string;
  hint?: string;
  /** Text inserted into the composer when the item is accepted. */
  insert: string;
  /** Present only on action commands: run this after the token is replaced. */
  action?: ComposerCommandAction;
}

export interface BuiltinComposerCommand {
  id: ComposerCommandAction;
  label: string;
  hint: string;
}

/** Fixed slash commands offered by the palette (blueprint §4.1.3). */
export const BUILTIN_COMPOSER_COMMANDS: readonly BuiltinComposerCommand[] = [
  { id: "prompts", label: "/prompts", hint: "Browse saved prompts" },
  { id: "skills", label: "/skills", hint: "Browse skills & workflows" },
  { id: "compact", label: "/compact", hint: "Compact the thread context" },
  { id: "reset", label: "/reset", hint: "Reset the thread context" },
  { id: "export", label: "/export", hint: "Export this thread (Markdown)" },
  { id: "clear", label: "/clear", hint: "Clear the composer draft" },
];

export interface SlashSkillSource {
  id: string;
  name: string;
  description?: string;
}

/** Slash items: built-in commands first, then merged skills (`/skill <id>`). */
export function buildSlashItems(skills: readonly SlashSkillSource[]): ComposerPaletteItem[] {
  const commands: ComposerPaletteItem[] = BUILTIN_COMPOSER_COMMANDS.map((c) => ({
    id: `cmd:${c.id}`,
    kind: "command" as const,
    label: c.label,
    hint: c.hint,
    insert: `${c.label} `,
    action: c.id,
  }));
  const skillItems: ComposerPaletteItem[] = skills.map((s) => ({
    id: `skill:${s.id}`,
    kind: "skill" as const,
    label: `/${s.id}`,
    ...(s.description ? { hint: s.description } : {}),
    insert: `/skill ${s.id} `,
  }));
  return [...commands, ...skillItems];
}

export interface MentionThreadSource {
  id: string;
  title: string;
}

export interface MentionFileSource {
  path: string;
  name: string;
  isDirectory?: boolean;
}

/** Mention items: `@thread` entries first, then `@file` entries. */
export function buildMentionItems(
  threads: readonly MentionThreadSource[],
  files: readonly MentionFileSource[],
): ComposerPaletteItem[] {
  const threadItems: ComposerPaletteItem[] = threads.map((t) => ({
    id: `thread:${t.id}`,
    kind: "thread" as const,
    label: t.title,
    hint: "thread",
    insert: `@${t.title} `,
  }));
  const fileItems: ComposerPaletteItem[] = files.map((f) => ({
    id: `file:${f.path}`,
    kind: "file" as const,
    label: f.name,
    hint: f.isDirectory ? `${f.path}/` : f.path,
    insert: `@${f.path} `,
  }));
  return [...threadItems, ...fileItems];
}

/** Case-insensitive substring filter over label + hint; order preserved. */
export function filterComposerItems(
  items: readonly ComposerPaletteItem[],
  query: string,
): ComposerPaletteItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (it) => it.label.toLowerCase().includes(q) || (it.hint ?? "").toLowerCase().includes(q),
  );
}
