import { useState, type FormEvent } from "react";
import { KeyRound, ShieldCheck, Trash2 } from "lucide-react";
import { api } from "../../../api.js";
import { Alert } from "../../ui/alert.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../../ui/dialog.js";
import { Input } from "../../ui/input.js";
import { useBenchmarks } from "./BenchmarksContext.js";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Optional Artificial Analysis API key dialog. Keys are write-only and stored
 * strictly in the server SecretStore (`benchmark:artificial_analysis_api_key`).
 * The UI only ever receives `keyConfigured: boolean`.
 */
export function ArtificialAnalysisKeyDialog() {
  const { keyDialogOpen, setKeyDialogOpen, aaKeyConfigured, reload } = useBenchmarks();
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const close = () => {
    setApiKey("");
    setError(null);
    setNotice(null);
    setKeyDialogOpen(false);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError("Enter an Artificial Analysis API key.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.setArtificialAnalysisKey(trimmed);
      setApiKey("");
      setNotice("Key saved to SecretStore. Refreshing benchmarks…");
      await reload(true);
      setKeyDialogOpen(false);
      setNotice(null);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.clearArtificialAnalysisKey();
      setApiKey("");
      setNotice("Key removed from SecretStore.");
      await reload(true);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={keyDialogOpen}
      onOpenChange={(open) => {
        if (!open) close();
        else setKeyDialogOpen(true);
      }}
    >
      <DialogContent title="Artificial Analysis API Key" onClose={close} className="max-w-md">
        <div className="space-y-4">
          <DialogDescription>
            Optional free-tier API key unlocks Intelligence Index, Coding Index, output speed (tok/s), and latency
            (TTFT) from Artificial Analysis API v2. OpenRouter pricing and context windows work without any key.
          </DialogDescription>

          <Alert variant="info">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden />
            <span>
              Stored strictly in the server <code className="font-mono text-[11px]">SecretStore</code> (keychain with
              AES-256-GCM fallback). Never written to SQLite, <code className="font-mono text-[11px]">localStorage</code>
              , logs, or API responses.
            </span>
          </Alert>

          <div className="flex items-center justify-between rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2 text-xs">
            <span className="flex items-center gap-1.5 text-[var(--muted-foreground)]">
              <KeyRound className="h-3.5 w-3.5" aria-hidden />
              Current status
            </span>
            <span className={aaKeyConfigured ? "font-medium text-[var(--success)]" : "text-[var(--subtle-foreground)]"}>
              {aaKeyConfigured ? "Configured in SecretStore" : "Not configured"}
            </span>
          </div>

          <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
            <label className="flex flex-col gap-1.5 text-xs text-[var(--muted-foreground)]">
              {aaKeyConfigured ? "Replace API key" : "API key"}
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Paste Artificial Analysis API key…"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                className="font-mono text-xs"
              />
            </label>

            {error ? <Alert variant="destructive">{error}</Alert> : null}
            {notice ? <Alert variant="info">{notice}</Alert> : null}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {aaKeyConfigured ? (
                <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void handleClear()}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  Remove key
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
                  Cancel
                </Button>
                <Button type="submit" variant="default" size="sm" disabled={busy || apiKey.trim() === ""}>
                  {busy ? "Saving…" : "Save key"}
                </Button>
              </div>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
