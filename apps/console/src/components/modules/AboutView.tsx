import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { NOODLECUP_VERSION } from "@noodlecup/domain";
import { Columns4, Globe, Keyboard, Layers, ShieldCheck, Swords, Terminal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
// Exact Noodlecup logo (same asset the rail footer / MV3 extension ships);
// Vite bundles it from the workspace so the mark never drifts from the brand.
import noodlecupLogoUrl from "../../../../extension/assets/icon128.png";
import { cn } from "../../lib/cn.js";
import { Card } from "../ui/card.js";

/**
 * Full-screen `about` workspace module (blueprint §2.1): the old landing
 * popup modal is gone — the Noodlecup logo in the Module Column footer
 * opens this regular 4-column module instead, with an `Intro` nav topic in
 * the Module Nav Column and contextual metadata in the Module Sub Actions
 * Column. Calm 3-tone zinc OKLCH palette only: zero hardcoded hex, zero
 * external requests.
 */

export type AboutTopicId = "intro";

export interface AboutTopicMeta {
  id: AboutTopicId;
  label: string;
  /** One-line summary shown in the Sub Actions metadata. */
  description: string;
  icon: LucideIcon;
}

/** Data-driven nav topics — currently only `Intro`, selected by default. */
export const ABOUT_TOPICS: readonly AboutTopicMeta[] = [
  {
    id: "intro",
    label: "Intro",
    description: "The Noodlecup concept: a freeloader agent workspace in one calm shell.",
    icon: Swords,
  },
];

interface AboutState {
  topic: AboutTopicId;
  setTopic: (topic: AboutTopicId) => void;
}

const AboutContext = createContext<AboutState | null>(null);

function useAbout(): AboutState {
  const ctx = useContext(AboutContext);
  if (!ctx) throw new Error("About slots must render inside AboutModuleProvider");
  return ctx;
}

/** Shared topic state for the About shell slots (Nav + Workspace + Sub Actions). */
export function AboutModuleProvider({ children }: { children: ReactNode }) {
  const [topic, setTopic] = useState<AboutTopicId>("intro");
  const stableSetTopic = useMemo(() => (next: AboutTopicId) => setTopic(next), []);
  return <AboutContext.Provider value={{ topic, setTopic: stableSetTopic }}>{children}</AboutContext.Provider>;
}

/** The feature pillars presented in the Intro workspace body. */
const INTRO_PILLARS = [
  {
    icon: Layers,
    title: "Freeloader agent workspace",
    body: "Not an action game — it's agentic. You build agents, give them skills, set them loose, and let them grind while you do something else. The loot is shipped code.",
  },
  {
    icon: Swords,
    title: "Multi-harness switching",
    body: "Pi, Antigravity, and OpenCode profiles in one place — same threads, same history. One shell for every coding harness you subscribe to.",
  },
  {
    icon: Globe,
    title: "Native browser views",
    body: "Real WebContentsView pages with desktop, mobile, and fullscreen viewports docked beside the work.",
  },
  {
    icon: Terminal,
    title: "Real terminal",
    body: "xterm.js backed by a genuine PTY, docked beside your chat — a real shell, not a mock.",
  },
  {
    icon: Columns4,
    title: "4-column keyboard-first shell",
    body: "Frameless window, fixed top bars, and Ctrl/Cmd+B / Ctrl/Cmd+J columns that stay exactly where you left them.",
  },
  {
    icon: ShieldCheck,
    title: "Local-first philosophy",
    body: "Notes auto-save, the markdown vault is yours, and keys live only in the server SecretStore. Your files, your keys, your forge.",
  },
] as const;

// ---------------------------------------------------------------------------
// Module Nav Column
// ---------------------------------------------------------------------------

/** Module Nav Column slot: the About topics (data-driven; `Intro` today). */
export function AboutNavSlot() {
  const { topic, setTopic } = useAbout();
  return (
    <div className="flex min-h-0 flex-1 flex-col pt-2">
      <nav aria-label="About topics" className="flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-4">
        {ABOUT_TOPICS.map((t) => {
          const selected = t.id === topic;
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              aria-current={selected ? "page" : undefined}
              onClick={() => setTopic(t.id)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                selected
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
            >
              <Icon
                className={cn("h-4 w-4 shrink-0", selected ? "text-[var(--primary)]" : "text-[var(--subtle-foreground)]")}
                aria-hidden
              />
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

/** Universal rule (blueprint §1.4): module title on the left of the Module
 * Workspace Column header, active topic label beside it. */
export function AboutWorkspaceHeaderSlot() {
  const { topic } = useAbout();
  const meta = ABOUT_TOPICS.find((t) => t.id === topic);
  return (
    <div className="flex w-full items-center gap-2 px-3 py-1">
      <span className="shrink-0 text-[13px] font-semibold text-[var(--foreground)]">Noodlecup</span>
      {meta ? (
        <span className="truncate text-[13px] text-[var(--muted-foreground)]">· {meta.label}</span>
      ) : null}
    </div>
  );
}

/** Module Workspace Column slot: the calm full-bleed Intro body. */
export function AboutWorkspaceSlot() {
  const { topic } = useAbout();
  if (topic !== "intro") return null;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl p-4 md:p-6">
        <div className="flex items-center gap-4">
          <img
            src={noodlecupLogoUrl}
            alt="Noodlecup logo"
            className="h-14 w-14 shrink-0 rounded-xl border border-[var(--border-hairline)]"
            draggable={false}
          />
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--foreground)]">Noodlecup</h1>
            <p className="mt-0.5 text-[13px] text-[var(--muted-foreground)]">
              Freeloader agent workspace — local-first · forge-agnostic · yours.
            </p>
          </div>
        </div>

        <p className="mt-5 max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          ARPG — workspace. Not an action game. It's agentic. You don't click buttons. You build agents, give
          them skills, set them loose, and let them work for you — while you do something else, or nothing at
          all. Think of it like an ARPG party you run from your console, except the loot is shipped code.
          One calm shell for every coding harness: your files, your keys, your forge.
        </p>

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {INTRO_PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <Card key={pillar.title} className="p-4">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
                  <Icon className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
                  <span>{pillar.title}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">{pillar.body}</p>
              </Card>
            );
          })}
        </div>

        <p className="mt-6 text-xs leading-relaxed text-[var(--subtle-foreground)]">
          Noodlecup — Freeloader Agent workspace. Your agents work for you. Never break main.
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Sub Actions Column
// ---------------------------------------------------------------------------

const SHORTCUT_SUMMARY = [
  { keys: "Ctrl/Cmd+B", action: "Toggle Module Nav Column" },
  { keys: "Ctrl/Cmd+J", action: "Toggle Sub Actions Column" },
  { keys: "Ctrl/Cmd+K", action: "Command palette" },
  { keys: "Ctrl/Cmd+1…9", action: "Jump to visible module" },
] as const;

/** Module Sub Actions Column header: the module name, calm & consistent. */
export function AboutSubActionsHeaderSlot() {
  return (
    <span className="text-[13px] font-semibold text-[var(--foreground)]">About Noodlecup</span>
  );
}

/** Module Sub Actions Column slot: version, local-first status, shortcuts. */
export function AboutSubActionsSlot() {
  const { topic } = useAbout();
  const meta = ABOUT_TOPICS.find((t) => t.id === topic) ?? ABOUT_TOPICS[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
          <ShieldCheck className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
          Local-first status
        </div>
        <dl className="space-y-1 text-[11px] text-[var(--muted-foreground)]">
          <div className="flex justify-between gap-2">
            <dt>Version</dt>
            <dd className="font-mono text-[var(--foreground)]">v{NOODLECUP_VERSION}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Storage</dt>
            <dd className="text-[var(--foreground)]">Local (SQLite + SecretStore)</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Network</dt>
            <dd className="text-[var(--foreground)]">Provider APIs only</dd>
          </div>
        </dl>
      </div>

      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--foreground)]">
          <Keyboard className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden />
          <span>Keyboard shortcuts</span>
        </div>
        <div className="divide-y divide-[var(--border-hairline)] rounded-[var(--radius)] border border-[var(--border-hairline)]">
          {SHORTCUT_SUMMARY.map((s) => (
            <div key={s.keys} className="flex items-baseline gap-3 px-2.5 py-1.5">
              <span className="w-24 shrink-0 font-mono text-[11px] text-[var(--foreground)]">{s.keys}</span>
              <span className="min-w-0 flex-1 text-[11px] text-[var(--muted-foreground)]">{s.action}</span>
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Topic
        </div>
        <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">{meta?.description}</p>
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
          Module <span className="font-mono text-[var(--foreground)]">about</span> · topic{" "}
          <span className="font-mono text-[var(--foreground)]">{topic}</span> · opened from the Noodlecup logo
          in the Module Column footer.
        </p>
      </div>
    </div>
  );
}
