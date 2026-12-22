import { useEffect, useState } from "react";
import type { ProfileRecord } from "@noodlecup/domain";
import { AlertTriangle, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api, ApiError, parseQuota, type HarnessInfo } from "../../api.js";
import { AddAccountWizard } from "../AddAccountWizard.js";
import { ProviderIcon } from "../ProviderIcon.js";
import { StatusDot } from "../StatusDot.js";
import { Alert } from "../ui/alert.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";

const ENV_VAR_OPTIONS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "NVIDIA_API_KEY"];

/** Compact editor for an api_key profile's env var (where its key is read from). */
function EnvVarEditor({ profile, onChanged }: { profile: ProfileRecord; onChanged: () => Promise<void> }) {
  if (profile.authMethod !== "api_key") return null;
  const current = profile.envVarName ?? "";
  const options = [
    { value: "", label: "Env var…" },
    ...ENV_VAR_OPTIONS.map((v) => ({ value: v, label: v })),
    ...(current && !ENV_VAR_OPTIONS.includes(current) ? [{ value: current, label: current }] : []),
  ];
  return (
    <Select
      value={current}
      onValueChange={(value) => {
        void api.patchProfile(profile.id, { envVarName: value || null })
          .then(() => api.discover(profile.id)) // refresh discovery immediately
          .catch(() => undefined)
          .then(onChanged);
      }}
      items={toSelectItems(options)}
    >
      <SelectTrigger aria-label={`API key env var for ${profile.name}`} title="Env var this profile's API key is read from" className="max-w-[170px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.slice(1).map((o) => (
          <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DefaultModelEditor({ profile, onChanged }: { profile: ProfileRecord; onChanged: () => Promise<void> }) {
  const [models, setModels] = useState<Array<{ id: string; label: string }>>([]);

  useEffect(() => {
    void api.discover(profile.id).then((d) => setModels(d.models)).catch(() => {});
  }, [profile.id]);

  const options = [
    { value: "", label: "Default model…" },
    ...models.map((m) => ({ value: m.id, label: m.label })),
    ...(profile.defaultModel && !models.some((m) => m.id === profile.defaultModel)
      ? [{ value: profile.defaultModel, label: profile.defaultModel }]
      : []),
  ];
  return (
    <Select
      value={profile.defaultModel ?? ""}
      onValueChange={(value) => { void api.patchProfile(profile.id, { defaultModel: value || null }).then(onChanged); }}
      items={toSelectItems(options)}
    >
      <SelectTrigger aria-label={`Default model for ${profile.name}`} className="max-w-[180px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.slice(1).map((o) => (
          <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Provider profiles & account management — extracted verbatim from the old
 * single-scroll `ProvidersView` so the Settings page reuses the exact same
 * logic (zero duplication): harness summary, Add Account wizard, profile
 * cards with refresh / re-auth / env-var / default-model / delete (409
 * cascade confirm), and quota summaries via the shared `parseQuota`.
 */
export function ProvidersSection({
  harnesses,
  profiles,
  notice,
  onDismissNotice,
  onChanged,
}: {
  harnesses: HarnessInfo[];
  profiles: ProfileRecord[];
  notice?: string | null;
  onDismissNotice?: () => void;
  onChanged: () => Promise<void>;
}) {
  const [wizard, setWizard] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
      await onChanged();
    } catch (e: unknown) {
      setMsg(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = (profile: ProfileRecord) =>
    void act("delete", async () => {
      try {
        await api.deleteProfile(profile.id);
      } catch (e: unknown) {
        if (e instanceof ApiError && e.status === 409) {
          const count = typeof e.json?.threadCount === "number" ? e.json.threadCount : 0;
          const confirmed = window.confirm(
            `Profile "${profile.name}" is used by ${count || "one or more"} thread(s).\n\nDelete this profile AND its thread history?`,
          );
          if (confirmed) await api.deleteProfile(profile.id, true);
          return;
        }
        throw e;
      }
    });

  return (
    <div>
      {notice ? (
        <Alert variant="warning" className="mb-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{notice}</span>
          {onDismissNotice ? <button type="button" className="cursor-pointer text-xs underline" onClick={onDismissNotice}>dismiss</button> : null}
        </Alert>
      ) : null}

      {msg ? (
        <Alert variant="destructive" className="mb-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{msg}</span>
        </Alert>
      ) : null}

      <div className="mb-5 grid gap-3 md:grid-cols-3">
        {harnesses.map((h) => (
          <Card key={h.harnessId} className="p-4">
            <div className="font-medium text-[var(--foreground)]">{h.displayName}</div>
            <div className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              {profiles.filter((p) => p.harnessId === h.harnessId).length} profile(s) · {h.authMethods.map((m) => m.label).join(", ")}
            </div>
          </Card>
        ))}
      </div>

      <Button variant="default" size="lg" className="mb-4" onClick={() => setWizard(true)}>
        <Plus className="h-4 w-4" />
        <span>Add Account / Key</span>
      </Button>

      <div className="space-y-2.5">
        {profiles.map((p) => {
          const q = parseQuota(p);
          return (
            <Card key={p.id} className="flex flex-wrap items-center gap-3 p-3.5">
              <StatusDot status={p.status === "ready" ? "idle" : p.status === "error" ? "error" : "running"} />
              <div className="min-w-[180px] flex-1">
                <div className="flex items-center gap-1.5 text-sm font-medium text-[var(--foreground)]">
                  <ProviderIcon harnessId={p.harnessId} className="h-4 w-4 text-[var(--muted-foreground)]" />
                  <span>
                    {p.name} <span className="text-xs font-normal text-[var(--subtle-foreground)]">({p.harnessId} · {p.authMethod})</span>
                  </span>
                </div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  {[p.authMethod === "api_key" && p.envVarName ? `api_key · ${p.envVarName}` : null, p.accountLabel, p.planLabel, q ? `quota ${q.usedPct}% used` : null, p.defaultModel ? `model: ${p.defaultModel}` : null, `status: ${p.status}`]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                {q?.summary ? <div className="mt-0.5 text-[11px] text-[var(--subtle-foreground)]">{q.summary}</div> : null}
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy !== null}
                onClick={() => void act("refresh", async () => {
                  const d = await api.discover(p.id);
                  if (d.error) setMsg(`${p.name}: ${d.error}`);
                })}
              >
                <RefreshCw className="h-3 w-3" />Refresh
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy !== null}
                onClick={() => void act("reauth", async () => {
                  const { loginId } = await api.startLogin(p.id, true);
                  setMsg(`Login started (${loginId}). Use “+ Add Account / Key” OAuth flow to view the sign-in URL inline.`);
                })}
              >
                Re-auth
              </Button>
              <EnvVarEditor profile={p} onChanged={onChanged} />
              <DefaultModelEditor profile={p} onChanged={onChanged} />
              <Button variant="destructive" size="sm" disabled={busy !== null} onClick={() => handleDelete(p)}>
                <Trash2 className="h-3 w-3" />Delete
              </Button>
            </Card>
          );
        })}
        {profiles.length === 0 ? <div className="text-sm text-[var(--subtle-foreground)]">No profiles yet.</div> : null}
      </div>

      <AddAccountWizard
        open={wizard}
        harnesses={harnesses}
        onClose={() => setWizard(false)}
        onDone={async () => {
          setWizard(false);
          await onChanged();
        }}
      />
    </div>
  );
}
