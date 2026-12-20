export interface SavedPrompt {
  id: string;
  title: string;
  content: string;
  createdAt: number;
}

export interface SkillSnippet {
  id: string;
  name: string;
  description: string;
  prompt: string;
}

const STORAGE_KEY = "noodlecup:saved-prompts";

const DEFAULT_PROMPTS: SavedPrompt[] = [
  {
    id: "starter-review",
    title: "Code review",
    content: "Review my latest changes for bugs, security risks, edge cases, and missing tests. Report concrete findings with file/line references.",
    createdAt: 0,
  },
  {
    id: "starter-explain",
    title: "Explain architecture",
    content: "Walk through how this module is structured, its data flow, and the main invariants before we change anything.",
    createdAt: 0,
  },
  {
    id: "starter-plan",
    title: "Blueprint first",
    content: "Do not modify code yet. Inspect the codebase and write a concise architectural plan with trade-offs, affected files, and test criteria.",
    createdAt: 0,
  },
];

export const BUILTIN_SKILLS: SkillSnippet[] = [
  {
    id: "debug-loop",
    name: "Diagnose bug",
    description: "Reproduce, isolate root cause, fix cleanly, add regression test",
    prompt: "/skill diagnose-bug\nReproduce the failing behavior, isolate the root cause before editing, apply a minimal clean fix, and add a regression test.",
  },
  {
    id: "tdd",
    name: "TDD cycle",
    description: "Write a failing test first, implement, verify, refactor",
    prompt: "/skill tdd\nFollow red -> green -> refactor: write a failing test demonstrating the requirement, implement the minimal solution, and verify all tests pass.",
  },
  {
    id: "refactor-simplify",
    name: "Simplify & refactor",
    description: "Reduce complexity while keeping exact behavior and tests green",
    prompt: "/skill simplify\nSimplify the target code into cohesive, readable units while preserving exact behavior. Re-run typecheck and tests afterward.",
  },
  {
    id: "security-audit",
    name: "Security check",
    description: "Audit secrets handling, auth boundaries, injection, and input validation",
    prompt: "/skill security-check\nAudit the current scope for secret leakage, missing auth/permission checks, command/SQL injection, and unvalidated external inputs.",
  },
];

export function loadSavedPrompts(): SavedPrompt[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PROMPTS;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedPrompt[]) : DEFAULT_PROMPTS;
  } catch {
    return DEFAULT_PROMPTS;
  }
}

export function savePromptsToStorage(prompts: SavedPrompt[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prompts));
  } catch { /* ignore storage quota errors */ }
}

export function filterPrompts(prompts: SavedPrompt[], query: string): SavedPrompt[] {
  const q = query.trim().toLowerCase();
  if (!q) return prompts;
  return prompts.filter(
    (p) => p.title.toLowerCase().includes(q) || p.content.toLowerCase().includes(q),
  );
}
