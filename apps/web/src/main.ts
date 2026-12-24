// Minimal landing page: stamps footer year and handles the waitlist form
// through a single replaceable seam so wiring a real DB/API later is a one-function change.

const WAITLIST_STORAGE_KEY = "noodlecup:waitlist";

const yearEl = document.querySelector<HTMLElement>("[data-year]");
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

export function normalizeWaitlistEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

function readLocalWaitlist(): string[] {
  try {
    const raw = window.localStorage.getItem(WAITLIST_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function writeLocalWaitlist(emails: string[]): boolean {
  try {
    window.localStorage.setItem(WAITLIST_STORAGE_KEY, JSON.stringify(emails));
    return true;
  } catch {
    return false;
  }
}

/**
 * Waitlist persistence seam.
 * TODO(db): replace the localStorage block below with:
 *   const res = await fetch("/api/waitlist", {
 *     method: "POST",
 *     headers: { "content-type": "application/json" },
 *     body: JSON.stringify({ email }),
 *   });
 *   if (!res.ok) throw new Error("waitlist_failed");
 */
export async function submitWaitlistEmail(
  email: string,
): Promise<{ mode: "local"; email: string; persisted: boolean; duplicate: boolean }> {
  const existing = readLocalWaitlist();
  const duplicate = existing.includes(email);
  const next = duplicate ? existing : [...existing, email];
  const persisted = duplicate ? true : writeLocalWaitlist(next);
  return { mode: "local", email, persisted, duplicate };
}

const form = document.querySelector<HTMLFormElement>("#waitlist-form");
const input = document.querySelector<HTMLInputElement>("#waitlist-email");
const button = form?.querySelector<HTMLButtonElement>("button[type='submit']");
const statusEl = document.querySelector<HTMLElement>("#waitlist-status");

function setStatus(message: string, tone: "idle" | "ok" | "err") {
  if (!statusEl) return;
  statusEl.textContent = message;
  if (tone === "idle") {
    delete statusEl.dataset.tone;
  } else {
    statusEl.dataset.tone = tone;
  }
}

const saved = readLocalWaitlist();
const lastSaved = saved[saved.length - 1];
if (lastSaved) {
  setStatus(`Saved ${lastSaved} in this browser — waitlist DB connects later.`, "ok");
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!input) return;

  const email = normalizeWaitlistEmail(input.value);
  if (!email) {
    setStatus("Enter a valid email address first.", "err");
    input.focus();
    return;
  }

  if (button) button.disabled = true;
  try {
    const result = await submitWaitlistEmail(email);
    input.value = "";
    if (!result.persisted) {
      setStatus(`Got ${result.email} — browser storage is blocked, DB hookup coming next.`, "ok");
    } else if (result.duplicate) {
      setStatus(`${result.email} is already saved in this browser — waitlist DB connects later.`, "ok");
    } else {
      setStatus(`Saved ${result.email} in this browser — waitlist DB connects later.`, "ok");
    }
  } catch {
    setStatus("Could not save right now. Try again in a moment.", "err");
  } finally {
    if (button) button.disabled = false;
  }
});
