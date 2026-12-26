import { useEffect, useState } from "react";
import type { ProfileRecord } from "@noodlecup/domain";
import { AlertTriangle, LoaderCircle } from "lucide-react";
import { api, ApiError } from "../../../api.js";
import { Alert } from "../../ui/alert.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";

type Phase = "confirm" | "cascade" | "working" | "gone" | "error";

/**
 * Delete with dependent-thread warning (blueprint §2.6, G5) — replaces the
 * browser's native confirm dialog entirely. Primary path is the server's 409 contract:
 * plain delete → 409 `{threadCount}` → warning state with the REAL count →
 * `?cascade=true` confirm. 404 reports "Profile no longer exists" honestly;
 * no other status is swallowed.
 */
export function DeleteProfileDialog({
  profile,
  onClose,
  onDeleted,
}: {
  /** Null when closed. */
  profile: ProfileRecord | null;
  onClose: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [phase, setPhase] = useState<Phase>("confirm");
  const [threadCount, setThreadCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setPhase("confirm");
      setThreadCount(0);
      setError(null);
    }
  }, [profile]);

  const attemptDelete = async (cascade: boolean) => {
    if (!profile) return;
    setPhase("working");
    try {
      await api.deleteProfile(profile.id, cascade);
      await onDeleted();
      onClose();
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 409 && !cascade) {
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

  return (
    <Dialog open={profile !== null} onOpenChange={(next) => { if (!next && !working) onClose(); }}>
      <DialogContent
        title="Remove provider account?"
        onClose={() => { if (!working) onClose(); }}
      >
        {phase === "cascade" && profile ? (
          <Alert variant="warning" className="mb-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <span className="font-medium">{profile.name}</span> is used by {threadLabel}. Deleting it also deletes
              their history.
            </span>
          </Alert>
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
            Deleting…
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
            <Button variant="destructiveSolid" size="md" disabled={working} onClick={() => void attemptDelete(true)}>
              Delete profile &amp; {threadLabel}
            </Button>
          ) : (
            <Button variant="destructive" size="md" disabled={working} onClick={() => void attemptDelete(false)}>
              {phase === "error" ? "Try again" : "Delete profile"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}