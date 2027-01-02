import { useEffect, useState } from "react";
import type { ProfileRecord } from "@noodlecup/domain";
import { api, type HarnessInfo } from "../../../api.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { Button } from "../../ui/button.js";
import { LoginFlowPanel, type LoginFlowResult } from "./LoginFlowPanel.js";
import { PtyLoginPanel } from "./PtyLoginPanel.js";
import { UpdateApiKeyBlock } from "./UpdateApiKeyBlock.js";

/**
 * Resumable sign-in dialog (blueprint §2.5, G6 — T3 V6 pattern): replaces
 * the old dead-end "Re-auth" message. A single auth method starts the flow
 * without a picker; several methods get a picker first. The shared
 * `LoginFlowPanel` owns the WS lifecycle; closing the dialog leaves the
 * server-side login running, and reopening with `resume` offers
 * "Continue sign-in" (the replayed log restores full context).
 */
export function SigninDialog({
  profile,
  harness,
  resume,
  onClose,
  onLoginStarted,
  onFinished,
}: {
  /** Null when closed. */
  profile: ProfileRecord | null;
  harness: HarnessInfo | undefined;
  /** Running login for this profile (resumable). */
  resume: { profileId: string; loginId: string } | null;
  onClose: () => void;
  onLoginStarted: (info: { profileId: string; loginId: string }) => void;
  onFinished: (result: LoginFlowResult) => void;
}) {
  const [methodId, setMethodId] = useState<string | null>(null);
  const [finished, setFinished] = useState<LoginFlowResult | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);

  const open = profile !== null;
  const profileId = profile?.id ?? null;
  // Reset on open / profile switch — keyed by id so a profiles refresh while
  // the dialog is open never wipes the user's method pick or finished state.
  useEffect(() => {
    if (open) {
      setMethodId(null);
      setFinished(null);
      setKeyBusy(false);
    }
  }, [open, profileId]);

  const methods = harness?.authMethods ?? [];
  const selectedMethod = methods.find((m) => m.id === methodId) ?? null;
  // V6: a single method starts immediately (no picker); several get one.
  const showPicker = methods.length > 1 && selectedMethod === null;
  // Without a pick, fall back to the harness's only method (its
  // `supportsNoBrowser` still applies) or the profile's own method kind.
  const effectiveMethod = selectedMethod ?? (methods.length === 1 ? methods[0]! : null);

  const handleFinished = (result: LoginFlowResult) => {
    setFinished(result);
    onFinished(result);
  };

  const startLogin = async (noBrowser: boolean): Promise<{ profileId: string; loginId: string }> => {
    if (!profile) throw new Error("No profile selected");
    const { loginId } = await api.startLogin(profile.id, noBrowser);
    return { profileId: profile.id, loginId };
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        title={resume ? `Continue sign-in — ${profile?.name ?? ""}` : `Sign in — ${profile?.name ?? ""}`}
      >
        {!profile ? null : showPicker ? (
          <div className="space-y-2">
            <p className="text-xs text-[var(--muted-foreground)]">How should this account sign in?</p>
            {methods.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMethodId(m.id)}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-3 py-2 text-left text-sm transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <span className="min-w-0 flex-1 truncate">{m.label}</span>
                <span className="shrink-0 text-[11px] text-[var(--subtle-foreground)]">
                  {m.kind === "api_key" ? "API key" : "Interactive"}
                </span>
              </button>
            ))}
          </div>
        ) : effectiveMethod?.kind === "api_key" ? (
          <div className="space-y-2">
            <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
              API-key accounts don&apos;t use interactive sign-in — save a new key below. It&apos;s stored in
              SecretStore only and never shown again.
            </p>
            <UpdateApiKeyBlock
              profileName={profile.name}
              busy={keyBusy}
              onSave={async (secret) => {
                setKeyBusy(true);
                try {
                  await api.setSecret(profile.id, secret.trim());
                  await api.discover(profile.id);
                } finally {
                  setKeyBusy(false);
                }
              }}
            />
          </div>
        ) : effectiveMethod?.interactivePty === true ? (
          <div className="space-y-3">
            <PtyLoginPanel
              key={profile.id}
              startLoginPty={async () => {
                const { termId } = await api.startLoginPty(profile.id);
                return { profileId: profile.id, termId };
              }}
              onFinished={handleFinished}
            />
            {finished?.exitCode === 0 ? (
              <div className="flex justify-end">
                <Button variant="default" size="md" onClick={onClose}>
                  Done
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <LoginFlowPanel
              key={profile.id}
              startLogin={startLogin}
              resume={resume}
              autoStart={methods.length === 1 && !resume}
              supportsNoBrowser={effectiveMethod?.supportsNoBrowser ?? false}
              onLoginStarted={onLoginStarted}
              onFinished={handleFinished}
            />
            {finished?.exitCode === 0 ? (
              <div className="flex justify-end">
                <Button variant="default" size="md" onClick={onClose}>
                  Done
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}