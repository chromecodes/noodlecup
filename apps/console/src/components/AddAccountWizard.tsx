import { useEffect, useRef, useState } from "react";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { Check, X } from "lucide-react";
import { api, wsUrl, type HarnessInfo } from "../api.js";
import { cn } from "../lib/cn.js";
import { Alert } from "./ui/alert.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent } from "./ui/dialog.js";
import { Input } from "./ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "./ui/select.js";

export function AddAccountWizard({
  open,
  harnesses,
  onClose,
  onDone,
}: {
  open: boolean;
  harnesses: HarnessInfo[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [harnessId, setHarnessId] = useState(harnesses[0]?.harnessId ?? "pi");
  const harness = harnesses.find((h) => h.harnessId === harnessId) ?? harnesses[0];
  const [authId, setAuthId] = useState("");
  const authMethod = harness?.authMethods.find((m) => m.id === authId) ?? harness?.authMethods[0];
  const [name, setName] = useState("");
  const [envVarName, setEnvVarName] = useState("");
  const [secret, setSecret] = useState("");
  const [noBrowser, setNoBrowser] = useState(true);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [loginExit, setLoginExit] = useState<number | null>(null);
  const [loginLog, setLoginLog] = useState<string[]>([]);
  const [authCode, setAuthCode] = useState("");
  const [result, setResult] = useState<ProfileDiscovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    setAuthId("");
    setEnvVarName("");
  }, [harnessId]);

  // Reset wizard state cleanly whenever closed.
  useEffect(() => {
    if (!open) {
      try { wsRef.current?.close(); } catch { /* noop */ }
      wsRef.current = null;
      setStep(1);
      setName("");
      setSecret("");
      setCreatedId(null);
      setLoginId(null);
      setLoginExit(null);
      setLoginLog([]);
      setAuthCode("");
      setResult(null);
      setError(null);
    }
  }, [open]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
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
    return prof.id;
  };

  const discoverProfile = async (id: string) => {
    const d = await api.discover(id);
    setResult(d);
    setStep(5);
  };

  const startInteractiveLogin = async () => {
    const id = await createProfile();
    const { loginId: lid } = await api.startLogin(id, noBrowser);
    setLoginId(lid);
    setLoginExit(null);
    setLoginLog([]);
    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "login_subscribe", loginId: lid }));
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data)) as { type: string; event?: { type: string; text?: string; url?: string; code?: number } };
        if (m.type === "login_event" && m.event) {
          const e = m.event;
          setLoginLog((cur) => [
            ...cur,
            e.type === "output" ? (e.text ?? "") : e.type === "url" ? `[url] ${e.url}` : e.type === "exit" ? `[exit ${e.code}]` : `[${e.type}]`,
          ]);
          if (e.type === "exit") {
            const code = e.code ?? -1;
            setLoginExit(code);
            if (code === 0) {
              // Sign-in completed: discover immediately instead of racing the token write.
              void run(() => discoverProfile(id));
            }
          }
        }
      } catch { /* ignore */ }
    };
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent title="Add Account / Key" onClose={onClose}>
        <div className="mb-4 flex gap-1">
          {[1, 2, 3, 4, 5].map((s) => (
            <span
              key={s}
              className={cn(
                "rounded-md px-2 py-0.5 text-xs",
                step === s ? "bg-[var(--primary)] font-medium text-[var(--primary-foreground)]" : "bg-[var(--muted)] text-[var(--muted-foreground)]",
              )}
            >
              Step {s}
            </span>
          ))}
        </div>

        {error ? <Alert variant="destructive" className="mb-3">{error}</Alert> : null}

        {step === 1 ? (
          <div className="space-y-2">
            <label className="text-sm text-[var(--muted-foreground)]">1 · Pick harness</label>
            {harnesses.map((h) => (
              <label
                key={h.harnessId}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition",
                  harnessId === h.harnessId ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]" : "border-[var(--border-hairline)] hover:bg-[var(--state-hover)]",
                )}
              >
                <input type="radio" name="harness" checked={harnessId === h.harnessId} onChange={() => setHarnessId(h.harnessId)} />
                <span className="text-sm">{h.displayName}</span>
              </label>
            ))}
            <Button variant="default" size="md" className="mt-2" disabled={!harness} onClick={() => setStep(2)}>Continue</Button>
          </div>
        ) : null}

        {step === 2 && harness ? (
          <div className="space-y-2">
            <label className="text-sm text-[var(--muted-foreground)]">2 · Choose auth method</label>
            {harness.authMethods.map((m) => (
              <label
                key={m.id}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition",
                  (authMethod?.id ?? "") === m.id ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)]" : "border-[var(--border-hairline)] hover:bg-[var(--state-hover)]",
                )}
              >
                <input type="radio" name="auth" checked={(authMethod?.id ?? "") === m.id} onChange={() => setAuthId(m.id)} />
                <span className="text-sm">{m.label}</span>
              </label>
            ))}
            <div className="flex gap-2 pt-2">
              <Button variant="secondary" size="md" onClick={() => setStep(1)}>Back</Button>
              <Button variant="default" size="md" onClick={() => setStep(3)}>Continue</Button>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-2">
            <label className="text-sm text-[var(--muted-foreground)]">3 · Name this instance</label>
            <Input className="w-full" placeholder="e.g. pi-work, agy-personal" value={name} onChange={(e) => setName(e.target.value)} />
            <div className="flex gap-2 pt-2">
              <Button variant="secondary" size="md" onClick={() => setStep(2)}>Back</Button>
              <Button variant="default" size="md" disabled={!name.trim()} onClick={() => setStep(4)}>Continue</Button>
            </div>
          </div>
        ) : null}

        {step === 4 && authMethod ? (
          <div className="space-y-3">
            <label className="text-sm text-[var(--muted-foreground)]">4 · {authMethod.kind === "api_key" ? "Enter API key" : "Sign in interactively"}</label>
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
                <Input type="password" className="w-full" placeholder="API key (stored in SecretStore only)" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
                <div className="flex gap-2">
                  <Button variant="secondary" size="md" onClick={() => setStep(3)}>Back</Button>
                  <Button
                    variant="default"
                    size="md"
                    disabled={busy || !secret.trim()}
                    onClick={() => void run(async () => {
                      const id = await createProfile();
                      await api.setSecret(id, secret.trim());
                      setSecret("");
                      await discoverProfile(id);
                    })}
                  >
                    Save key &amp; Test &amp; Discover
                  </Button>
                </div>
              </>
            ) : (
              <>
                {authMethod.supportsNoBrowser ? (
                  <label className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
                    <input type="checkbox" checked={noBrowser} onChange={(e) => setNoBrowser(e.target.checked)} />
                    No-browser flow (paste the authorization code below)
                  </label>
                ) : null}
                {!loginId ? (
                  <div className="flex gap-2">
                    <Button variant="secondary" size="md" onClick={() => setStep(3)}>Back</Button>
                    <Button variant="default" size="md" disabled={busy} onClick={() => void run(startInteractiveLogin)}>Start sign-in</Button>
                  </div>
                ) : (
                  <>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-xs text-[var(--muted-foreground)]">
                      {loginLog.join("") || "Waiting for login output…"}
                    </pre>
                    {loginExit === null ? (
                      <>
                        <div className="flex gap-2">
                          <Input className="flex-1" placeholder="Paste authorization code or full callback URL" value={authCode} onChange={(e) => setAuthCode(e.target.value)} />
                          <Button
                            variant="secondary"
                            size="md"
                            disabled={!authCode.trim() || !wsRef.current}
                            onClick={() => {
                              wsRef.current?.send(JSON.stringify({ type: "login_input", loginId, text: authCode.trim() }));
                              setAuthCode("");
                            }}
                          >
                            Submit code
                          </Button>
                        </div>
                        <div className="text-xs text-[var(--muted-foreground)]">
                          Open the URL above, sign in with the Google account for this profile, then paste the authorization code (or full callback URL) here. Discovery runs automatically once the login command exits.
                        </div>
                      </>
                    ) : loginExit !== 0 ? (
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--destructive-text)]">
                        <span>Sign-in failed (login command exited with code {loginExit}). Check the output above and try again.</span>
                        <Button variant="secondary" size="sm" onClick={() => { setLoginId(null); setLoginExit(null); setLoginLog([]); setAuthCode(""); }}>
                          Start over
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[var(--success)]">Sign-in completed.</span>
                        <Button variant="default" size="sm" disabled={busy} onClick={() => { if (createdId) void run(() => discoverProfile(createdId)); }}>
                          Test &amp; Discover
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        ) : null}

        {step === 5 && result ? (
          <div className="space-y-2 text-sm">
            <div className="font-medium">5 · Test &amp; Discover result</div>
            <div className="flex items-center gap-1.5">
              Authenticated:{" "}
              {result.authenticated ? (
                <span className="inline-flex items-center gap-1 text-[var(--success)]"><Check className="h-3.5 w-3.5" />yes</span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[var(--destructive-text)]"><X className="h-3.5 w-3.5" />no</span>
              )}
            </div>
            {result.accountLabel ? <div>Account: {result.accountLabel}</div> : null}
            {result.planLabel ? <div>Plan: {result.planLabel}</div> : null}
            <div className="text-[var(--muted-foreground)]">Models: {result.models.length ? result.models.map((m) => m.id).join(", ") : "(none discovered)"}</div>
            <div className="text-[var(--muted-foreground)]">
              Quota: {result.quota ? `${result.quota.usedPct}% used${result.quota.summary ? ` — ${result.quota.summary}` : ""}` : "not exposed by this harness"}
            </div>
            {result.error ? <Alert variant="destructive">{result.error}</Alert> : null}
            <div className="flex gap-2 pt-2">
              {!result.authenticated && authMethod?.kind !== "api_key" ? (
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => { setLoginId(null); setLoginExit(null); setLoginLog([]); setResult(null); setAuthCode(""); setStep(4); }}
                >
                  Retry sign-in
                </Button>
              ) : null}
              <Button variant="default" size="md" onClick={() => { void onDone(); }}>Done</Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
