import type { LucideIcon } from "lucide-react";
import {
  Activity,
  BookOpen,
  Columns3,
  Cpu,
  Keyboard,
  ListChecks,
  Palette,
  ScrollText,
  Shapes,
  Wrench,
} from "lucide-react";

/**
 * Data-driven UI Guide catalog: canonical 4-column shell slots, shortcuts,
 * and the reusable component catalog. The UI Guide renders exclusively
 * from this data so the guide can never drift from the real shell.
 */

export interface ShellColumnCatalogEntry {
  /** Canonical slot id (`module-column`, …). */
  id: string;
  /** Exact canonical column name. */
  name: string;
  behavior: string;
  width: string;
  resizeBounds: string;
  shortcut: string;
  topBar: string;
  footerBar: string;
  filePath: string;
}

export const SHELL_COLUMNS: readonly ShellColumnCatalogEntry[] = [
  {
    id: "module-column",
    name: "Module Column",
    behavior: "Fixed width, always visible in every view. Houses the module icons, a lower Customize + Settings utility group, and the Noodlecup logo footer (Profile & Theme live inside Settings).",
    width: "48px fixed",
    resizeBounds: "Fixed 48px — not resizable",
    shortcut: "—",
    topBar: "PanelLeft Module Nav toggle (always rendered)",
    footerBar: "Noodlecup logo only — opens the full-screen About workspace",
    filePath: "apps/console/src/components/shell/FourColumnShell.tsx",
  },
  {
    id: "module-nav",
    name: "Module Nav Column",
    behavior: "Module navigation (thread sidebar in Chat/Home/Dashboard/Usage/Git, section lists elsewhere). Expandable/collapsible; open state and width lock persisted per module, width shared across unlocked modules with a Lock/Unlock border icon.",
    width: "180–420px",
    resizeBounds: "180–420px drag-resizable",
    shortcut: "Ctrl/Cmd+B",
    topBar: "Module title / primary action (e.g. + New thread, + New note)",
    footerBar: "Module-specific footer (provider quota strip, note count, vault size)",
    filePath: "apps/console/src/components/shell/FourColumnShell.tsx",
  },
  {
    id: "module-workspace",
    name: "Module Workspace Column",
    behavior: "Main flexible workspace. Executes the module's primary purpose and reflows as the Nav / Sub Actions columns resize.",
    width: "Flexible (min 320px)",
    resizeBounds: "Flexible — absorbs Nav/Sub Actions resizes",
    shortcut: "—",
    topBar: "Contextual header (thread title + Sub Actions toggle in Chat; section heading in Settings)",
    footerBar: "Composer/status bar in Chat; quick status/actions elsewhere",
    filePath: "apps/console/src/components/shell/FourColumnShell.tsx",
  },
  {
    id: "module-sub-actions",
    name: "Module Sub Actions Column",
    behavior: "Secondary tools & inspectors for the active module (RightPanel tabs in Chat, File Inspector in Vault, Note Details in Notes). Expandable/collapsible; open state and width lock persisted per module, width shared across unlocked modules with a Lock/Unlock border icon.",
    width: "280–760px",
    resizeBounds: "280–760px drag-resizable",
    shortcut: "Ctrl/Cmd+J",
    topBar: "Tab bar / + New Tab menu / collapse toggle",
    footerBar: "Optional contextual readout",
    filePath: "apps/console/src/components/shell/FourColumnShell.tsx",
  },
];

export interface ShortcutCatalogEntry {
  keys: string;
  action: string;
  detail: string;
}

export const SHORTCUTS: readonly ShortcutCatalogEntry[] = [
  { keys: "Ctrl/Cmd+B", action: "Toggle Module Nav Column", detail: "Per-module open state; width drag-resizes 180–420px." },
  { keys: "Ctrl/Cmd+J", action: "Toggle Module Sub Actions Column", detail: "Per-module open state; width drag-resizes 280–760px. Chat keeps per-thread tabs." },
  { keys: "Ctrl/Cmd+1…9", action: "Jump to rail module", detail: "Nth visible Module Column module, in rail order." },
  { keys: "Ctrl+S (Vault editor)", action: "Save vault file", detail: "Saves the Edit/Split draft; dirty dot clears." },
  { keys: "Enter (Notes quick capture)", action: "Create note instantly", detail: "Keep-style quick capture: Enter/Save creates the note." },
];

export interface ComponentCatalogEntry {
  name: string;
  filePath: string;
  description: string;
  snippet: string;
}

export const COMPONENT_CATALOG: readonly ComponentCatalogEntry[] = [
  {
    name: "Button",
    filePath: "apps/console/src/components/ui/button.tsx",
    description: "Primary action button. Variants: default, secondary, outline, ghost, destructive, destructiveSolid, success. Sizes xs–lg and icon.",
    snippet: `<Button variant="default" size="sm">Save</Button>`,
  },
  {
    name: "Select",
    filePath: "apps/console/src/components/ui/select.tsx",
    description: "shadcn-style select on Base UI. The only select in the app — never a native HTML select element.",
    snippet: `<Select value={v} items={toSelectItems(opts)} onValueChange={setV}>…</Select>`,
  },
  {
    name: "Card",
    filePath: "apps/console/src/components/ui/card.tsx",
    description: "Raised zinc surface container with hairline border and shared radius token.",
    snippet: `<Card className="p-3">…</Card>`,
  },
  {
    name: "Badge",
    filePath: "apps/console/src/components/ui/badge.tsx",
    description: "Compact status/count pill. Variants: muted, accent, success, warning, destructive, outline.",
    snippet: `<Badge variant="muted">3</Badge>`,
  },
  {
    name: "CopyButton",
    filePath: "apps/console/src/components/CopyButton.tsx",
    description: "The one shared copy-to-clipboard button (icon, optional label, copied/failed feedback).",
    snippet: `<CopyButton text="Module Sub Actions Column" showLabel />`,
  },
  {
    name: "ProviderIcon",
    filePath: "apps/console/src/components/ProviderIcon.tsx",
    description: "Unified harness/provider glyph (pi, antigravity, opencode) with terminal fallback.",
    snippet: `<ProviderIcon harnessId={profile.harnessId} />`,
  },
  {
    name: "PermissionSelector",
    filePath: "apps/console/src/components/PermissionSelector.tsx",
    description: "Permission-mode pill (Ask / Auto) with explanatory popover cards.",
    snippet: `<PermissionSelector value={mode} onChange={setMode} />`,
  },
  {
    name: "MarkdownRenderer",
    filePath: "apps/console/src/components/markdown/MarkdownRenderer.tsx",
    description: "Full markdown surface: GFM tables, mermaid, charts, math, callouts, code blocks with diff tints.",
    snippet: `<MarkdownRenderer text={markdown} />`,
  },
  {
    name: "RichTable",
    filePath: "apps/console/src/components/markdown/RichTable.tsx",
    description: "Markdown table with copy-as-CSV/Markdown actions.",
    snippet: `<RichTable rows={rows}>{children}</RichTable>`,
  },
  {
    name: "ChartBlock",
    filePath: "apps/console/src/components/markdown/ChartBlock.tsx",
    description: "Renders ```chart fences into live charts inside markdown.",
    snippet: "```chart … ``` (inside MarkdownRenderer)",
  },
  {
    name: "CalloutBlock",
    filePath: "apps/console/src/components/markdown/CalloutBlock.tsx",
    description: "GitHub-alert style callouts (note/tip/important/warning/caution) in calm zinc tones.",
    snippet: `<CalloutBlock kind="note" title="Note" raw={raw}>…</CalloutBlock>`,
  },
  {
    name: "FourColumnShell",
    filePath: "apps/console/src/components/shell/FourColumnShell.tsx",
    description: "The canonical 4-column shell every module renders inside. One component, zero per-module layout duplication.",
    snippet: `<FourColumnShell layout={layout} onLayoutChange={…} moduleColumn={…} workspace={…} />`,
  },
];

export type UiGuideSectionId =
  | "overview"
  | "slots"
  | "contract"
  | "theme"
  | "components"
  | "shortcuts"
  | "harnesses"
  | "tools-mcp"
  | "agent-playbook"
  | "env-snapshot";

export interface UiGuideSection {
  id: UiGuideSectionId;
  label: string;
  /** Nav group this section belongs to (`design` or `harness`). */
  group: UiGuideSectionGroupId;
  icon: LucideIcon;
}

export type UiGuideSectionGroupId = "design" | "harness";

export const UI_GUIDE_SECTION_GROUPS: ReadonlyArray<{ id: UiGuideSectionGroupId; label: string }> = [
  { id: "design", label: "Design" },
  { id: "harness", label: "Harness Environment" },
];

export const UI_GUIDE_SECTIONS: readonly UiGuideSection[] = [
  { id: "overview", label: "Overview & Anatomy", group: "design", icon: BookOpen },
  { id: "slots", label: "4-Column Slots", group: "design", icon: Columns3 },
  { id: "contract", label: "Module Contract", group: "design", icon: ScrollText },
  { id: "theme", label: "Theme & Typography", group: "design", icon: Palette },
  { id: "components", label: "Component Catalog", group: "design", icon: Shapes },
  { id: "shortcuts", label: "Shortcuts & Actions", group: "design", icon: Keyboard },
  { id: "harnesses", label: "Harnesses & Runtime", group: "harness", icon: Cpu },
  { id: "tools-mcp", label: "Tools & MCP Catalog", group: "harness", icon: Wrench },
  { id: "agent-playbook", label: "Agent Access & How-To", group: "harness", icon: ListChecks },
  { id: "env-snapshot", label: "Live Environment", group: "harness", icon: Activity },
];

/** The TypeScript slot contract shown on the Module Contract card. */
export const MODULE_CONTRACT_SNIPPET = `interface NoodlecupModule {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  category: ModuleCategory;
  defaultPinned: boolean;
  defaultOrder: number;
  removable: boolean;
  hasThreadSidebar: boolean;
  shortcut?: string;
  getBadge?: (ctx: ModuleContext) => ModuleBadge | null;
  render: (ctx: ModuleContext) => ReactNode;
  // Canonical 4-column shell slots — all optional
  renderNav?: (ctx: ModuleContext) => ReactNode;
  renderWorkspace?: (ctx: ModuleContext) => ReactNode;
  renderSubActions?: (ctx: ModuleContext) => ReactNode;
  navHeader?: (ctx: ModuleContext) => ReactNode;
  navFooter?: (ctx: ModuleContext) => ReactNode;
  workspaceHeader?: (ctx: ModuleContext) => ReactNode;
  workspaceFooter?: (ctx: ModuleContext) => ReactNode;
  subActionsHeader?: (ctx: ModuleContext) => ReactNode;
  subActionsFooter?: (ctx: ModuleContext) => ReactNode;
  wrapSlots?: (children: ReactNode, ctx: ModuleContext) => ReactNode;
}`;

/** Theme swatches: live CSS custom properties (no hardcoded hex anywhere). */
export const THEME_SWATCHES: ReadonlyArray<{ token: string; role: string; className: string }> = [
  { token: "--canvas", role: "Workspace tone (dark zinc 950 / light zinc 100)", className: "bg-[var(--canvas)]" },
  { token: "--surface-raised / --card", role: "Surface tone (dark zinc 900 / light zinc 50)", className: "bg-[var(--surface-raised)]" },
  { token: "--sidebar", role: "Module Column / Module Nav chrome", className: "bg-[var(--sidebar)]" },
  { token: "--border / --border-hairline", role: "Borders (dark zinc 850 / light zinc 200)", className: "bg-[var(--border)]" },
  { token: "--state-hover / --state-active", role: "Hover & active states", className: "bg-[var(--state-active)]" },
  { token: "--primary", role: "Accent anchor (selection, focus ring)", className: "bg-[var(--primary)]" },
];
