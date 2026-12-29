import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Globe, Loader2, Terminal } from "lucide-react";
import { IntegrationIcon } from "../IntegrationIcon.js";
import { api } from "../../api.js";
import type { McpPresetRecord } from "../../lib/connectionsTypes.js";
import {
  filterPresetsByCategory,
  PRESET_CATEGORY_FILTERS,
  type PresetCategoryFilter,
} from "../../lib/mcpPresets.js";
import { describePresetAuth } from "../../lib/mcpOauthUi.js";
import { cn } from "../../lib/cn.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";

export interface McpPresetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Prefill the Add Server form with the chosen preset. */
  onPick: (preset: McpPresetRecord) => void;
}

/**
 * Settings → Tools: curated MCP preset browser (Phase T4–T7 blueprint §4.5 +
 * T9 D5 category filter chips). Clicking a preset prefills the Add Server
 * form. A missing Track A endpoint degrades to a calm honest notice.
 */
export function McpPresetDialog({ open, onOpenChange, onPick }: McpPresetDialogProps) {
  const [presets, setPresets] = useState<McpPresetRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState<PresetCategoryFilter>("all");

  const visiblePresets = useMemo(
    () => (presets ? filterPresetsByCategory(presets, category) : []),
    [presets, category],
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    api
      .listMcpPresets()
      .then((res) => {
        if (!cancelled) setPresets(res.ok ? res.data : null);
      })
      .catch(() => {
        if (!cancelled) setPresets(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Browse MCP presets" className="max-w-2xl">
        <DialogDescription className="mb-3">
          Curated server templates. Picking one prefills the Add Server form — secret values are still
          entered by you, write-only.
        </DialogDescription>

        {loading ? (
          <div className="flex items-center gap-2 p-4 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading presets…</span>
          </div>
        ) : presets === null ? (
          <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
            Not available on this server yet — the preset registry ships with a newer Noodlecup server.
          </Card>
        ) : presets.length === 0 ? (
          <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">No presets available.</Card>
        ) : (
          <>
            {/* Phase T9 D5: category filter chips */}
            <div className="mb-3 flex flex-wrap items-center gap-1" role="group" aria-label="Filter presets by category">
              {PRESET_CATEGORY_FILTERS.map((filter) => {
                const count = filterPresetsByCategory(presets, filter.id).length;
                const active = category === filter.id;
                return (
                  <button
                    key={filter.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCategory(filter.id)}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      active
                        ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--primary)]"
                        : "border-[var(--border-hairline)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                    )}
                  >
                    {filter.label}
                    <span className="ml-1 text-[10px] opacity-70">{count}</span>
                  </button>
                );
              })}
            </div>
            {visiblePresets.length === 0 ? (
              <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
                No presets in this category yet.
              </Card>
            ) : (
          <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
            {visiblePresets.map((preset) => {
              const TransportIcon = preset.transport === "http" ? Globe : Terminal;
              const authMeta = describePresetAuth(preset);
              return (
                <Card key={preset.id} className="p-3 transition hover:bg-[var(--state-hover)]">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <IntegrationIcon id={preset.id} name={preset.name} size="sm" />
                        <span className="text-sm font-medium text-[var(--foreground)]">{preset.name}</span>
                        <Badge variant={authMeta.variant}>{authMeta.label}</Badge>
                        <Badge variant="outline" className="font-mono">
                          <TransportIcon className="h-3 w-3" aria-hidden="true" />
                          <span>{preset.transport}</span>
                        </Badge>
                        <Badge variant="muted">{preset.category}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-[var(--muted-foreground)]">{preset.description}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {preset.envNames.map((key) => (
                          <Badge key={key} variant="muted" className="font-mono" title="Secret env key (value entered at save time)">
                            {key}
                          </Badge>
                        ))}
                        {preset.headerNames.map((key) => (
                          <Badge key={key} variant="muted" className="font-mono" title="HTTP header key (value entered at save time)">
                            {key}
                          </Badge>
                        ))}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                        {preset.transport === "stdio"
                          ? [preset.command, ...preset.args].filter(Boolean).join(" ")
                          : preset.url}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          onPick(preset);
                          onOpenChange(false);
                        }}
                      >
                        <span>Use preset</span>
                      </Button>
                      {preset.docsUrl ? (
                        <a
                          href={preset.docsUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                        >
                          <span>Docs</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
