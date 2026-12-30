// Minimal landing page: stamps the footer year and wires the waitlist form
// through the pure helper in waitlist.ts (honest server-backed outcomes only).

import { normalizeWaitlistEmail, submitWaitlistEmail } from "./waitlist.js";

const yearEl = document.querySelector<HTMLElement>("[data-year]");
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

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

setStatus("", "idle");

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
    if (result.ok) {
      input.value = "";
      setStatus(
        result.duplicate
          ? `${result.email} is already on the waitlist.`
          : `You're on the waitlist — ${result.email} saved.`,
        "ok",
      );
    } else {
      setStatus(result.message, "err");
    }
  } finally {
    if (button) button.disabled = false;
  }
});
