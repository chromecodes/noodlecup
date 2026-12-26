import { useState } from "react";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";

/**
 * Write-only API-key update (blueprint §2.4, G5-adjacent honesty rule):
 * password `Input` (`autoComplete="off"`) → `api.setSecret` (SecretStore) →
 * the input state is cleared immediately. The value exists in React state
 * only for the lifetime of the submit; it is never logged, echoed, or
 * persisted client-side. Shared by the detail inspector's Credentials block
 * and `SigninDialog`'s api-key method branch (zero duplication).
 */
export function UpdateApiKeyBlock({
  profileName,
  busy,
  onSave,
}: {
  profileName: string;
  busy: boolean;
  /** Resolves once the secret is stored (and any follow-up discover ran). */
  onSave: (secret: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");

  const handleSave = () => {
    const secret = value.trim();
    if (!secret) return;
    setValue(""); // clear immediately — the secret lives only for the submit
    void onSave(secret);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <Input
          type="password"
          autoComplete="off"
          placeholder="New API key — stored in SecretStore only"
          aria-label={`New API key for ${profileName}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleSave();
          }}
          className="min-w-0 flex-1"
        />
        <Button variant="secondary" size="md" disabled={busy || !value.trim()} onClick={handleSave}>
          Save
        </Button>
      </div>
      <p className="text-[11px] text-[var(--subtle-foreground)]">
        Stored in SecretStore — the value is never shown again.
      </p>
    </div>
  );
}