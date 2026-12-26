import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import type { McpServerRecordExtended } from "../../lib/connectionsTypes.js";
import type { ThreadMcpOverrideRow } from "../../lib/phaseT9Types.js";
import {
  chipToolNames,
  countActiveOverrides,
  effectiveFilterForRow,
  toggleOverrideTool,
  type McpToolFilter,
} from "../../lib/threadMcpPolicy.js";
import { api } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const STATE_OPTIONS = [
  { value: "inherit", label: "Inherit" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

type OverrideState = "inherit" | "on" | "off";

function rowState(row: ThreadMcpOverrideRow | null | undefined): OverrideState {
  if (!row || row.enabled === null) return "inherit";
  return row.enabled ? "on" : "off";
}

function serverFilter(server: McpServerRecordExtended): McpToolFilter {
  return {
    allowedTools: server.allowedTools ?? null,
    deniedTools: server.deniedTools ?? [],
  };
}

/**
 * Phase T9.5 — per-thread MCP tool overrides panel.
 *
 * Rendered inside a Popover by `InfoTab` (row trigger) and `WorkspaceTopBar`
 * (badge trigger). Per server: an Inherit/On/Off `Select`, allow/deny tool
 * chips (reusing `toggleToolFilter` semantics from `mcpPresets.ts` via
 * `threadMcpPolicy.ts`), and a Reset-to-inherited action. Any edit writes a
 * thread-scoped override row; deleting the row restores inheritance.
 *
 * Honesty: the endpoint may not exist yet — GET degrades to a calm notice and
 * nothing is fabricated. Changes to a LIVE turn need a session restart; the
 * panel says so plainly.
 */
export function ThreadMcpOverridesPanel({
  threadId,
  projectId,
  onOverrideCountChange,
}: {
  threadId: string;
  projectId?: string | null;
  /** Reports the active-override count upward (topbar badge). */
  onOverrideCountChange?: (count: number) => void;
}) {
  const [servers, setServers] = useState<McpServerRecordExtended[] | null>(null);
  const [overrides, setOverrides] = useState<ThreadMcpOverrideRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [toolDrafts, setToolDrafts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [serversRes, overridesRes] = await Promise.all([
        api.listMcpServers(projectId ?? null),
        api.listThreadMcpOverrides(threadId),
      ]);
      setServers(Array.isArray(serversRes) ? serversRes : []);
      setOverrides(overridesRes.ok ? overridesRes.data : null);
      if (overridesRes.ok) {
        onOverrideCountChange?.(countActiveOverrides(overridesRes.data));
      } else {
        onOverrideCountChange?.(0);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setServers(null);
      setOverrides(null);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const rowFor = useCallback(
    (serverId: string): ThreadMcpOverrideRow | null =>
      overrides?.find((o) => o.serverId === serverId) ?? null,
    [overrides],
  );

  const putOverride = async (
    server: McpServerRecordExtended,
    patch: { enabled?: boolean | null; allowedTools?: string[] | null; deniedTools?: string[] },
  ) => {
    setBusyServerId(server.id);
    setError(null);
    try {
      await api.putThreadMcpOverride(threadId, server.id, patch);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyServerId(null);
    }
  };

  const resetOverride = async (server: McpServerRecordExtended) => {
    setBusyServerId(server.id);
    setError(null);
    try {
      await api.deleteThreadMcpOverride(threadId, server.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyServerId(null);
    }
  };

  const handleStateChange = (server: McpServerRecordExtended, next: OverrideState) => {
    const row = rowFor(server.id);
    if (next === "inherit") {
      if (row) void resetOverride(server);
      return;
    }
    const inherited = serverFilter(server);
    const current = effectiveFilterForRow(row, inherited);
    void putOverride(server, {
      enabled: next === "on",
      allowedTools: current.allowedTools,
      deniedTools: current.deniedTools,
    });
  };

  const handleToolToggle = (server: McpServerRecordExtended, toolName: string, enabled: boolean) => {
    const row = rowFor(server.id);
    const inherited = serverFilter(server);
    const current = effectiveFilterForRow(row, inherited);
    const result = toggleOverrideTool(current, toolName, enabled);
    void putOverride(server, {
      enabled: row?.enabled ?? null,
      allowedTools: result.allowedTools,
      deniedTools: result.deniedTools,
    });
  };

  const handleAddTool = (server: McpServerRecordExtended) => {
    const draft = (toolDrafts[server.id] ?? "").trim();
    if (!draft) return;
    setToolDrafts((cur) => ({ ...cur, [server.id]: "" }));
    handleToolToggle(server, draft, false); // adding via the chip input denies by default
  };

  const activeCount = useMemo(
    () => (overrides ? countActiveOverrides(overrides) : 0),
    [overrides],
  );

  if (loading) {
    return (
      <div className="flex items-center gap-2 p-3 text-xs text-[var(--muted-foreground)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        <span>Loading MCP overrides…</span>
      </div>
    );
  }

  if (error && servers === null) {
    return <div className="p-3 text-xs text-[var(--destructive-text)]">{error}</div>;
  }

  if (overrides === null) {
    return (
      <div className="space-y-2 p-3 text-xs text-[var(--subtle-foreground)]">
        <p>Not available on this server yet.</p>
        <p>Per-thread MCP tool overrides ship with a newer Noodlecup server.</p>
      </div>
    );
  }

  const serverList = servers ?? [];

  return (
    <div className="w-80 space-y-2.5 p-3">
      <div className="flex items-center gap-1.5">
        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
        <span className="text-xs font-medium text-[var(--foreground)]">Per-thread MCP overrides</span>
        {activeCount > 0 ? (
          <Badge variant="accent">
            {activeCount} active
          </Badge>
        ) : null}
      </div>
      <p className="text-[11px] text-[var(--muted-foreground)]">
        {activeCount === 0
          ? "This thread inherits the global/project MCP policy for every server."
          : "Overrides below apply to this thread only. Inherited policy still covers all other servers."}
      </p>

      {serverList.length === 0 ? (
        <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2 text-[11px] text-[var(--subtle-foreground)]">
          No MCP servers configured yet.
        </div>
      ) : (
        <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
          {serverList.map((server) => {
            const row = rowFor(server.id);
            const inherited = serverFilter(server);
            const effective = effectiveFilterForRow(row, inherited);
            const chips = chipToolNames(effective);
            const state = rowState(row);
            const isBusy = busyServerId === server.id;
            return (
              <div
                key={server.id}
                className="space-y-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2"
              >
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--foreground)]" title={server.name}>
                    {row?.serverName ?? server.name}
                  </span>
                  {state !== "inherit" ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void resetOverride(server)}
                      title="Reset to inherited policy"
                      aria-label={`Reset ${server.name} to inherited`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[10px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Reset</span>
                    </button>
                  ) : null}
                </div>
                <Select
                  value={state}
                  onValueChange={(v) => handleStateChange(server, v === "on" || v === "off" ? v : "inherit")}
                  items={toSelectItems(STATE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                >
                  <SelectTrigger aria-label={`${server.name} override state`} className="h-6 px-2 text-[11px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {chips.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {chips.map((chip) => (
                      <button
                        key={chip.name}
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToolToggle(server, chip.name, chip.denied)}
                        title={chip.denied ? `Allow tool "${chip.name}"` : `Deny tool "${chip.name}"`}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] transition disabled:opacity-40",
                          chip.denied
                            ? "border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] text-[var(--destructive-text)] hover:opacity-80"
                            : "border border-[var(--border-hairline)] bg-[var(--surface-selected)] text-[var(--file-accent)] hover:opacity-80",
                        )}
                      >
                        {chip.name}
                        <X className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10px] text-[var(--subtle-foreground)]">
                    {effective.allowedTools === null ? "Allow-all" : "Empty allowlist"} — no tool filters yet.
                  </div>
                )}
                <div className="flex items-center gap-1">
                  <Input
                    value={toolDrafts[server.id] ?? ""}
                    onChange={(e) => setToolDrafts((cur) => ({ ...cur, [server.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddTool(server);
                      }
                    }}
                    placeholder="deny tool…"
                    aria-label={`Add denied tool for ${server.name}`}
                    className="h-6 min-w-0 flex-1 px-1.5 font-mono text-[10px]"
                  />
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 px-1.5 text-[10px]"
                    disabled={isBusy || !(toolDrafts[server.id] ?? "").trim()}
                    onClick={() => handleAddTool(server)}
                  >
                    Deny
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {error ? (
        <div className="text-[11px] text-[var(--destructive-text)]">{error}</div>
      ) : null}

      <p className="border-t border-[var(--border-hairline)] pt-2 text-[10.5px] text-[var(--subtle-foreground)]">
        Restart the session to apply changes to a live turn.
      </p>
    </div>
  );
}