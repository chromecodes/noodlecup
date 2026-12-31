import { useCallback, useEffect, useRef, useState } from "react";
import { ListChecks, Pin, StickyNote, X } from "lucide-react";
import type { ChecklistItem, NoteRecord } from "@noodlecup/domain";
import { api } from "../../../api.js";
import {
  checklistItemsToBody,
  createDebouncedRunner,
  isNoteEmpty,
  newChecklistItemId,
  noteTintVar,
  serializeNoteMeta,
  type DebouncedRunner,
  type NoteColor,
} from "../../../lib/notes.js";
import { cn } from "../../../lib/cn.js";
import { ChecklistEditor } from "./ChecklistEditor.js";
import { NoteColorPalette } from "./NoteColorPalette.js";
import { NoteLabelPicker } from "./NoteLabelPicker.js";
import { noteTintStyle } from "./NoteCard.js";
import { useFlushOnLeave } from "./useFlushOnLeave.js";

/**
 * Google-Keep-style quick-capture composer (blueprint §5): a collapsed
 * "Take a note…" bar that expands on click/focus into a tinted floating
 * card (title + textarea OR interactive checklist) with a bottom action
 * bar (color, labels, pin, text↔checklist convert, close).
 *
 * Autosave contract: every change restarts a 700 ms debounce; collapsing
 * (Escape, outside click, or the Close button) flushes it first, so a
 * non-empty draft is always created/patched before it disappears — typed
 * text is never lost. Empty drafts are discarded silently.
 */

const AUTOSAVE_DELAY_MS = 700;
/** Portaled Base UI overlays (popovers/menus/dialogs) never count as "outside". */
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"]';

export type ComposerMode = "text" | "checklist";

interface ComposerPayload {
  title: string | null;
  body: string;
  kind: "text" | "checklist";
  checklistItems: ChecklistItem[];
  tags: string[];
  pinned: boolean;
}

export function QuickCaptureComposer({
  expanded,
  mode,
  onModeChange,
  onExpand,
  onCollapse,
  onError,
  onNoteSaved,
  labelSuggestions,
}: {
  expanded: boolean;
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  /** Request expansion in a concrete mode (avoids stale-mode races). */
  onExpand: (mode: ComposerMode) => void;
  onCollapse: () => void;
  onError: (message: string) => void;
  /** Applies/refreshes the note list after a successful create/patch. */
  onNoteSaved: (note: NoteRecord) => void;
  labelSuggestions: ReadonlyArray<{ label: string; count: number }>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [color, setColor] = useState<NoteColor>("default");
  const [tags, setTags] = useState<string[]>([]);
  const [pinned, setPinned] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const wrapperRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const noteIdRef = useRef<string | null>(null);
  const lastPayloadJsonRef = useRef<string>("");
  /** Bumped on every collapse; in-flight saves from a previous draft are
   *  discarded for ref writes so a re-expanded composer starts clean. */
  const generationRef = useRef(0);
  const stateRef = useRef({ title, body, items, color, tags, pinned, mode });
  stateRef.current.mode = mode;
  const onNoteSavedRef = useRef(onNoteSaved);
  onNoteSavedRef.current = onNoteSaved;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onCollapseRef = useRef(onCollapse);
  onCollapseRef.current = onCollapse;

  // Always read from `stateRef.current` so the long-lived debounced runner
  // never captures stale initial closure values (`""` / `[]`).
  const buildPayload = useCallback((): ComposerPayload | null => {
    const s = stateRef.current;
    if (isNoteEmpty({ title: s.title, body: s.body, items: s.items, kind: s.mode })) {
      return null; // nothing worth saving (zero HTTP 400)
    }
    const trimmedTitle = s.title.trim();
    if (s.mode === "checklist") {
      return {
        title: trimmedTitle.length > 0 ? trimmedTitle : null,
        // Color frontmatter still lives in `body` (checklist notes keep it too).
        body: serializeNoteMeta({ color: s.color }, ""),
        kind: "checklist",
        checklistItems: s.items.map((i) => ({ ...i })),
        tags: [...s.tags],
        pinned: s.pinned,
      };
    }
    return {
      title: trimmedTitle.length > 0 ? trimmedTitle : null,
      body: serializeNoteMeta({ color: s.color }, s.body),
      kind: "text",
      checklistItems: [],
      tags: [...s.tags],
      pinned: s.pinned,
    };
  }, []);

  const persist = useCallback(async () => {
    const payload = buildPayload();
    if (payload === null) return; // empty draft: nothing to save
    const json = JSON.stringify(payload);
    if (json === lastPayloadJsonRef.current) return; // no-op
    lastPayloadJsonRef.current = json;
    const generation = generationRef.current;
    if (generationRef.current === generation) setSaveState("saving");
    try {
      if (noteIdRef.current === null) {
        const created = await api.createNote(payload);
        if (generationRef.current === generation) {
          noteIdRef.current = created.id;
          setSaveState("saved");
        }
        onNoteSavedRef.current(created);
      } else {
        const updated = await api.patchNote(noteIdRef.current, payload);
        if (generationRef.current === generation) setSaveState("saved");
        onNoteSavedRef.current(updated);
      }
    } catch (e) {
      // Keep the draft + lastPayloadJson cleared so the next change retries.
      if (generationRef.current === generation) {
        lastPayloadJsonRef.current = "";
        setSaveState("error");
      }
      onErrorRef.current(e instanceof Error ? e.message : String(e));
    }
  }, [buildPayload]);

  const runnerRef = useRef<DebouncedRunner | null>(null);
  if (runnerRef.current === null) {
    runnerRef.current = createDebouncedRunner(AUTOSAVE_DELAY_MS, () => void persist());
  }

  // Flush any pending edit on unmount (never drop typed text on tab/module switch).
  useEffect(() => {
    const runner = runnerRef.current;
    return () => runner?.flush();
  }, []);

  const trigger = (): void => runnerRef.current?.trigger();
  const flushNow = useCallback(() => runnerRef.current?.flush(), []);
  const handleBlur = useFlushOnLeave(flushNow, expanded);

  /** Flush pending autosave, reset to a fresh empty composer, collapse. */
  const collapse = useCallback(() => {
    runnerRef.current?.flush();
    generationRef.current += 1;
    stateRef.current = { title: "", body: "", items: [], color: "default", tags: [], pinned: false, mode: stateRef.current.mode };
    setTitle("");
    setBody("");
    setItems([]);
    setColor("default");
    setTags([]);
    setPinned(false);
    setSaveState("idle");
    noteIdRef.current = null;
    lastPayloadJsonRef.current = "";
    onCollapseRef.current();
  }, []);

  // Expand lifecycle: seed a first checklist item / focus the title.
  useEffect(() => {
    if (!expanded) return;
    if (mode === "checklist" && stateRef.current.items.length === 0) {
      const seeded = [{ id: newChecklistItemId(), text: "", done: false }];
      stateRef.current.items = seeded;
      setItems(seeded);
    }
    const raf = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [expanded, mode]);

  // Escape collapses (saves); outside pointerdown collapses — portaled
  // overlays (color/label popovers, menus) are ignored via role markers.
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      // A portaled popover/menu/dialog is open: let Base UI close that first.
      if (document.querySelector(OVERLAY_SELECTOR)) return;
      e.preventDefault();
      e.stopPropagation();
      collapse();
    };
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (wrapperRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(OVERLAY_SELECTOR)) return;
      collapse();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [expanded, collapse]);

  if (!expanded) {
    return (
      <div className="mb-4 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2 shadow-sm">
        <button
          type="button"
          onClick={() => onExpand("text")}
          onFocus={() => onExpand(mode)}
          className="min-w-0 flex-1 cursor-pointer text-left text-[13px] text-[var(--subtle-foreground)] transition outline-none hover:text-[var(--foreground)]"
        >
          Take a note…
        </button>
        <button
          type="button"
          onClick={() => onExpand("checklist")}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          title="New checklist note"
        >
          <ListChecks className="h-3.5 w-3.5" aria-hidden />
          New checklist
        </button>
        <button
          type="button"
          onClick={() => onExpand("text")}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          title="New text note"
        >
          <StickyNote className="h-3.5 w-3.5" aria-hidden />
          New note
        </button>
      </div>
    );
  }

  const isEmpty = isNoteEmpty({ title, body, items, kind: mode });

  const iconBtn =
    "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";

  return (
    <div
      ref={wrapperRef}
      style={noteTintStyle(color)}
      onBlur={handleBlur}
      className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] p-3 shadow-md"
      data-notes-composer=""
    >
      <input
        ref={titleRef}
        value={title}
        onChange={(e) => {
          const next = e.target.value;
          stateRef.current.title = next;
          setTitle(next);
          trigger();
        }}
        placeholder="Title"
        aria-label="Note title"
        className="w-full border-0 bg-transparent text-sm font-semibold text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0"
      />
      <div className="mt-1.5">
        {mode === "checklist" ? (
          <ChecklistEditor
            items={items}
            autoFocus
            onChange={(next) => {
              stateRef.current.items = next;
              setItems(next);
              trigger();
            }}
          />
        ) : (
          <textarea
            value={body}
            onChange={(e) => {
              const next = e.target.value;
              stateRef.current.body = next;
              setBody(next);
              trigger();
            }}
            placeholder="Take a note…"
            aria-label="Note body"
            spellCheck={false}
            rows={6}
            className="min-h-[140px] max-h-[50vh] w-full resize-y border-0 bg-transparent px-0 py-1 text-[13px] leading-relaxed text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0"
          />
        )}
      </div>
      {/* Bottom action bar (Keep-style). */}
      <div className="mt-2 flex items-center gap-0.5 border-t border-[var(--border-hairline)] pt-2">
        <NoteColorPalette
          color={color}
          onChange={(next) => {
            stateRef.current.color = next;
            setColor(next);
            trigger();
          }}
        />
        <NoteLabelPicker labels={tags} suggestions={labelSuggestions} onChange={(next) => { stateRef.current.tags = next; setTags(next); trigger(); }} />
        <button
          type="button"
          className={cn(iconBtn, pinned && "text-[var(--foreground)]")}
          aria-label={pinned ? "Unpin note" : "Pin note"}
          title={pinned ? "Unpin note" : "Pin note"}
          aria-pressed={pinned}
          onClick={() => {
            const next = !stateRef.current.pinned;
            stateRef.current.pinned = next;
            setPinned(next);
            trigger();
          }}
        >
          <Pin className="h-3.5 w-3.5" aria-hidden />
        </button>
        <button
          type="button"
          className={iconBtn}
          aria-label={mode === "checklist" ? "Convert to text note" : "Convert to checklist"}
          title={mode === "checklist" ? "Convert to text note" : "Convert to checklist"}
          onClick={() => {
            if (stateRef.current.mode === "checklist") {
              // Checklist → text: task lines become body markdown (lossless).
              const nextBody = checklistItemsToBody(stateRef.current.items);
              stateRef.current.body = nextBody;
              stateRef.current.items = [];
              stateRef.current.mode = "text";
              setBody(nextBody);
              setItems([]);
              onModeChange("text");
            } else {
              stateRef.current.mode = "checklist";
              onModeChange("checklist");
            }
            trigger();
          }}
        >
          <ListChecks className="h-3.5 w-3.5" aria-hidden />
        </button>
        <span
          className="ml-1 hidden h-4 w-4 rounded-full sm:block"
          style={{ backgroundColor: noteTintVar(color) }}
          aria-hidden
        />
        {saveState !== "idle" ? (
          <span
            className={cn(
              "ml-2 text-[10px]",
              saveState === "error" ? "text-[var(--destructive-text)]" : "text-[var(--subtle-foreground)]",
            )}
            aria-live="polite"
          >
            {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : "Save failed"}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            disabled={isEmpty}
            title={isEmpty ? "Add a title, text, or checklist item to save" : "Save note"}
            aria-label="Save note"
            onClick={() => void persist()}
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-[var(--border-hairline)] px-2.5 text-[11px] font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Save
          </button>
          <button
            type="button"
            className={iconBtn}
            aria-label="Save and close"
            title={isEmpty ? "Close (empty draft discarded)" : "Save and close (Esc)"}
            onClick={collapse}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
