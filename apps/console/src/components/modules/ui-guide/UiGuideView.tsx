import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { BookOpen, Keyboard } from "lucide-react";
import type { PermissionMode } from "@noodlecup/domain";
import { cn } from "../../../lib/cn.js";
import { CopyButton } from "../../CopyButton.js";
import { PermissionSelector } from "../../PermissionSelector.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";
import { CalloutBlock } from "../../markdown/CalloutBlock.js";
import { MarkdownRenderer } from "../../markdown/MarkdownRenderer.js";
import { RichTable } from "../../markdown/RichTable.js";
import {
  COMPONENT_CATALOG,
  MODULE_CONTRACT_SNIPPET,
  SHELL_COLUMNS,
  SHORTCUTS,
  THEME_SWATCHES,
  UI_GUIDE_SECTION_GROUPS,
  UI_GUIDE_SECTIONS,
  type ComponentCatalogEntry,
  type ShellColumnCatalogEntry,
  type UiGuideSectionId,
} from "./catalog.js";
import { AgentPlaybookSection } from "./AgentPlaybookSection.js";
import { EnvSnapshotSection } from "./EnvSnapshotSection.js";
import { HarnessesSection } from "./HarnessesSection.js";
import { ToolsMcpSection } from "./ToolsMcpSection.js";

interface UiGuideState {
  section: UiGuideSectionId;
  setSection: (s: UiGuideSectionId) => void;
  selectedSlotId: string;
  selectSlot: (id: string) => void;
  selectedComponent: string | null;
  selectComponent: (name: string | null) => void;
}

const UiGuideContext = createContext<UiGuideState | null>(null);

function useUiGuide(): UiGuideState {
  const ctx = useContext(UiGuideContext);
  if (!ctx) throw new Error("UI Guide slots must render inside UiGuideModuleProvider");
  return ctx;
}

export function UiGuideModuleProvider({ children }: { children: ReactNode }) {
  const [section, setSection] = useState<UiGuideSectionId>("overview");
  const [selectedSlotId, setSelectedSlotId] = useState<string>("module-sub-actions");
  const [selectedComponent, setSelectedComponent] = useState<string | null>(null);

  const value = useMemo<UiGuideState>(
    () => ({
      section,
      setSection,
      selectedSlotId,
      selectSlot: (id) => {
        setSelectedSlotId(id);
        setSelectedComponent(null);
      },
      selectedComponent,
      selectComponent: (name) => setSelectedComponent(name),
    }),
    [section, selectedSlotId, selectedComponent],
  );

  return <UiGuideContext.Provider value={value}>{children}</UiGuideContext.Provider>;
}

// ---------------------------------------------------------------------------
// Shared little pieces
// ---------------------------------------------------------------------------

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1">
      <span className="shrink-0 text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
        {label}
      </span>
      <span className="min-w-0 text-right text-[13px] text-[var(--foreground)]">{children}</span>
    </div>
  );
}

function SlotDetails({ column }: { column: ShellColumnCatalogEntry }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold tracking-tight text-[var(--foreground)]">{column.name}</h3>
        <CopyButton text={column.name} label="Copy canonical name" showLabel />
      </div>
      <div className="mt-2 divide-y divide-[var(--border-hairline)]">
        <DetailRow label="Slot ID">
          <span className="font-mono text-[12px]">{column.id}</span>{" "}
          <CopyButton text={column.id} label="Copy slot ID" />
        </DetailRow>
        <DetailRow label="Width">{column.width}</DetailRow>
        <DetailRow label="Resize bounds">{column.resizeBounds}</DetailRow>
        <DetailRow label="Shortcut">
          <span className="font-mono text-[12px]">{column.shortcut}</span>
        </DetailRow>
        <DetailRow label="Code file">
          <span className="font-mono text-[11px] break-all">{column.filePath}</span>
        </DetailRow>
        <DetailRow label="Top Bar">{column.topBar}</DetailRow>
        <DetailRow label="Footer Bar">{column.footerBar}</DetailRow>
      </div>
      <p className="mt-2 text-[13px] leading-relaxed text-[var(--muted-foreground)]">{column.behavior}</p>
    </div>
  );
}

function AnatomyWireframe() {
  const { selectedSlotId, selectSlot } = useUiGuide();
  return (
    <div>
      <div className="flex h-52 gap-1.5" role="listbox" aria-label="4-column anatomy">
        {SHELL_COLUMNS.map((column, index) => {
          const selected = column.id === selectedSlotId;
          return (
            <div
              key={column.id}
              role="option"
              aria-selected={selected}
              tabIndex={0}
              onMouseEnter={() => selectSlot(column.id)}
              onClick={() => selectSlot(column.id)}
              onFocus={() => selectSlot(column.id)}
              className={cn(
                "flex cursor-pointer flex-col overflow-hidden rounded-md border text-left transition",
                index === 0 ? "w-14" : index === 1 ? "w-28" : index === 3 ? "w-32" : "min-w-0 flex-1",
                selected
                  ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] ring-2 ring-[var(--ring)]"
                  : "border-[var(--border)] bg-[var(--surface-raised)] hover:bg-[var(--state-hover)]",
              )}
              title={`${column.name} (${column.id})`}
            >
              <div className="flex h-6 shrink-0 items-center border-b border-[var(--border-hairline)] px-1.5 text-[9px] font-semibold tracking-wide text-[var(--subtle-foreground)] uppercase">
                Top Bar
              </div>
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-1.5 py-2">
                <span className="text-center text-[10px] leading-tight font-semibold text-[var(--foreground)]">
                  {column.name}
                </span>
                <span className="font-mono text-[8px] break-all text-[var(--subtle-foreground)]">{column.id}</span>
                <span className="text-[8px] text-[var(--subtle-foreground)]">
                  {column.shortcut !== "—" ? column.shortcut : column.width}
                </span>
              </div>
              <div className="flex h-6 shrink-0 items-center border-t border-[var(--border-hairline)] px-1.5 text-[9px] font-semibold tracking-wide text-[var(--subtle-foreground)] uppercase">
                Footer Bar
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-[var(--subtle-foreground)]">
        Hover or click any column — or its Top Bar / Footer Bar — to inspect its canonical name, slot ID, resize
        bounds, shortcut, and code file. Copy the exact name (e.g. “Module Sub Actions Column”) straight into chat.
      </p>
    </div>
  );
}

function ComponentCard({ entry }: { entry: ComponentCatalogEntry }) {
  const { selectedComponent, selectComponent } = useUiGuide();
  const selected = selectedComponent === entry.name;

  let live: ReactNode = null;
  switch (entry.name) {
    case "Button":
      live = (
        <div className="flex flex-wrap gap-1.5">
          <Button variant="default" size="sm">Default</Button>
          <Button variant="secondary" size="sm">Secondary</Button>
          <Button variant="ghost" size="sm">Ghost</Button>
          <Button variant="destructive" size="sm">Destructive</Button>
        </div>
      );
      break;
    case "Select": {
      // Local demo state via a tiny wrapper component below.
      live = <SelectDemo />;
      break;
    }
    case "Card":
      live = (
        <Card className="p-2.5 text-[13px] text-[var(--foreground)]">
          Raised surface with hairline border.
        </Card>
      );
      break;
    case "Badge":
      live = (
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="muted">muted</Badge>
          <Badge variant="accent">accent</Badge>
          <Badge variant="success">success</Badge>
          <Badge variant="warning">warning</Badge>
          <Badge variant="destructive">destructive</Badge>
        </div>
      );
      break;
    case "CopyButton":
      live = <CopyButton text="Module Sub Actions Column" label="Copy canonical name" showLabel />;
      break;
    case "ProviderIcon":
      live = (
        <div className="flex items-center gap-3 text-[var(--muted-foreground)]">
          <ProviderIcon harnessId="pi" className="h-4 w-4" />
          <ProviderIcon harnessId="opencode" className="h-4 w-4" />
          <ProviderIcon harnessId="antigravity" className="h-4 w-4" />
          <span className="text-xs">pi · opencode · antigravity</span>
        </div>
      );
      break;
    case "PermissionSelector":
      live = <PermissionDemo />;
      break;
    case "MarkdownRenderer":
      live = (
        <div className="md-body max-h-36 overflow-hidden text-[13px]">
          <MarkdownRenderer text={"## Heading\n\nSome **bold** text and a `code` span.\n\n- one\n- two"} />
        </div>
      );
      break;
    case "RichTable":
      live = (
        <RichTable rows={[["Column", "Width"], ["Module Nav Column", "180–420px"], ["Module Sub Actions Column", "280–760px"]]}>
          <table>
            <tbody />
          </table>
        </RichTable>
      );
      break;
    case "CalloutBlock":
      live = (
        <CalloutBlock kind="note" title="Note" raw="Calm zinc callouts keep long answers scannable.">
          Calm zinc callouts keep long answers scannable.
        </CalloutBlock>
      );
      break;
    case "ChartBlock":
      live = <p className="text-xs text-[var(--muted-foreground)]">Renders inside MarkdownRenderer from a ```chart fence — see a chat message with a chart.</p>;
      break;
    case "FourColumnShell":
      live = <AnatomyWireframe />;
      break;
    default:
      live = <Input placeholder="Shared text input" aria-label="UI Guide input demo" className="max-w-[200px]" />;
      break;
  }

  return (
    <Card
      className={cn(
        "cursor-pointer p-3 transition hover:bg-[var(--state-hover)]",
        selected && "ring-2 ring-[var(--ring)]",
      )}
      onClick={() => selectComponent(selected ? null : entry.name)}
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[13px] font-semibold text-[var(--foreground)]">{entry.name}</h4>
        <CopyButton text={entry.name} label={`Copy "${entry.name}"`} />
      </div>
      <p className="mt-0.5 font-mono text-[10px] break-all text-[var(--subtle-foreground)]">{entry.filePath}</p>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">{entry.description}</p>
      <div className="mt-2.5">{live}</div>
    </Card>
  );
}

function SelectDemo() {
  const [value, setValue] = useState("module-nav");
  const options = [
    { value: "module-column", label: "Module Column" },
    { value: "module-nav", label: "Module Nav Column" },
    { value: "module-workspace", label: "Module Workspace Column" },
    { value: "module-sub-actions", label: "Module Sub Actions Column" },
  ];
  return (
    <div className="max-w-[220px]">
      <Select
        value={value}
        items={toSelectItems(options)}
        onValueChange={(next) => {
          if (typeof next === "string") setValue(next);
        }}
      >
        <SelectTrigger aria-label="UI Guide select demo" className="h-8 text-[13px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function PermissionDemo() {
  const [mode, setMode] = useState<PermissionMode>("prompt");
  return <PermissionSelector value={mode} onChange={setMode} />;
}

// ---------------------------------------------------------------------------
// Module Nav Column
// ---------------------------------------------------------------------------

export function UiGuideNavSlot() {
  const { section, setSection } = useUiGuide();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav aria-label="UI Guide sections" className="flex-1 space-y-1 overflow-y-auto px-2.5 py-3">
        {UI_GUIDE_SECTION_GROUPS.map((group) => {
          const sections = UI_GUIDE_SECTIONS.filter((s) => s.group === group.id);
          if (sections.length === 0) return null;
          return (
            <div key={group.id}>
              <p className="px-2.5 pt-2 pb-1 text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                {group.label}
              </p>
              {sections.map((s) => {
                const selected = section === s.id;
                const Icon = s.icon;
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    onClick={() => setSection(s.id)}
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
                    <span className="truncate">{s.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
    </div>
  );
}

/**
 * Universal rule (blueprint §1.4): the module title no longer sits in the
 * Module Nav Column header — it lives on the Module Workspace Column header.
 * The Nav header slot stays empty & calm.
 */
export function UiGuideNavHeaderSlot() {
  return null;
}

export function UiGuideNavFooterSlot() {
  return (
    <span>
      {SHELL_COLUMNS.length} columns · {COMPONENT_CATALOG.length} components
    </span>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

/** Universal rule (blueprint §1.4): module title on the left of the Module
 * Workspace Column header, active section label beside it. */
export function UiGuideWorkspaceHeaderSlot() {
  const { section } = useUiGuide();
  const meta = UI_GUIDE_SECTIONS.find((s) => s.id === section);
  return (
    <div className="flex w-full items-center gap-2 px-3 py-1">
      <span className="shrink-0 text-[13px] font-semibold text-[var(--foreground)]">UI Guide</span>
      {meta ? (
        <span className="truncate text-[13px] text-[var(--muted-foreground)]">· {meta.label}</span>
      ) : null}
    </div>
  );
}

export function UiGuideWorkspaceSlot() {
  const { section, selectedSlotId, selectSlot } = useUiGuide();
  const selectedColumn = SHELL_COLUMNS.find((c) => c.id === selectedSlotId) ?? SHELL_COLUMNS[3]!;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl p-5">
        {section === "overview" ? (
          <div className="flex flex-col gap-4">
            <div>
              <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">The permanent 4-column shell</h2>
              <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
                Every module — Home, Chat, Settings, Dashboard, Usage, Git, Notes, Vault, About, UI Guide — renders
                inside one unified shell. These exact names are the shared vocabulary between you and your agents.
              </p>
            </div>
            <Card className="p-4">
              <AnatomyWireframe />
            </Card>
            <Card className="p-4">
              <SlotDetails column={selectedColumn} />
            </Card>
            <Card className="p-4">
              <h3 className="mb-2 text-sm font-semibold text-[var(--foreground)]">Shell invariants</h3>
              <ul className="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-[var(--muted-foreground)]">
                <li>
                  <strong className="text-[var(--foreground)]">Settings is not a page:</strong> the Module Column
                  stays visible, the Module Nav Column lists the six Settings sections, and the Module Workspace
                  Column renders the active section.
                </li>
                <li>Nav/Sub Actions open state and width locks persist <strong className="text-[var(--foreground)]">per module</strong> while unlocked widths are <strong className="text-[var(--foreground)]">shared across modules</strong> (key <span className="font-mono">noodlecup:shell-layout</span>).</li>
                <li>Chat keeps per-thread Sub Actions tab memory; native browser views resync via ResizeObserver as columns resize.</li>
              </ul>
            </Card>
          </div>
        ) : null}

        {section === "slots" ? (
          <div className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">4-Column Slots</h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {SHELL_COLUMNS.map((column) => (
                <Card
                  key={column.id}
                  className="cursor-pointer p-4 transition hover:bg-[var(--state-hover)]"
                  onClick={() => selectSlot(column.id)}
                >
                  <SlotDetails column={column} />
                </Card>
              ))}
            </div>
          </div>
        ) : null}

        {section === "contract" ? (
          <div className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Module Contract</h2>
            <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
              New modules plug into the shell through the <span className="font-mono">NoodlecupModule</span> slot
              interface — every slot optional, zero layout duplication. Register once and the module joins the
              Module Column, shortcuts, badges, and prefs automatically.
            </p>
            <Card className="p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">
                  apps/console/src/modules/types.ts
                </span>
                <CopyButton text={MODULE_CONTRACT_SNIPPET} label="Copy contract" showLabel />
              </div>
              <pre className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
                {MODULE_CONTRACT_SNIPPET}
              </pre>
              <pre className="mt-3 overflow-x-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
{`registerModule({
  id: "notes",
  label: "Notes",
  icon: StickyNote,
  renderNav: (ctx) => <NotesNavSlot />,
  renderWorkspace: (ctx) => <NotesWorkspaceSlot ctx={ctx} />,
  renderSubActions: (ctx) => <NotesSubActionsSlot ctx={ctx} />,
});`}
              </pre>
            </Card>
          </div>
        ) : null}

        {section === "theme" ? (
          <div className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Theme &amp; Typography</h2>
            <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
              Strict 3-tone zinc OKLCH tokens — zero hardcoded hex in console code. Dark: zinc 950 workspace / 900
              surfaces / 850 borders. Light: zinc 100 / 50 / 200. These swatches are live CSS variables.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {THEME_SWATCHES.map((swatch) => (
                <Card key={swatch.token} className="flex items-center gap-3 p-3">
                  <span
                    className={cn("h-10 w-14 shrink-0 rounded-md border border-[var(--border)]", swatch.className)}
                    aria-hidden
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--foreground)]">
                      {swatch.token}
                      <CopyButton text={swatch.token} label={`Copy ${swatch.token}`} />
                    </span>
                    <span className="block text-xs text-[var(--muted-foreground)]">{swatch.role}</span>
                  </span>
                </Card>
              ))}
            </div>
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold text-[var(--foreground)]">App vs Workbench fonts</h3>
              <div className="space-y-3">
                <div>
                  <p className="mb-1 font-mono text-[11px] text-[var(--subtle-foreground)]">
                    --nc-app-font-family / --nc-app-font-size / --nc-app-font-color
                  </p>
                  <p
                    className="text-[var(--foreground)]"
                    style={{
                      fontFamily: "var(--nc-app-font-family, var(--font-sans))",
                      fontSize: "var(--nc-app-font-size, 13px)",
                      color: "var(--nc-app-font-color, var(--foreground))",
                    }}
                  >
                    App scope — shell chrome, navigation, and controls (13px default).
                  </p>
                </div>
                <div>
                  <p className="mb-1 font-mono text-[11px] text-[var(--subtle-foreground)]">
                    --nc-workbench-font-family / --nc-workbench-font-size / --nc-workbench-font-color
                  </p>
                  <p className="nc-workbench-font">
                    Workbench scope — chat timeline, markdown prose, diffs, and terminal readback (14px default).
                  </p>
                </div>
              </div>
            </Card>
          </div>
        ) : null}

        {section === "components" ? (
          <div className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Reusable Component Catalog</h2>
            <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
              Live mini-examples of the shared components every module reuses. Click a card to inspect it in the
              Module Sub Actions Column.
            </p>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {COMPONENT_CATALOG.map((entry) => (
                <ComponentCard key={entry.name} entry={entry} />
              ))}
            </div>
          </div>
        ) : null}

        {section === "harnesses" ? <HarnessesSection /> : null}

        {section === "tools-mcp" ? <ToolsMcpSection /> : null}

        {section === "agent-playbook" ? <AgentPlaybookSection /> : null}

        {section === "env-snapshot" ? <EnvSnapshotSection /> : null}

        {section === "shortcuts" ? (
          <div className="flex flex-col gap-3">
            <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--foreground)]">
              <Keyboard className="h-5 w-5 text-[var(--muted-foreground)]" aria-hidden /> Shortcuts &amp; Actions
            </h2>
            <Card className="divide-y divide-[var(--border-hairline)] p-0">
              {SHORTCUTS.map((s) => (
                <div key={s.keys} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3">
                  <span className="w-44 shrink-0 font-mono text-[12px] font-medium text-[var(--foreground)]">{s.keys}</span>
                  <span className="text-[13px] font-medium text-[var(--foreground)]">{s.action}</span>
                  <span className="min-w-0 flex-1 text-[13px] text-[var(--muted-foreground)]">{s.detail}</span>
                  <CopyButton text={s.keys} label="Copy shortcut" />
                </div>
              ))}
            </Card>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Sub Actions Column — inspector
// ---------------------------------------------------------------------------

export function UiGuideSubActionsSlot() {
  const { selectedSlotId, selectedComponent, selectSlot } = useUiGuide();
  const component = COMPONENT_CATALOG.find((c) => c.name === selectedComponent) ?? null;
  const column = SHELL_COLUMNS.find((c) => c.id === selectedSlotId) ?? SHELL_COLUMNS[3]!;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
        <BookOpen className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden />
        <span>Inspector</span>
      </div>
      {component ? (
        <>
          <div>
            <h3 className="text-base font-semibold text-[var(--foreground)]">{component.name}</h3>
            <p className="mt-0.5 font-mono text-[11px] break-all text-[var(--subtle-foreground)]">{component.filePath}</p>
          </div>
          <p className="text-[13px] leading-relaxed text-[var(--muted-foreground)]">{component.description}</p>
          <div>
            <p className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
              Reference snippet
            </p>
            <pre className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 font-mono text-[11px] text-[var(--foreground)]">
              {component.snippet}
            </pre>
            <div className="mt-2 flex flex-wrap gap-2">
              <CopyButton text={component.snippet} label="Copy snippet" showLabel />
              <CopyButton text={component.name} label="Copy name" showLabel />
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => selectSlot(selectedSlotId)}>
            Back to slot inspector
          </Button>
        </>
      ) : (
        <>
          <SlotDetails column={column} />
          <div>
            <p className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
              Copyable reference
            </p>
            <pre className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 font-mono text-[11px] text-[var(--foreground)]">
              {`"${column.name}" — slot "${column.id}" in the Module Workspace shell (${column.width}${column.shortcut !== "—" ? `, ${column.shortcut}` : ""}).`}
            </pre>
            <div className="mt-2 flex flex-wrap gap-2">
              <CopyButton
                text={`"${column.name}"`}
                label="Copy name"
                showLabel
              />
              <CopyButton text={column.id} label="Copy slot ID" showLabel />
            </div>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
            Click a component card in the Component Catalog to inspect that component here instead. Hover the anatomy
            wireframe to switch slots.
          </p>
        </>
      )}
    </div>
  );
}

export function UiGuideSubActionsHeaderSlot() {
  const { selectedComponent, selectedSlotId } = useUiGuide();
  const column = SHELL_COLUMNS.find((c) => c.id === selectedSlotId);
  return (
    <span className="text-[13px] font-semibold text-[var(--foreground)]">
      {selectedComponent ?? column?.name ?? "Inspector"}
    </span>
  );
}
