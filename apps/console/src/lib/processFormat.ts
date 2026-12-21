import type { ProcessStep } from "./timeline.js";

export type ToolCategory = "read" | "list" | "search" | "command" | "edit" | "other";

export interface FormattedToolAction {
  verb: string;
  target: string;
  category: ToolCategory;
}

export interface ProcessPhase {
  key: string;
  kind: "explore" | "edit";
  summary: string;
  errorCount: number;
  streaming: boolean;
  steps: ProcessStep[];
}

export function classifyTool(name: string): ToolCategory {
  const n = name.toLowerCase();
  if (/(read_file|^read$|view_file|^view$|cat$|open_file)/.test(n)) return "read";
  if (/(^list|list_dir|list_files|^ls$|^glob|^find_by_name)/.test(n)) return "list";
  if (/(grep|search|^rg$|find_in_files)/.test(n)) return "search";
  if (/(edit_file|^edit$|write_file|^write$|patch|replace|create_file|delete_file|remove_file|str_replace|apply_diff)/.test(n)) return "edit";
  if (/(bash|^sh$|run_command|^run$|exec|terminal|shell|command)/.test(n)) return "command";
  return "other";
}

function basenameOf(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return raw;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

function truncateSingleLine(raw: string, maxLen = 80): string {
  const one = raw.replace(/\s+/g, " ").trim();
  if (one.length <= maxLen) return one;
  return `${one.slice(0, maxLen - 1)}…`;
}

function parseInputObject(raw?: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function pickString(obj: Record<string, unknown> | null, keys: string[]): string | null {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim().length > 0) return v;
  }
  return null;
}

export function formatToolAction(item: {
  name: string;
  input?: string;
  error?: string;
  done: boolean;
}): FormattedToolAction {
  const category = classifyTool(item.name);
  const obj = parseInputObject(item.input);

  const filePath = pickString(obj, ["path", "file_path", "Path", "target_file", "filePath", "TargetFile"]);
  const cmd = pickString(obj, ["command", "CommandLine", "cmd"]);
  const query = pickString(obj, ["query", "pattern", "regex", "Query", "Pattern"]);
  const dir = pickString(obj, ["dir", "directory", "DirectoryPath", "SearchPath", "cwd"]);

  switch (category) {
    case "read": {
      const target = filePath ? basenameOf(filePath) : item.input ? truncateSingleLine(item.input, 50) : "file";
      return { verb: "Read", target, category };
    }
    case "list": {
      const where = dir ? basenameOf(dir) : filePath ? basenameOf(filePath) : ".";
      return { verb: "Listed", target: `files in ${where}`, category };
    }
    case "search": {
      const q = query ? truncateSingleLine(query, 44) : "";
      const scope = dir ? basenameOf(dir) : filePath ? basenameOf(filePath) : "";
      const target = q && scope ? `${q} in ${scope}` : q || scope || item.name;
      return { verb: "Searched for", target, category };
    }
    case "command": {
      const target = cmd ? truncateSingleLine(cmd, 80) : item.input ? truncateSingleLine(item.input, 80) : item.name;
      return { verb: "Ran", target, category };
    }
    case "edit": {
      const verb = item.error ? "Failed to edit" : item.done ? "Edited" : "Editing";
      const target = filePath === null ? "null" : basenameOf(filePath);
      return { verb, target, category };
    }
    case "other": {
      const target = filePath
        ? basenameOf(filePath)
        : cmd
          ? truncateSingleLine(cmd, 60)
          : query
            ? truncateSingleLine(query, 60)
            : "";
      return { verb: item.name, target, category };
    }
  }
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function summarizePhase(steps: ProcessStep[]): string {
  let reads = 0;
  let lists = 0;
  let searches = 0;
  let commands = 0;
  let edits = 0;
  let others = 0;
  let thoughts = 0;
  let permissions = 0;

  for (const s of steps) {
    if (s.kind === "thinking") {
      thoughts += 1;
      continue;
    }
    if (s.kind === "permission") {
      permissions += 1;
      continue;
    }
    switch (classifyTool(s.name)) {
      case "read": reads += 1; break;
      case "list": lists += 1; break;
      case "search": searches += 1; break;
      case "command": commands += 1; break;
      case "edit": edits += 1; break;
      case "other": others += 1; break;
    }
  }

  const totalTools = reads + lists + searches + commands + edits + others;
  if (edits > 0 && reads === 0 && lists === 0 && searches === 0 && commands === 0 && others === 0) {
    return `Edited ${plural(edits, "file")}`;
  }

  const parts: string[] = [];
  if (reads > 0) parts.push(plural(reads, "file"));
  if (lists > 0) parts.push(plural(lists, "list"));
  if (searches > 0) parts.push(plural(searches, "search", "searches"));
  if (commands > 0) parts.push(`ran ${plural(commands, "command")}`);
  if (edits > 0) parts.push(`edited ${plural(edits, "file")}`);
  if (others > 0) parts.push(plural(others, "action"));

  if (parts.length > 0) {
    const first = parts[0]!;
    const lead = reads > 0 || lists > 0 || searches > 0 ? `Explored ${first}` : first.charAt(0).toUpperCase() + first.slice(1);
    return [lead, ...parts.slice(1)].join(", ");
  }

  if (totalTools === 0 && permissions > 0 && thoughts === 0) {
    return plural(permissions, "approval");
  }
  return thoughts <= 1 ? "Thought" : plural(thoughts, "thought");
}

function stepPhaseKind(step: ProcessStep): "explore" | "edit" | "neutral" {
  if (step.kind === "tool") return classifyTool(step.name) === "edit" ? "edit" : "explore";
  return "neutral";
}

export function groupStepsIntoPhases(steps: ProcessStep[]): ProcessPhase[] {
  const phases: ProcessPhase[] = [];
  let current: ProcessStep[] = [];
  let currentKind: "explore" | "edit" | null = null;

  const flush = () => {
    if (current.length === 0) return;
    const errorCount = current.reduce(
      (n, s) => n + (s.kind === "tool" && s.error ? 1 : 0),
      0,
    );
    const streaming = current.some(
      (s) => (s.kind === "thinking" && s.streaming) || (s.kind === "tool" && !s.done),
    );
    phases.push({
      key: `phase-${current[0]!.key}`,
      kind: currentKind ?? "explore",
      summary: summarizePhase(current),
      errorCount,
      streaming,
      steps: current,
    });
    current = [];
    currentKind = null;
  };

  for (const step of steps) {
    const k = stepPhaseKind(step);
    if (k === "neutral") {
      current.push(step);
      continue;
    }
    if (currentKind === null) {
      currentKind = k;
      current.push(step);
      continue;
    }
    if (currentKind !== k) {
      flush();
      currentKind = k;
    }
    current.push(step);
  }
  flush();
  return phases;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return "<1s";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (totalMin < 60) return remSec > 0 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}
