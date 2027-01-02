import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { Check, X } from "lucide-react";
import { api, type HarnessInfo } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import { Alert } from "../../ui/alert.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";
import { LoginFlowPanel } from "./LoginFlowPanel.js";
import { PtyLoginPanel } from "./PtyLoginPanel.js";

const STEP_COUNT = 5;

/** Titled step headers (blueprint §2.7, G13 — T3 V2 `WizardHeader` pattern). */
function stepMeta(step: number, authKind: "api_key" | "oauth_cli" | undefined): { title: string; description: string } {
  switch (step) {
    case 1:
      return { title: "Choose provider", description: "Pick the agent harness this account runs on." };
    case 2:
      return { title: "Choose sign-in method", description: "How this account authenticates to the provider." };
    case 3:
      return { title: "Name this account", description: "Shown in the picker and thread composer." };
    case 4:
      return authKind === "api_key"
        ? { title: "Connect", description: "Save the API key — it's stored in SecretStore only." }
        : { title: "Connect", description: "Sign in with the provider; discovery runs when the login exits." };
    default:
      return { title: "Result", description: "Test & discover outcome for this account." };
  }
}

/**
 * Add provider / account wizard (blueprint §2.7) — moved from
 * `components/AddAccountWizard.tsx` (its only importer was ProvidersSection).
 * Keeps the proven 5-step flow and all API behavior (create → secret/login →
 * discover → result); restructures the chrome with titled steps, a slim
 * token progress indicator, and a measured stable dialog height. Step 4's
 * login branch is rendered by the shared `LoginFlowPanel` — one
 * implementation (rule 4).
 */
export function AddAccountWizard({
  open,
  harnesses,
  initialHarnessId,
  onClose,
  onCreated,
  onDone,
}: {
  open: boolean;
  harnesses: HarnessInfo[];
  /** Preselects the harness when opened from a group's "Add account to …" row. */
  initialHarnessId?: string;
  onClose: () => void;
  /** Fires once with the new profile id (master-detail select seam, §2.9). */
  onCreated?: (profileId: string) => void;
  onDone: () => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [harnessId, setHarnessId] = useState(initialHarnessId ?? harnesses[0]?.harnessId ?? "pi");
  const harness = harnesses.find((h) => h.harnessId === harnessId) ?? harnesses[0];
  const [authId, setAuthId] = useState("");
  const authMethod = harness?.authMethods.find((m) => m.id === authId) ?? harness?.authMethods[0];
  const [name, setName] = useState("");
  const [envVarName, setEnvVarName] = useState("");
  const [secret, setSecret] = useState("");
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [loginResetKey, setLoginResetKey] = useState(0);
  const [result, setResult] = useState<ProfileDiscovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAuthId("");
    setEnvVarName("");
  }, [harnessId]);

  // Honor a deep-linked harness each time the wizard opens.
  useEffect(() => {
    if (open && initialHarnessId) setHarnessId(initialHarnessId);
  }, [open, initialHarnessId]);

  // Reset wizard state cleanly whenever closed.
  useEffect(() => {
    if (!open) {
      setStep(1);
      setName("");
      setSecret("");
      setCreatedId(null);
      setLoginResetKey(0);
      setResult(null);
      setError(null);
    }
  }, [open]);

  // Stable dialog height across steps (blueprint §5 P1-4 — T3 V2's
  // `holdHeight`): measure each step's body and keep the tallest as a
  // token-safe min-height floor so the dialog never jumps between steps.
  const stepBodyRef = useRef<HTMLDivElement | null>(null);
  const [minBodyHeight, setMinBodyHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = stepBodyRef.current;
    if (!el) return;
    const height = el.scrollHeight;
    setMinBodyHeight((cur) => (cur === undefined || height > cur ? height : cur));
  }, [step, open]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const createProfile = async (): Promise<string> => {
    if (createdId) return createdId;
    const kind = authMethod?.kind === "api_key" ? "api_key" : "oauth_cli";
    const prof = await api.createProfile({
      harnessId: harnessId as ProfileRecord["harnessId"],
      name: name.trim(),
      authMethod: kind,
      ...(kind === "api_key" ? { envVarName: envVarName || authMethod?.envVarOptions?.[0] } : {}),
    });
    setCreatedId(prof.id);
    onCreated?.(prof.id);
    return prof.id;
  };

  const discoverProfile = async (id: string) => {
    const d = await api.discover(id);
    setResult(d);
    setStep(5);
  };

  const meta = stepMeta(step, authMethod?.kind as "api_key" | "oauth_cli" | undefined);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title="Add provider" onClose={onClose}>
        {/* Slim token progress indicator — position stays honest (G13). */}
        <div className="mb-1 flex items-center gap-1" aria-hidden="true">
          {Array.from({ length: STEP_COUNT }, (_, i) => i + 1).map((s) => (
            <span
              key={s}
              className={cn(
                "h-1 flex-1 rounded-full transition-colors",
                s < step ? "bg-[var(--primary)] opacity-50" : s === step ? "bg-[var(--primary)]" : "bg-[var(--border)]",
              )}
            />
          ))}
        </div>
        <div className="mb-3 text-[11px] text-[var(--subtle-foreground)]">
          Step {step} of {STEP_COUNT}
        </div>

        <div className="mb-3">
          <div className="text-sm font-medium text-[var(--foreground)]">{meta.title}</div>
          <div className="text-xs text-[var(--muted-foreground)]">{meta.description}</div>
        </div>

        {error ? <Alert variant="destructive" className="mb-3">{error}</Alert> : null}

        <div
          ref={stepBodyRef}
          style={minBodyHeight !== undefined ? { minHeight: minBodyHeight } : undefined}
        >
          {step === 1 ? (
            <div className="space-y-2">
              {harnesses.map((h) => (
                <label
                  key={h.harnessId}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition",
                    harnessId === h.harnessId
                      ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]"
                      : "border-[var(--border-hairline)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  <input type="radio" name="harness" checked={harnessId === h.harnessId} onChange={() => setHarnessId(h.harnessId)} />
                  <span className="text-sm">{h.displayName}</span>
                </label>
              ))}
              <Button variant="default" size="md" className="mt-2" disabled={!harness} onClick={() => setStep(2)}>
                Continue
              </Button>
            </div>
          ) : null}

          {step === 2 && harness ? (
            <div className="space-y-2">
              {harness.authMethods.map((m) => (
                <label
                  key={m.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition",
                    (authMethod?.id ?? "") === m.id
                      ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]"
                      : "border-[var(--border-hairline)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  <input type="radio" name="auth" checked={(authMethod?.id ?? "") === m.id} onChange={() => setAuthId(m.id)} />
                  <span className="text-sm">{m.label}</span>
                </label>
              ))}
              <div className="flex gap-2 pt-2">
                <Button variant="secondary" size="md" onClick={() => setStep(1)}>
                  Back
                </Button>
                <Button variant="default" size="md" onClick={() => setStep(3)}>
                  Continue
                </Button>
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="space-y-2">
              <Input
                className="w-full"
                placeholder="e.g. pi-work, agy-personal"
                aria-label="Account name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <p className="text-[11px] text-[var(--subtle-foreground)]">Shown in the picker and thread composer.</p>
              <div className="flex gap-2 pt-2">
                <Button variant="secondary" size="md" onClick={() => setStep(2)}>
                  Back
                </Button>
                <Button variant="default" size="md" disabled={!name.trim()} onClick={() => setStep(4)}>
                  Continue
                </Button>
              </div>
            </div>
          ) : null}

          {step === 4 && authMethod ? (
            <div className="space-y-3">
              {authMethod.kind === "api_key" ? (
                <>
                  <Select
                    value={envVarName}
                    onValueChange={(value) => setEnvVarName(value ?? "")}
                    items={toSelectItems([
                      { value: "", label: "Environment variable for this key…" },
                      ...(authMethod.envVarOptions ?? []).map((v) => ({ value: v, label: v })),
                    ])}
                  >
                    <SelectTrigger aria-label="Env var" className="w-full py-2 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(authMethod.envVarOptions ?? []).map((v) => (
                        <SelectItem key={v} value={v}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    type="password"
                    className="w-full"
                    placeholder="API key (stored in SecretStore only)"
                    aria-label="API key"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    autoComplete="off"
                  />
                  <div className="flex gap-2">
                    <Button variant="secondary" size="md" onClick={() => setStep(3)}>
                      Back
                    </Button>
                    <Button
                      variant="default"
                      size="md"
                      disabled={busy || !secret.trim()}
                      onClick={() =>
                        void run(async () => {
                          const id = await createProfile();
                          await api.setSecret(id, secret.trim());
                          setSecret("");
                          await discoverProfile(id);
                        })
                      }
                    >
                      Save key &amp; Test &amp; Discover
                    </Button>
                  </div>
                </>
              ) : authMethod.interactivePty === true ? (
                <PtyLoginPanel
                  key={`${createdId ?? "pending"}:${loginResetKey}`}
                  startLoginPty={async () => {
                    const id = await createProfile();
                    const { termId } = await api.startLoginPty(id);
                    return { profileId: id, termId };
                  }}
                  onFinished={(info) => {
                    if (info.exitCode !== 0) return;
                    if (info.discovery) {
                      setResult(info.discovery);
                      setStep(5);
                    } else if (info.error) {
                      setError(info.error);
                    }
                  }}
                />
              ) : (
                <LoginFlowPanel
                  key={`${createdId ?? "pending"}:${loginResetKey}`}
                  startLogin={async (noBrowser) => {
                    const id = await createProfile();
                    const { loginId } = await api.startLogin(id, noBrowser);
                    return { profileId: id, loginId };
                  }}
                  supportsNoBrowser={authMethod.supportsNoBrowser}
                  onFinished={(info) => {
                    if (info.exitCode !== 0) return;
                    if (info.discovery) {
                      setResult(info.discovery);
                      setStep(5);
                    } else if (info.error) {
                      setError(info.error);
                    }
                  }}
                />
              )}
            </div>
          ) : null}

          {step === 5 && result ? (
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-1.5">
                Authenticated:{" "}
                {result.authenticated ? (
                  <span className="inline-flex items-center gap-1 text-[var(--success)]">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    yes
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[var(--destructive-text)]">
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    no
                  </span>
                )}
              </div>
              {result.accountLabel ? <div>Account: {result.accountLabel}</div> : null}
              {result.planLabel ? <div>Plan: {result.planLabel}</div> : null}
              <div className="text-[var(--muted-foreground)]">
                Models: {result.models.length ? result.models.map((m) => m.id).join(", ") : "(none discovered)"}
              </div>
              <div className="text-[var(--muted-foreground)]">
                Quota:{" "}
                {result.quota
                  ? `${result.quota.usedPct}% used${result.quota.summary ? ` — ${result.quota.summary}` : ""}`
                  : "not exposed by this harness"}
              </div>
              {result.error ? <Alert variant="destructive">{result.error}</Alert> : null}
              <div className="flex gap-2 pt-2">
                {!result.authenticated && authMethod?.kind !== "api_key" ? (
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => {
                      setResult(null);
                      setLoginResetKey((k) => k + 1);
                      setStep(4);
                    }}
                  >
                    Retry sign-in
                  </Button>
                ) : null}
                <Button variant="default" size="md" onClick={() => { void onDone(); }}>
                  Done
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}