import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { LifeBuoy, Stethoscope } from "lucide-react";
import type { ModuleContext } from "../../modules/types.js";
import { DEFAULT_SETTINGS_SECTION, SETTINGS_SECTIONS, type SettingsSectionId } from "../settings/sections.js";
import { SettingsNavList, SettingsSectionContent, settingsContentWidthClass } from "../settings/SettingsView.js";
import { SettingsPageHeader } from "../settings/SettingsPrimitives.js";
import { CopyButton } from "../CopyButton.js";

interface SettingsModuleState {
  active: SettingsSectionId;
  setActive: (id: SettingsSectionId) => void;
}

const SettingsModuleContext = createContext<SettingsModuleState | null>(null);

function useSettingsModule(): SettingsModuleState {
  const ctx = useContext(SettingsModuleContext);
  if (!ctx) throw new Error("SettingsModule slots must render inside SettingsModuleProvider");
  return ctx;
}

/** Shared active-section state for the Settings shell slots (Nav + Workspace + Sub Actions). */
export function SettingsModuleProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const stableSetActive = useCallback((id: SettingsSectionId) => setActive(id), []);
  return (
    <SettingsModuleContext.Provider value={{ active, setActive: stableSetActive }}>
      {children}
    </SettingsModuleContext.Provider>
  );
}

/** Module Nav Column slot: the six Settings sections (clean & calm — the
 * module title lives on the Module Workspace Column header, blueprint §1.4). */
export function SettingsNavSlot() {
  const { active, setActive } = useSettingsModule();
  return (
    <div className="flex min-h-0 flex-1 flex-col pt-2">
      <SettingsNavList active={active} onSelect={setActive} />
    </div>
  );
}

/**
 * Universal rule (blueprint §1.4): the module title no longer sits in the
 * Module Nav Column header — it lives on the Module Workspace Column header.
 * The Nav header slot stays empty & calm.
 */
export function SettingsNavHeaderSlot() {
  return null;
}

/** Module Workspace Column slot: the active Settings section. Providers gets
 * the full workspace width for its two-pane master-detail layout (blueprint
 * §2.9); every other section keeps the centered `max-w-3xl` column. */
export function SettingsWorkspaceSlot({ ctx }: { ctx: ModuleContext }) {
  const { active, setActive } = useSettingsModule();
  const activeMeta = SETTINGS_SECTIONS.find((s) => s.id === active) ?? SETTINGS_SECTIONS[0];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={settingsContentWidthClass(active)}>
        <SettingsPageHeader title={activeMeta?.label ?? "Settings"} description={activeMeta?.description} />
        <SettingsSectionContent
          active={active}
          harnesses={ctx.harnesses ?? []}
          profiles={ctx.profiles}
          secretBackend={ctx.secretBackend ?? ""}
          notice={ctx.settingsNotice ?? null}
          onDismissNotice={ctx.onDismissSettingsNotice}
          onChanged={ctx.onSettingsChanged ?? (async () => { await ctx.refreshAll(); })}
          theme={ctx.theme ?? "dark"}
          onToggleTheme={ctx.onToggleTheme ?? (() => {})}
          {...(ctx.onSetTheme ? { onSetTheme: ctx.onSetTheme } : {})}
          {...(ctx.focusMode ? { focusMode: ctx.focusMode } : {})}
          {...(ctx.onChangeFocusMode ? { onChangeFocusMode: ctx.onChangeFocusMode } : {})}
          onNavigate={setActive}
          discoveries={ctx.discoveries}
          discoverLoading={ctx.discoverLoading}
          onDiscoveryUpdated={ctx.onDiscoveryUpdated}
          openThread={ctx.openThread}
          activeProjectId={ctx.threads.find((t) => t.id === ctx.activeThreadId)?.projectId ?? null}
          {...(ctx.insertComposerText ? { insertComposerText: ctx.insertComposerText } : {})}
          {...(ctx.threadSettings ? { threadSettings: ctx.threadSettings } : {})}
          {...(ctx.onUpdateThreadSettings ? { onUpdateThreadSettings: ctx.onUpdateThreadSettings } : {})}
          {...(ctx.mcpServersTick !== undefined ? { refreshTick: ctx.mcpServersTick } : {})}
        />
      </div>
    </div>
  );
}

/** Universal rule (blueprint §1.4): module title on the left of the Module
 * Workspace Column header, active section label beside it. */
export function SettingsWorkspaceHeaderSlot() {
  const { active } = useSettingsModule();
  const meta = SETTINGS_SECTIONS.find((s) => s.id === active);
  return (
    <div className="flex w-full items-center gap-2 px-3 py-1">
      <span className="shrink-0 text-[13px] font-semibold text-[var(--foreground)]">Settings</span>
      {meta ? (
        <span className="truncate text-[13px] text-[var(--muted-foreground)]">· {meta.label}</span>
      ) : null}
    </div>
  );
}

/**
 * Module Sub Actions Column slot (collapsed by default for Settings):
 * contextual help + diagnostics for the active section.
 */
export function SettingsSubActionsSlot({ ctx }: { ctx: ModuleContext }) {
  const { active } = useSettingsModule();
  const meta = SETTINGS_SECTIONS.find((s) => s.id === active);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
        <LifeBuoy className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden />
        <span>About this section</span>
      </div>
      <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
        {meta?.description ?? "Settings live inside the 4-column shell — the Module Column stays visible."}
      </p>
      <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
          <Stethoscope className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
          Diagnostics snapshot
        </div>
        <dl className="space-y-1 text-[11px] text-[var(--muted-foreground)]">
          <div className="flex justify-between gap-2">
            <dt>Section</dt>
            <dd className="font-mono text-[var(--foreground)]">{active}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Profiles</dt>
            <dd className="text-[var(--foreground)]">{ctx.profiles.length}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Projects</dt>
            <dd className="text-[var(--foreground)]">{ctx.projects.length}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>Secret backend</dt>
            <dd className="font-mono text-[var(--foreground)]">{ctx.secretBackend ?? "unknown"}</dd>
          </div>
        </dl>
        <div className="mt-2">
          <CopyButton
            text={`Settings section: ${meta?.label ?? active} (${active})`}
            label="Copy section reference"
            showLabel
          />
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
        Press Ctrl/Cmd+J to open or collapse this Module Sub Actions Column. Open state and width locks are remembered per module; unlocked widths are shared across modules.
      </p>
    </div>
  );
}
