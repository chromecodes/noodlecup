import { useState, type FormEvent } from "react";
import { Button } from "./ui/button.js";
import { Card } from "./ui/card.js";
import { Input } from "./ui/input.js";

export function AddProjectForm({
  onDone,
  onCancel,
}: {
  onDone: (name: string, rootPath: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !path.trim() || busy) return;
    setBusy(true);
    setFormError(null);
    try {
      await onDone(name.trim(), path.trim());
      setName("");
      setPath("");
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-2 p-2.5">
      <form className="space-y-2" onSubmit={(e) => void handleSubmit(e)}>
        <Input
          className="w-full bg-[var(--canvas)] px-2.5 py-1.5 text-xs"
          placeholder="Project name (e.g. noodlecup)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          className="w-full bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-xs"
          placeholder="/absolute/path/to/project"
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        {formError ? <div className="text-xs text-[var(--destructive-text)]">{formError}</div> : null}
        <div className="flex gap-2">
          <Button type="submit" variant="default" size="xs" disabled={busy || !name.trim() || !path.trim()}>
            {busy ? "Creating…" : "Create project"}
          </Button>
          {onCancel ? (
            <Button type="button" variant="outline" size="xs" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
