---
name: noodlecup-browser
description: Inspect live pages with compact DOM snapshots, computed styles, console/network errors, screenshots, WebMCP page tools, and Playwright via the noodlecup-browser MCP tools.
---

# Noodlecup Browser Playbook

Use the cheapest, highest-signal tool for the question:

1. **Public docs or pages (no login/JS state needed):** Call `web_search` or `web_fetch` first — faster and avoids launching Chromium.
2. **Structure & interaction:** Call `browser_open` → `browser_snapshot` (`compact:true` returns token-tight `@e1`, `@e2` refs; non-compact keeps `e1`, `e2`) → `browser_click` / `browser_type` / `browser_select`. Prefer refs over coordinates. Refs are invalidated on navigation — take a fresh snapshot instead of reusing stale refs.
3. **Page-exposed tools:** Call `browser_webmcp_list` to see WebMCP tools via `navigator.modelContext` (honest empty list when unsupported), then `browser_webmcp_call` to invoke one by `name` with `args`.
4. **Debugging broken UI or styling:**
   - Runtime errors: `browser_console_logs` and `browser_network_errors`.
   - Layout/theme/CSS bugs: `browser_computed_styles` on the exact selector.
5. **Visual & Perf verification:** After editing frontend UI, call `browser_preview_verify` before finishing (reload + desktop/mobile + dark/light + overflow + console/network errors in one call). Call `browser_a11y_audit` for quick accessibility/tap-target checks, and `browser_perf_metrics` for honest Navigation Timing, TTFB, LCP/CLS (when supported), and resource transfer stats. Use `browser_screenshot` only for ad-hoc spot checks.
6. **Multi-step assertions:** Use `browser_run_playwright` when chaining several interactions and checks in one round-trip.
7. **Human gates (login, 2FA, CAPTCHA):** Stop and call `browser_request_takeover` — never try to bypass verification gates.
