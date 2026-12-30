import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { ProfileDiscovery, ProfileRecord, ThreadSettings } from "@noodlecup/domain";
import { ArrowLeft, Search } from "lucide-react";
import type { HarnessInfo } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { useHarnessUpdates } from "../../state/useHarnessUpdates.js";
import type { ThemeMode } from "../../lib/prefs.js";
import type { FocusModePrefs } from "../../lib/focusMode.js";
import { SettingsPageHeader } from "./SettingsPrimitives.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import { BlockErrorBoundary } from "../markdown/BlockErrorBoundary.js";
import { AppearanceSection } from "./AppearanceSection.js";
import { AutomationsSection } from "./AutomationsSection.js";
import { ConnectionsSection } from "./ConnectionsSection.js";
import { GeneralSection } from "./GeneralSection.js";
import { HelpSection } from "./HelpSection.js";
import { IntegrationsSection } from "./IntegrationsSection.js";
import { KeyboardSection } from "./KeyboardSection.js";
import { ProfileSection } from "./ProfileSection.js";
import { MemorySection } from "./MemorySection.js";
import { MobileConnectSection } from "./MobileConnectSection.js";
import { PluginsSection } from "./PluginsSection.js";
import { ProvidersSection } from "./ProvidersSection.js";
import { SecretsSection } from "./SecretsSection.js";
import { ServicesSection } from "./ServicesSection.js";
import { ThreadsSection } from "./ThreadsSection.js";
import { TimeDateSection } from "./TimeDateSection.js";
import { ToolsSection } from "./ToolsSection.js";
import { UpdatesSection } from "./UpdatesSection.js";
import {
  DEFAULT_SETTINGS_SECTION,
  SETTINGS_SECTIONS,
  filterSettingsSections,
  groupedSettingsSections,
} from "./sections.js";
import type { SettingsSectionId } from "./sections.js";

export interface SettingsViewProps {
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  secretBackend: string;
  notice?: string | null;
  onDismissNotice?: () => void;
  onBack: () => void;
  onChanged: () => Promise<void>;
  theme: ThemeMode;
  onToggleTheme: () => void;
  /** Set a theme mode directly (Appearance 4-card selector). */
  onSetTheme?: (mode: ThemeMode) => void;
  /** Optional deep link target; defaults to the General section. */
  initialSection?: SettingsSectionId;
  /** P1 seam: live per-profile discoveries (Providers catalog); undefined → lazy fetch. */
  discoveries?: Record<string, ProfileDiscovery>;
  /** P1 seam: profile ids with an in-flight discover request. */
  discoverLoading?: ReadonlySet<string>;
  /** Sync explicit refresh results back into the shell cache. */
  onDiscoveryUpdated?: (profileId: string, discovery: ProfileDiscovery) => void;
}

/** Props the active-section renderer needs (shared by the legacy page and the shell module). */
export interface SettingsSectionContentProps {
  active: SettingsSectionId;
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  secretBackend: string;
  notice?: string | null;
  onDismissNotice?: () => void;
  onChanged: () => Promise<void>;
  theme: ThemeMode;
  onToggleTheme: () => void;
  /** Set a theme mode directly (Appearance 4-card selector). */
  onSetTheme?: (mode: ThemeMode) => void;
  /** Focus Mode preferences and updater (Settings → Appearance). */
  focusMode?: FocusModePrefs;
  onChangeFocusMode?: (next: FocusModePrefs) => void;
  /** Jump to another section (used by Profile → Providers / Appearance). */
  onNavigate?: (section: SettingsSectionId) => void;
  /** P1 seam: live per-profile discoveries (Providers catalog); undefined → lazy fetch. */
  discoveries?: Record<string, ProfileDiscovery>;
  /** P1 seam: profile ids with an in-flight discover request. */
  discoverLoading?: ReadonlySet<string>;
  /** Sync explicit refresh results back into the shell cache. */
  onDiscoveryUpdated?: (profileId: string, discovery: ProfileDiscovery) => void;
  /** Phase T9: open a thread (Watched PRs card). */
  openThread?: (threadId: string) => void;
  /** Phase T9: active project id (dev-script detection in Services). */
  activeProjectId?: string | null;
  /** Phase T9: insert a guided prompt into the chat composer (plugin scaffold). */
  insertComposerText?: (text: string) => void;
  /** Server-synced Settings → Threads state. */
  threadSettings?: ThreadSettings;
  onUpdateThreadSettings?: (next: ThreadSettings) => void | Promise<unknown>;
  /**
   * Bumped whenever the server broadcasts `mcp_server_updated` (WS) so the
   * Tools/Integrations sections refresh live without a manual reload
   * (0.1 integration wiring).
   */
  refreshTick?: number;
}

/** Sections whose two-pane master-detail layout needs the full workspace width. */
const FULL_WIDTH_SECTIONS: readonly SettingsSectionId[] = ["providers"];
/** List-heavy sections that read better in a wider (but still bounded) column. */
const WIDE_SECTIONS: readonly SettingsSectionId[] = [
  "threads",
  "integrations",
  "tools",
  "plugins",
  "secrets",
  "connections",
  "mobile",
  "services",
  "automations",
  "memory",
];

/** Shared content-width rule for the Settings workspace (legacy page + shell module). */
export function settingsContentWidthClass(id: SettingsSectionId): string {
  if (FULL_WIDTH_SECTIONS.includes(id)) return "w-full px-4 py-4 md:px-6 md:py-5";
  if (WIDE_SECTIONS.includes(id)) return "mx-auto w-full max-w-4xl p-4 md:p-6";
  return "mx-auto w-full max-w-3xl p-4 md:p-6";
}

/** Renders exactly one settings section inside an error boundary (never blanks the whole app). */
export function SettingsSectionContent(props: SettingsSectionContentProps): ReactNode {
  return (
    <BlockErrorBoundary key={props.active} label={`Could not render ${props.active} settings`}>
      {renderSettingsSection(props)}
    </BlockErrorBoundary>
  );
}

function renderSettingsSection(props: SettingsSectionContentProps): ReactNode {
  switch (props.active) {
    case "general":
      return <GeneralSection secretBackend={props.secretBackend} />;
    case "threads":
      return (
        <ThreadsSection
          profiles={props.profiles}
          discoveries={props.discoveries}
          onDataChanged={props.onChanged}
          threadSettings={props.threadSettings}
          onUpdateThreadSettings={props.onUpdateThreadSettings}
          {...(props.openThread ? { onOpenThread: props.openThread } : {})}
        />
      );
    case "profile":
      return <ProfileSection profiles={props.profiles} onNavigate={props.onNavigate} />;
    case "providers":
      return (
        <ProvidersSection
          harnesses={props.harnesses}
          profiles={props.profiles}
          notice={props.notice}
          onDismissNotice={props.onDismissNotice}
          onChanged={props.onChanged}
          discoveries={props.discoveries}
          discoverLoading={props.discoverLoading}
          onDiscoveryUpdated={props.onDiscoveryUpdated}
        />
      );
    case "integrations":
      return <IntegrationsSection onNavigate={props.onNavigate} {...(props.refreshTick !== undefined ? { refreshTick: props.refreshTick } : {})} />;
    case "tools":
      return <ToolsSection {...(props.refreshTick !== undefined ? { refreshTick: props.refreshTick } : {})} />;
    case "plugins":
      return <PluginsSection {...(props.insertComposerText ? { insertComposerText: props.insertComposerText } : {})} />;
    case "secrets":
      return <SecretsSection />;
    case "connections":
      return <ConnectionsSection />;
    case "mobile":
      return <MobileConnectSection />;
    case "services":
      return <ServicesSection {...(props.activeProjectId !== undefined ? { projectId: props.activeProjectId } : {})} />;
    case "automations":
      return <AutomationsSection {...(props.openThread ? { onOpenThread: props.openThread } : {})} />;
    case "memory":
      return <MemorySection />;
    case "time":
      return <TimeDateSection />;
    case "appearance":
      return (
        <AppearanceSection
          theme={props.theme}
          onToggleTheme={props.onToggleTheme}
          {...(props.onSetTheme ? { onSetTheme: props.onSetTheme } : {})}
          {...(props.focusMode ? { focusMode: props.focusMode } : {})}
          {...(props.onChangeFocusMode ? { onChangeFocusMode: props.onChangeFocusMode } : {})}
        />
      );
    case "keyboard":
      return <KeyboardSection />;
    case "updates":
      return <UpdatesSection />;
    case "help":
      return <HelpSection />;
  }
}

/**
 * Settings section navigation list (the Module Nav Column content when the
 * `settings` module is active in the 4-column shell). Fully data-driven from
 * `SETTINGS_SECTIONS` × `SETTINGS_GROUPS`: uppercase group headings, a
 * quick-filter search input, and a crisp active indicator.
 */
export function SettingsNavList({
  active,
  onSelect,
}: {
  active: SettingsSectionId;
  onSelect: (id: SettingsSectionId) => void;
}) {
  const [query, setQuery] = useState("");
  const { totalAvailableUpdates } = useHarnessUpdates({ watchGlobal: false });
  const visible = useMemo(() => filterSettingsSections(SETTINGS_SECTIONS, query), [query]);
  const grouped = useMemo(() => groupedSettingsSections(visible), [visible]);

  return (
    <nav aria-label="Settings sections" className="flex min-h-0 flex-1 flex-col">
      <div className="px-2.5 pb-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search settings…"
            aria-label="Search settings"
            className="h-7 w-full py-1 pl-8 text-xs"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4">
        {grouped.length === 0 ? (
          <p className="px-2.5 py-4 text-xs text-[var(--subtle-foreground)]">No sections match “{query.trim()}”.</p>
        ) : null}
        {grouped.map(({ group, sections }) => (
          <div key={group.id} className="pb-3">
            <div className="px-2.5 pt-2 pb-1.5 text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {sections.map((section) => {
                const Icon = section.icon;
                const selected = section.id === active;
                return (
                  <button
                    key={section.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    onClick={() => onSelect(section.id)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      selected
                        ? "border border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                        : "border border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <Icon
                      className={cn(
                        "h-4 w-4 shrink-0",
                        selected ? "text-[var(--primary)]" : "text-[var(--subtle-foreground)]",
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate">{section.label}</span>
                    {section.id === "updates" && totalAvailableUpdates > 0 ? (
                      <span
                        className="ml-auto inline-flex min-w-[18px] items-center justify-center rounded-full bg-[var(--warning)] px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold text-[var(--foreground)]"
                        aria-label={`${totalAvailableUpdates} ${totalAvailableUpdates === 1 ? "update" : "updates"} available`}
                      >
                        {totalAvailableUpdates}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </nav>
  );
}

/**
 * Legacy standalone settings page (kept for `ProvidersView` compatibility):
 * a left navigation pane plus a scrollable content pane. The canonical path
 * is the `settings` module inside the 4-column shell
 * (`components/modules/SettingsModule.tsx`), which reuses `SettingsNavList`
 * and `SettingsSectionContent` — Settings is never a separate page there.
 */
export function SettingsView(props: SettingsViewProps) {
  const { initialSection, onBack } = props;
  const [active, setActive] = useState<SettingsSectionId>(initialSection ?? DEFAULT_SETTINGS_SECTION);
  const activeMeta = SETTINGS_SECTIONS.find((s) => s.id === active) ?? SETTINGS_SECTIONS[0];

  return (
    <div className="flex h-full flex-col bg-[var(--canvas)] text-[var(--foreground)] md:flex-row">
      {/* Left navigation pane — stacked on narrow viewports, 260px sidebar on md+. */}
      <aside className="flex max-h-[40vh] w-full shrink-0 flex-col border-b border-[var(--sidebar-border)] bg-[var(--sidebar)] md:max-h-none md:w-[260px] md:border-r md:border-b-0">
        <div className="px-3 pt-3">
          <Button variant="ghost" size="sm" onClick={onBack} className="w-full justify-start">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to workspace</span>
          </Button>
        </div>
        <div className="px-4 pt-3 pb-2 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase md:px-5 md:pt-5">
          Settings
        </div>
        <SettingsNavList active={active} onSelect={setActive} />
      </aside>

      {/* Content pane — zinc workspace tone. Providers gets the full width
          for its two-pane master-detail layout (§2.9); list-heavy sections a
          wider bounded column; focused forms the calm `max-w-3xl` column. */}
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className={settingsContentWidthClass(active)}>
          <SettingsPageHeader
            title={activeMeta?.label ?? "Settings"}
            description={activeMeta?.description}
          />
          <SettingsSectionContent {...props} active={active} onNavigate={setActive} />
        </div>
      </main>
    </div>
  );
}
