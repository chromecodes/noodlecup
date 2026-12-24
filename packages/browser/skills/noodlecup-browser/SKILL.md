---
name: noodlecup-browser
description: Inspect live pages with DOM snapshots, computed styles, console/network errors, screenshots, and Playwright via the noodlecup-browser MCP tools.
---

# Noodlecup Browser Playbook

Use the cheapest, highest-signal tool for the question:

1. **Public docs or pages (no login/JS state needed):** Call `web_search` or `web_fetch` first — faster and avoids launching Chromium.
2. **Structure & interaction:** Call `browser_open` → `browser_snapshot` (gives stable refs `e1`, `e2`, …) → `browser_click` / `browser_type` / `browser_select`. Prefer refs over coordinates.
3. **Debugging broken UI or styling:**
   - Runtime errors: `browser_console_logs` and `browser_network_errors`.
   - Layout/theme/CSS bugs: `browser_computed_styles` on the exact selector.
4. **Visual verification:** After editing frontend UI, call `browser_preview_verify` before finishing (reload + desktop/mobile + dark/light + overflow + console/network errors in one call). Call `browser_a11y_audit` for quick accessibility/tap-target checks. Use `browser_screenshot` only for ad-hoc spot checks.
5. **Multi-step assertions:** Use `browser_run_playwright` when chaining several interactions and checks in one round-trip.
6. **Human gates (login, 2FA, CAPTCHA):** Stop and call `browser_request_takeover` — never try to bypass verification gates.
