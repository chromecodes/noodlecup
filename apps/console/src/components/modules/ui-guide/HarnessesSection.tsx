import { KeyRound, Lock, ShieldCheck, Terminal } from "lucide-react";
import type { HarnessInfo } from "../../../api.js";
import type { ProfileRecord } from "@noodlecup/domain";
import {
  RUNTIME_ENV_VARS,
  formatHarnessStatusSummary,
  summarizeHarnessCapabilities,
  summarizeProfileStatuses,
} from "../../../lib/uiGuideHarness.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Card } from "../../ui/card.js";
import { useHarnessSnapshot } from "./useHarnessSnapshot.js";

/** True when the profile holds a SecretStore reference rather than a raw value. */
function isSecretBacked(profile: ProfileRecord): boolean {
  return profile.secretRef !== null && profile.secretRef !== undefined;
}

function HarnessCard({ harness, profiles }: { harness: HarnessInfo; profiles: readonly ProfileRecord[] }) {
  const counts = summarizeProfileStatuses(profiles, harness.harnessId);
  const capabilities = summarizeHarnessCapabilities(harness);

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProviderIcon harnessId={harness.harnessId} className="h-5 w-5" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-[var(--foreground)]">{harness.displayName}</h3>
            <p className="font-mono text-[11px] text-[var(--subtle-foreground)]">{harness.harnessId}</p>
          </div>
        </div>
        <Badge variant={counts.total === 0 ? "muted" : counts.error > 0 ? "warning" : "success"}>
          {formatHarnessStatusSummary(counts)}
        </Badge>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {capabilities.length > 0 ? (
          capabilities.map((capability) => (
            <Badge key={capability} variant="outline">
              {capability}
            </Badge>
          ))
        ) : (
          <span className="text-xs text-[var(--subtle-foreground)]">No capabilities reported</span>
        )}
        {harness.authMethods.map((method) => (
          <Badge key={method.id} variant="muted">
            <KeyRound className="h-3 w-3" aria-hidden /> {method.label}
          </Badge>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
        <Badge variant="success">ready {counts.ready}</Badge>
        <Badge variant={counts.needs_auth > 0 ? "warning" : "muted"}>needs auth {counts.needs_auth}</Badge>
        <Badge variant={counts.error > 0 ? "destructive" : "muted"}>error {counts.error}</Badge>
        {counts.other > 0 ? <Badge variant="outline">other {counts.other}</Badge> : null}
        {profiles.some((p) => p.harnessId === harness.harnessId && isSecretBacked(p)) ? (
          <Badge variant="outline">
            <Lock className="h-3 w-3" aria-hidden /> secret-backed
          </Badge>
        ) : null}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-[var(--subtle-foreground)]">
        Live counts from <span className="font-mono">api.profiles()</span> — emails, labels, and credentials are never
        shown here.
      </p>
    </Card>
  );
}

/** Harnesses & Runtime: live harness cards + env-var contract + internal bridge. */
export function HarnessesSection() {
  const { snapshot, loading, errors } = useHarnessSnapshot();
  const { harnesses, profiles } = snapshot;

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Harnesses &amp; Runtime</h2>
        <p className="max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          Live harness capabilities from <span className="font-mono">api.harnesses()</span> and honest profile status
          from <span className="font-mono">api.profiles()</span>. This page is part of the agent-facing manual — data
          only, never fabricated.
        </p>
      </div>

      {errors["harnesses"] ? (
        <Alert variant="destructive">Harness catalog unavailable: {errors["harnesses"]}</Alert>
      ) : null}
      {errors["profiles"] ? <Alert variant="destructive">Profiles unavailable: {errors["profiles"]}</Alert> : null}

      {loading && harnesses === null ? (
        <Card className="p-4 text-[13px] text-[var(--muted-foreground)]">Loading live harnesses…</Card>
      ) : harnesses !== null && harnesses.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {harnesses.map((harness) => (
            <HarnessCard key={harness.harnessId} harness={harness} profiles={profiles ?? []} />
          ))}
        </div>
      ) : harnesses !== null ? (
        <Alert>No harnesses reported by the server.</Alert>
      ) : null}

      <Card className="p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
          <Terminal className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden /> Runtime environment variables
        </h3>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          Names, purposes, and injection points only — values are never rendered anywhere in Noodlecup.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[11px] tracking-wide text-[var(--subtle-foreground)] uppercase">
                <th className="py-1.5 pr-3 font-medium">Variable</th>
                <th className="py-1.5 pr-3 font-medium">Purpose</th>
                <th className="py-1.5 font-medium">Injected by</th>
              </tr>
            </thead>
            <tbody>
              {RUNTIME_ENV_VARS.map((envVar) => (
                <tr key={envVar.name} className="border-b border-[var(--border-hairline)] align-top last:border-0">
                  <td className="py-2 pr-3 font-mono text-[12px] whitespace-nowrap text-[var(--foreground)]">
                    {envVar.name}
                    {envVar.isSecret ? (
                      <Badge variant="warning" className="ml-1.5 align-middle">
                        <ShieldCheck className="h-3 w-3" aria-hidden /> secret
                      </Badge>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 leading-relaxed text-[var(--muted-foreground)]">{envVar.purpose}</td>
                  <td className="py-2 leading-relaxed text-[var(--muted-foreground)]">{envVar.injectedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-4">
        <h3 className="text-sm font-semibold text-[var(--foreground)]">Loopback internal MCP bridge</h3>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--muted-foreground)]">
          Built-in stdio MCP shims (browser, devtools, orchestration) call{" "}
          <span className="font-mono">POST /internal/mcp/:server</span> on the running Noodlecup server, so every tool
          executes against the live server singletons — one process, zero duplicate wiring. The bridge accepts only
          loopback connections with a random per-boot bearer token held strictly in memory
          (<span className="font-mono">NOODLECUP_INTERNAL_MCP_TOKEN</span>, env-only), and it stays active even when{" "}
          <span className="font-mono">NOODLECUP_EXPOSE_MCP=0</span> — the opt-in flag only controls the external{" "}
          <span className="font-mono">/mcp</span> endpoint.
        </p>
      </Card>
    </div>
  );
}
