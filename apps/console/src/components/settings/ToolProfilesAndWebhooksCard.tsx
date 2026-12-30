import { useState } from "react";
import { Plus, Trash2, Webhook } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { Switch } from "../ui/switch.js";
import { SettingsGroup, SettingsRow } from "./SettingsPrimitives.js";

/**
 * Tool Profiles & Webhooks settings card
 * (webhooks-tool-profiles-and-ui-debug blueprint §5). Fully standalone and
 * props-injected — zero `api.ts` coupling, mountable anywhere. Mirrors the
 * server module shapes (`tool-profiles.ts` / `webhook-routes.ts`) as local
 * view types; the parent adapter owns all fetching/mutation.
 *
 * Honesty: counts are real lengths, tokens render with the `~` prefix as
 * estimates, secrets are never displayed (only `hasSecret` state + rotate).
 * Destructive actions use the two-step Dialog confirm — no `window.confirm`.
 */

// ---------------------------------------------------------------------------
// Props-injected view types (mirror the server's HTTP views — never secrets)
// ---------------------------------------------------------------------------

export type WebhookProviderView = "generic" | "github" | "sentry";

export interface WebhookSourceRowView {
  id: string;
  name: string;
  provider: WebhookProviderView;
  enabled: boolean;
  /** Event allowlist; empty array means "all events". */
  events: string[];
  /** Secret existence only — secret values are never surfaced. */
  hasSecret: boolean;
}

export interface ToolProfileSummaryView {
  id: string;
  label: string;
  description: string;
  /** Tools enabled under this profile. */
  count: number;
  /** Tools in the full baseline. */
  total: number;
  /** Honest approximate prompt tokens for enabled tool schemas. */
  estTokens: number;
  fullEstTokens: number;
  reductionPct: number;
}

export interface ToolProfileOverridesView {
  include: string[];
  exclude: string[];
}

export interface CreateWebhookSourceInput {
  name: string;
  provider: WebhookProviderView;
  secret: string;
  events: string[];
}

export interface ToolProfilesAndWebhooksCardProps {
  // --- Tool profiles ---
  profiles: readonly ToolProfileSummaryView[];
  activeProfile: string;
  onProfileChange: (profileId: string) => void;
  overrides: ToolProfileOverridesView;
  onOverridesChange: (next: ToolProfileOverridesView) => void;
  // --- Webhook sources (CRUD handlers owned by the parent) ---
  sources: readonly WebhookSourceRowView[];
  ingestBaseUrl: string;
  onCreateSource: (input: CreateWebhookSourceInput) => Promise<void> | void;
  onUpdateSource: (
    id: string,
    patch: Partial<Pick<WebhookSourceRowView, "name" | "provider" | "enabled" | "events">> & { rotateSecret?: string },
  ) => Promise<void> | void;
  onDeleteSource: (id: string) => Promise<void> | void;
  className?: string;
}

const PROVIDER_OPTIONS = toSelectItems<WebhookProviderView>([
  { value: "generic", label: "Generic (HMAC-SHA256)" },
  { value: "github", label: "GitHub (x-hub-signature-256)" },
  { value: "sentry", label: "Sentry (sentry-hook-signature)" },
]);

/** Honest token estimate formatting — the `~` prefix is mandatory. */
function formatTokens(tokens: number): string {
  return `~${tokens.toLocaleString("en-US")}`;
}

function ingestUrl(baseUrl: string, sourceId: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return `${trimmed}/api/webhooks/ingest/${encodeURIComponent(sourceId)}`;
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export function ToolProfilesAndWebhooksCard({
  profiles,
  activeProfile,
  onProfileChange,
  overrides,
  onOverridesChange,
  sources,
  ingestBaseUrl,
  onCreateSource,
  onUpdateSource,
  onDeleteSource,
  className,
}: ToolProfilesAndWebhooksCardProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingName, setDeletingName] = useState("");
  const [confirmText, setConfirmText] = useState("");

  const active = profiles.find((p) => p.id === activeProfile) ?? null;
  const editing = editingId !== null ? (sources.find((s) => s.id === editingId) ?? null) : null;
  const deleting = deletingId !== null ? (sources.find((s) => s.id === deletingId) ?? null) : null;
  const confirmMatches = confirmText.trim() === (deleting?.name ?? "\u0000-not-a-name");

  return (
    <div className={cn("flex flex-col gap-4", className)} data-testid="tool-profiles-and-webhooks-card">
      {/* ------------------------------ Tool profiles ------------------------------ */}
      <SettingsGroup
        title="MCP tool context budget"
        description="Pick how many built-in MCP tool schemas each thread carries in its prompt. Counts and token figures are live estimates."
      >
        <SettingsRow
          title="Active profile"
          description={active?.description ?? "Unknown profile."}
          htmlFor="tool-profile-select"
          meta={
            active !== null ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <Badge variant="muted">
                  {active.count} / {active.total} tools
                </Badge>
                <Badge variant="outline">{formatTokens(active.estTokens)} tokens</Badge>
                {active.reductionPct > 0 ? (
                  <Badge variant="outline">−{active.reductionPct}% vs full ({formatTokens(active.fullEstTokens)})</Badge>
                ) : null}
              </span>
            ) : null
          }
          actions={
            <div className="w-56">
              <Select value={activeProfile} onValueChange={(value) => onProfileChange(String(value))}>
                <SelectTrigger id="tool-profile-select" aria-label="Active tool profile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {profiles.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          }
        />
        <SettingsRow
          title="Profile comparison"
          description="Estimated prompt footprint per profile against this server's full catalog."
        >
          <div className="w-full px-4 pb-3">
            <div className="flex flex-col gap-1.5">
              {profiles.map((p) => (
                <div key={p.id} className="flex items-center gap-2 text-xs">
                  <span className="w-28 shrink-0 truncate text-[var(--muted-foreground)]">{p.label}</span>
                  <div
                    aria-hidden
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-recessed)]"
                  >
                    <div
                      className="h-full rounded-full bg-[var(--primary)]"
                      style={{ width: `${p.fullEstTokens > 0 ? Math.round((p.estTokens / p.fullEstTokens) * 100) : 0}%` }}
                    />
                  </div>
                  <span className="w-40 shrink-0 text-right tabular-nums text-[var(--subtle-foreground)]">
                    {p.count} tools · {formatTokens(p.estTokens)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </SettingsRow>
        <SettingsRow
          title="Include / exclude overrides"
          description="Comma-separated tool names applied on top of the profile (exclude always wins)."
        >
          <div className="flex w-full flex-col gap-2 px-4 pb-3.5 sm:flex-row">
            <Input
              aria-label="Force-include tool names"
              placeholder="force-include: docker_status, k8s_pods"
              value={overrides.include.join(", ")}
              onChange={(e) =>
                onOverridesChange({
                  ...overrides,
                  include: splitNames(e.target.value),
                })
              }
            />
            <Input
              aria-label="Force-exclude tool names"
              placeholder="force-exclude: web_search"
              value={overrides.exclude.join(", ")}
              onChange={(e) =>
                onOverridesChange({
                  ...overrides,
                  exclude: splitNames(e.target.value),
                })
              }
            />
          </div>
        </SettingsRow>
      </SettingsGroup>

      {/* ----------------------------- Webhook sources ----------------------------- */}
      <SettingsGroup
        title="Event webhooks"
        description="Inbound HMAC-verified webhook sources. Signatures are verified over exact raw bytes; secrets are stored hashed-away in the SecretStore and never displayed."
        actions={
          <Button variant="secondary" className="h-7 gap-1.5 text-xs" onClick={() => setCreateOpen(true)}>
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Add source
          </Button>
        }
      >
        {sources.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-6 text-xs text-[var(--muted-foreground)]">
            <Webhook className="h-4 w-4 shrink-0" aria-hidden />
            No webhook sources yet. Add one to start receiving verified events.
          </div>
        ) : (
          sources.map((source) => (
            <SettingsRow
              key={source.id}
              title={source.name}
              description={ingestUrl(ingestBaseUrl, source.id)}
              meta={
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="muted">{source.provider}</Badge>
                  <Badge variant={source.hasSecret ? "outline" : "destructive"}>
                    {source.hasSecret ? "secret configured" : "no secret"}
                  </Badge>
                  <Badge variant="outline">
                    {source.events.length === 0 ? "all events" : `${source.events.length} events`}
                  </Badge>
                </span>
              }
              actions={
                <>
                  <Switch
                    checked={source.enabled}
                    ariaLabel={`Enable webhook source ${source.name}`}
                    onCheckedChange={(next) => void onUpdateSource(source.id, { enabled: next })}
                  />
                  <CopyButton text={ingestUrl(ingestBaseUrl, source.id)} label="Copy ingest URL" />
                  <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => setEditingId(source.id)}>
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs text-[var(--destructive-text)]"
                    onClick={() => {
                      setDeletingId(source.id);
                      setDeletingName(source.name);
                      setConfirmText("");
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    Delete
                  </Button>
                </>
              }
            />
          ))
        )}
      </SettingsGroup>

      {/* ------------------------------- Create dialog ------------------------------ */}
      <CreateSourceDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={async (input) => {
          await onCreateSource(input);
          setCreateOpen(false);
        }}
      />

      {/* -------------------------------- Edit dialog ------------------------------- */}
      {editing !== null ? (
        <EditSourceDialog
          source={editing}
          onClose={() => setEditingId(null)}
          onSave={async (patch) => {
            await onUpdateSource(editing.id, patch);
            setEditingId(null);
          }}
        />
      ) : null}

      {/* ------------------------- Two-step delete confirm ------------------------- */}
      <Dialog open={deleting !== null} onOpenChange={(open) => { if (!open) { setDeletingId(null); setConfirmText(""); } }}>
        <DialogContent title="Delete webhook source" onClose={() => { setDeletingId(null); setConfirmText(""); }}>
          <p className="mb-1 text-sm text-[var(--foreground)]">
            Delete <span className="font-medium">{deletingName}</span>? Its stored secret is removed too. This cannot be
            undone.
          </p>
          <p className="mb-3 text-xs text-[var(--muted-foreground)]">
            Type the source name (<span className="font-mono">{deletingName}</span>) to confirm.
          </p>
          <Input
            aria-label="Confirm source name"
            placeholder={deletingName}
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            className="mb-3"
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setDeletingId(null);
                setConfirmText("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!confirmMatches}
              onClick={() => {
                if (deletingId === null) return;
                void Promise.resolve(onDeleteSource(deletingId)).then(() => {
                  setDeletingId(null);
                  setConfirmText("");
                });
              }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Delete source
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function splitNames(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

// ---------------------------------------------------------------------------
// Create dialog
// ---------------------------------------------------------------------------

function CreateSourceDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (input: CreateWebhookSourceInput) => Promise<void> | void;
}) {
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<WebhookProviderView>("generic");
  const [secret, setSecret] = useState("");
  const [events, setEvents] = useState("");
  const valid = name.trim().length > 0 && secret.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add webhook source" onClose={() => onOpenChange(false)}>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Name
            <Input value={name} placeholder="deploys" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Provider
            <Select value={provider} onValueChange={(value) => setProvider(String(value) as WebhookProviderView)}>
              <SelectTrigger aria-label="Webhook provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>{/* items map drives labels */}
                {Object.entries(PROVIDER_OPTIONS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Signing secret
            <Input
              type="password"
              autoComplete="off"
              value={secret}
              placeholder="Shared HMAC secret (stored in the SecretStore)"
              onChange={(e) => setSecret(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Event allowlist (comma-separated, empty = all events)
            <Input
              value={events}
              placeholder="deployment.created, issue.opened"
              onChange={(e) => setEvents(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              disabled={!valid}
              onClick={() => {
                void onCreate({ name: name.trim(), provider, secret, events: splitNames(events) });
                setName("");
                setSecret("");
                setEvents("");
              }}
            >
              Create source
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Edit dialog (rename / provider / events / rotate secret)
// ---------------------------------------------------------------------------

function EditSourceDialog({
  source,
  onClose,
  onSave,
}: {
  source: WebhookSourceRowView;
  onClose: () => void;
  onSave: (
    patch: Partial<Pick<WebhookSourceRowView, "name" | "provider" | "events">> & { rotateSecret?: string },
  ) => Promise<void> | void;
}) {
  const [name, setName] = useState(source.name);
  const [provider, setProvider] = useState<WebhookProviderView>(source.provider);
  const [events, setEvents] = useState(source.events.join(", "));
  const [rotateSecret, setRotateSecret] = useState("");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent title={`Edit ${source.name}`} onClose={onClose}>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Provider
            <Select value={provider} onValueChange={(value) => setProvider(String(value) as WebhookProviderView)}>
              <SelectTrigger aria-label="Webhook provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PROVIDER_OPTIONS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Event allowlist (empty = all events)
            <Input value={events} onChange={(e) => setEvents(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted-foreground)]">
            Rotate secret {source.hasSecret ? "(leave empty to keep the current one)" : "(required — none configured)"}
            <Input
              type="password"
              autoComplete="off"
              value={rotateSecret}
              placeholder="New shared HMAC secret"
              onChange={(e) => setRotateSecret(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={name.trim().length === 0 || (!source.hasSecret && rotateSecret.length === 0)}
              onClick={() => {
                void onSave({
                  name: name.trim(),
                  provider,
                  events: splitNames(events),
                  ...(rotateSecret.length > 0 ? { rotateSecret } : {}),
                });
              }}
            >
              Save changes
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
