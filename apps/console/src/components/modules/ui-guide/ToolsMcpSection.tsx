import { useMemo, useState } from "react";
import { CircleSlash, Globe2, Server, Wrench } from "lucide-react";
import type { McpPresetRecord, McpServerRecordExtended } from "../../../lib/connectionsTypes.js";
import { describePresetAuth, deriveOauthHealthBadge } from "../../../lib/mcpOauthUi.js";
import {
  BUILTIN_SERVER_LABELS,
  BUILTIN_TOOL_CATALOG,
  countToolsByServer,
  filterToolCatalog,
  formatBuiltinId,
  formatMcpScope,
  formatToolCount,
  type BuiltinMcpServerId,
} from "../../../lib/uiGuideHarness.js";
import { IntegrationIcon } from "../../IntegrationIcon.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Card } from "../../ui/card.js";
import { CopyButton } from "../../CopyButton.js";
import { Input } from "../../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../../ui/select.js";
import { useHarnessSnapshot } from "./useHarnessSnapshot.js";

const TOOL_FILTER_ALL = "all";
const TOOL_FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: TOOL_FILTER_ALL, label: "All servers" },
  { value: "browser", label: "Browser" },
  { value: "devtools", label: "Devtools" },
  { value: "orchestration", label: "Orchestration" },
];

function ServerRow({ server }: { server: McpServerRecordExtended }) {
  // No live health snapshot on list records — fall back to the connected flag (honest, not fabricated).
  const oauth = deriveOauthHealthBadge(null, server.oauthConnected);
  const builtin = formatBuiltinId(server.builtinId);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--border-hairline)] px-4 py-2.5 last:border-0">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Server className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
        <span className="truncate text-[13px] font-medium text-[var(--foreground)]">{server.name}</span>
        {builtin ? <Badge variant="outline">built-in {builtin}</Badge> : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="muted">{server.transport}</Badge>
        <Badge variant="outline">
          <Globe2 className="h-3 w-3" aria-hidden /> {formatMcpScope(server)}
        </Badge>
        <Badge variant={server.enabled ? "success" : "muted"}>{server.enabled ? "enabled" : "disabled"}</Badge>
        <Badge variant="accent">
          <Wrench className="h-3 w-3" aria-hidden /> {formatToolCount(server.lastToolCount)} tools
        </Badge>
        <Badge variant={oauth.variant}>{oauth.label}</Badge>
      </div>
    </div>
  );
}

function PresetRow({ preset }: { preset: McpPresetRecord }) {
  const auth = describePresetAuth(preset);
  return (
    <div className="flex items-center gap-3 border-b border-[var(--border-hairline)] px-4 py-2.5 last:border-0">
      <IntegrationIcon id={preset.id} name={preset.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-[var(--foreground)]">{preset.name}</p>
        <p className="truncate text-[11px] text-[var(--muted-foreground)]">{preset.description}</p>
      </div>
      <Badge variant={auth.variant} title={auth.hint}>
        {auth.label}
      </Badge>
    </div>
  );
}

/** Tools & MCP Catalog: live servers, verified built-in tool reference, App Connect presets. */
export function ToolsMcpSection() {
  const { snapshot, loading, errors } = useHarnessSnapshot();
  const { servers, presets } = snapshot;
  const [toolQuery, setToolQuery] = useState("");
  const [toolFilter, setToolFilter] = useState<string>(TOOL_FILTER_ALL);

  const selectedServer = toolFilter === TOOL_FILTER_ALL ? null : (toolFilter as BuiltinMcpServerId);
  const visibleTools = useMemo(
    () => filterToolCatalog(BUILTIN_TOOL_CATALOG, toolQuery, selectedServer),
    [toolQuery, selectedServer],
  );
  const catalogCounts = countToolsByServer(BUILTIN_TOOL_CATALOG);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Tools &amp; MCP Catalog</h2>
        <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          Live MCP servers from <span className="font-mono">api.listMcpServers()</span>, the verified built-in tool
          reference, and App Connect presets from <span className="font-mono">api.listMcpPresets()</span>. Tool counts
          show <span className="font-mono">—</span> until a server has been probed.
        </p>
      </div>

      {errors["servers"] ? <Alert variant="destructive">MCP servers unavailable: {errors["servers"]}</Alert> : null}
      {errors["presets"] ? <Alert variant="warning">Presets unavailable: {errors["presets"]}</Alert> : null}

      <Card className="p-0">
        <div className="border-b border-[var(--border-hairline)] px-4 py-2.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Live MCP servers
        </div>
        {loading && servers === null ? (
          <p className="px-4 py-3 text-[13px] text-[var(--muted-foreground)]">Loading MCP servers…</p>
        ) : servers !== null && servers.length > 0 ? (
          servers.map((server) => <ServerRow key={server.id} server={server} />)
        ) : servers !== null ? (
          <p className="px-4 py-3 text-[13px] text-[var(--muted-foreground)]">No MCP servers configured.</p>
        ) : null}
        <p className="border-t border-[var(--border-hairline)] px-4 py-2 text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
          Override policy: thread-level overrides win over project scope, which wins over global — a thread can disable
          or narrow any inherited server without touching Settings.
        </p>
      </Card>

      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">Built-in tool quick reference</h3>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--subtle-foreground)]">
            <span>browser {catalogCounts.browser}</span>
            <span aria-hidden>·</span>
            <span>devtools {catalogCounts.devtools}</span>
            <span aria-hidden>·</span>
            <span>orchestration {catalogCounts.orchestration}</span>
          </div>
        </div>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          Every name below is verified against the runtime sources in{" "}
          <span className="font-mono">apps/server/src/runtime/</span> — never invented.
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Input
            value={toolQuery}
            onChange={(e) => setToolQuery(e.target.value)}
            placeholder="Search tools…"
            aria-label="Search built-in tools"
            className="h-8 max-w-[260px] text-[13px]"
          />
          <Select
            value={toolFilter}
            items={toSelectItems(TOOL_FILTER_OPTIONS)}
            onValueChange={(next) => {
              if (typeof next === "string") setToolFilter(next);
            }}
          >
            <SelectTrigger aria-label="Filter tools by server" className="h-8 w-[170px] text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TOOL_FILTER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[11px] text-[var(--subtle-foreground)]">
            {visibleTools.length} of {BUILTIN_TOOL_CATALOG.length}
          </span>
        </div>

        {visibleTools.length === 0 ? (
          <div className="mt-3 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] px-3 py-2.5 text-[13px] text-[var(--muted-foreground)]">
            <CircleSlash className="h-4 w-4 shrink-0" aria-hidden /> No tools match this search.
          </div>
        ) : (
          <div className="mt-3 divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[var(--radius)] border border-[var(--border-hairline)]">
            {visibleTools.map((tool) => (
              <div key={`${tool.server}:${tool.name}`} className="flex flex-col gap-1 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12px] font-medium text-[var(--foreground)]">{tool.name}</span>
                  <Badge variant="muted">{BUILTIN_SERVER_LABELS[tool.server]}</Badge>
                  <CopyButton text={tool.name} label={`Copy ${tool.name}`} />
                </div>
                <p className="text-[12px] leading-relaxed text-[var(--muted-foreground)]">{tool.usage}</p>
                <pre className="overflow-x-auto rounded-[var(--radius)] bg-[var(--surface-recessed)] px-2 py-1.5 font-mono text-[11px] text-[var(--foreground)]">
                  {tool.exampleArgs}
                </pre>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-0">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2.5">
          <span className="text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
            App Connect external integrations
          </span>
          {presets !== null ? <Badge variant="muted">{presets.length} presets</Badge> : null}
        </div>
        {loading && presets === null ? (
          <p className="px-4 py-3 text-[13px] text-[var(--muted-foreground)]">Loading presets…</p>
        ) : presets !== null && presets.length > 0 ? (
          presets.map((preset) => <PresetRow key={preset.id} preset={preset} />)
        ) : presets !== null ? (
          <p className="px-4 py-3 text-[13px] text-[var(--muted-foreground)]">No curated presets available.</p>
        ) : (
          <p className="px-4 py-3 text-[13px] text-[var(--muted-foreground)]">
            Preset catalog unavailable on this server (optional endpoint).
          </p>
        )}
        <p className="border-t border-[var(--border-hairline)] px-4 py-2 text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
          Preview only — add or connect integrations in Settings → Integrations.
        </p>
      </Card>

    </div>
  );
}
