import { useEffect, useMemo, useState } from "react";
import type { ProfileRecord } from "@noodlecup/domain";
import { AlertTriangle, LoaderCircle } from "lucide-react";
import { api, ApiError } from "../../../api.js";
import { Alert } from "../../ui/alert.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";

type Phase = "confirm" | "cascade" | "working" | "gone" | "error";

const DELETE_THREADS_VALUE = "__delete__";

/**
 * Delete with dependent-thread warning + optional thread reassignment
 * (profile-delete-reassign-blueprint.md): plain delete → 409 `{threadCount}` →
 * user picks either a target account (`?reassignTo=<id>`) to keep thread
 * history, or `"Delete threads & history"` (`?cascade=true`).
 */
export function DeleteProfileDialog({
  profile,
  profiles = [],
  onClose,
  onDeleted,
}: {
  /** Null when closed. */
  profile: ProfileRecord | null;
  /** Other available profiles for reassigning dependent threads. */
  profiles?: readonly ProfileRecord[];
  onClose: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [phase, setPhase] = useState<Phase>("confirm");
  const [threadCount, setThreadCount] = useState(0);
  const [targetValue, setTargetValue] = useState<string>(DELETE_THREADS_VALUE);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo(() => {
    if (!profile) return [];
    return profiles
      .filter((p) => p.id !== profile.id)
      .sort((a, b) => {
        const aSame = a.harnessId === profile.harnessId ? 0 : 1;
        const bSame = b.harnessId === profile.harnessId ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        const aReady = a.status === "ready" ? 0 : 1;
        const bReady = b.status === "ready" ? 0 : 1;
        if (aReady !== bReady) return aReady - bReady;
        return a.name.localeCompare(b.name);
      });
  }, [profile, profiles]);

  const selectItems = useMemo(
    () =>
      toSelectItems([
        ...candidates.map((p) => ({
          value: p.id,
          label: `Move to ${p.name} (${p.harnessId}${p.accountLabel ? ` · ${p.accountLabel}` : ""})`,
        })),
        { value: DELETE_THREADS_VALUE, label: "Delete threads & history" },
      ]),
    [candidates],
  );

  useEffect(() => {
    if (profile) {
      setPhase("confirm");
      setThreadCount(0);
      setError(null);
      const defaultSameHarness = candidates.find((p) => p.harnessId === profile.harnessId && p.status === "ready")
        ?? candidates.find((p) => p.harnessId === profile.harnessId);
      setTargetValue(defaultSameHarness ? defaultSameHarness.id : DELETE_THREADS_VALUE);
    }
  }, [profile, candidates]);

  const attemptDelete = async (mode: "plain" | "cascade" | "reassign") => {
    if (!profile) return;
    setPhase("working");
    try {
      if (mode === "reassign") {
        await api.deleteProfile(profile.id, { reassignTo: targetValue });
      } else if (mode === "cascade") {
        await api.deleteProfile(profile.id, { cascade: true });
      } else {
        await api.deleteProfile(profile.id, false);
      }
      await onDeleted();
      onClose();
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 409 && mode === "plain") {
        const count = typeof e.json?.threadCount === "number" ? e.json.threadCount : 0;
        setThreadCount(count);
        setPhase("cascade");
        return;
      }
      if (e instanceof ApiError && e.status === 404) {
        setPhase("gone");
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
      setPhase("error");
    }
  };

  const working = phase === "working";
  const threadLabel = threadCount > 0 ? `${threadCount} thread${threadCount === 1 ? "" : "s"}` : "one or more threads";
  const selectedTarget = targetValue !== DELETE_THREADS_VALUE
    ? candidates.find((p) => p.id === targetValue) ?? null
    : null;

  return (
    <Dialog open={profile !== null} onOpenChange={(next) => { if (!next && !working) onClose(); }}>
      <DialogContent
        title="Remove provider account?"
        onClose={() => { if (!working) onClose(); }}
      >
        {phase === "cascade" && profile ? (
          <div className="mb-3 space-y-3">
            <Alert variant="warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                <span className="font-medium">{profile.name}</span> is used by {threadLabel}.{" "}
                {selectedTarget ? (
                  <>
                    They will be moved to <span className="font-medium">{selectedTarget.name}</span> and their history
                    will be preserved.
                  </>
                ) : (
                  <>Deleting it also deletes their history.</>
                )}
              </span>
            </Alert>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--muted-foreground)]">
                What should happen to {threadLabel}?
              </label>
              <Select
                items={selectItems}
                value={targetValue}
                onValueChange={(v) => { if (v) setTargetValue(v); }}
              >
                <SelectTrigger className="w-full" aria-label="Choose what happens to dependent threads">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      Move to {p.name} ({p.harnessId}
                      {p.accountLabel ? ` · ${p.accountLabel}` : ""})
                    </SelectItem>
                  ))}
                  <SelectItem value={DELETE_THREADS_VALUE}>Delete threads &amp; history</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        ) : null}
        {phase === "error" && error ? (
          <Alert variant="destructive" className="mb-3">
            {error}
          </Alert>
        ) : null}
        {phase === "gone" ? (
          <p className="mb-3 text-sm text-[var(--muted-foreground)]">Profile no longer exists — nothing to delete.</p>
        ) : phase !== "cascade" ? (
          <p className="mb-3 text-sm leading-relaxed text-[var(--muted-foreground)]">
            Delete this provider account? Its stored credential and secret will be removed
            {profile ? (
              <>
                {" "}
                for <span className="font-medium text-[var(--foreground)]">{profile.name}</span>
              </>
            ) : null}
            .
          </p>
        ) : null}
        {working ? (
          <p className="mb-3 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            {selectedTarget && threadCount > 0 ? "Moving threads & deleting…" : "Deleting…"}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="md" disabled={working} onClick={onClose}>
            Cancel
          </Button>
          {phase === "gone" ? (
            <Button
              variant="secondary"
              size="md"
              onClick={() => {
                void onDeleted();
                onClose();
              }}
            >
              Done
            </Button>
          ) : phase === "cascade" ? (
            selectedTarget ? (
              <Button variant="destructive" size="md" disabled={working} onClick={() => void attemptDelete("reassign")}>
                Move {threadLabel} &amp; delete
              </Button>
            ) : (
              <Button variant="destructiveSolid" size="md" disabled={working} onClick={() => void attemptDelete("cascade")}>
                Delete profile &amp; {threadLabel}
              </Button>
            )
          ) : (
            <Button variant="destructive" size="md" disabled={working} onClick={() => void attemptDelete("plain")}>
              {phase === "error" ? "Try again" : "Delete profile"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}