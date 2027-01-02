# Obscura (`h4ckf0r0day/obscura`) — Optional Headless Browser Research

**Status:** Research — **Optional / Deferred** (tracked in [docs/roadmap.md](../../docs/roadmap.md) under *Optional / Deferred Pipeline*)  
**Date:** 2027-01-02  
**Repo:** `https://github.com/h4ckf0r0day/obscura`  
**License:** **Apache-2.0** (compatible; zero AGPL-3.0 risk; engine stays open-source per README)  
**Snapshot:** ~47,945 stars, 3,952 forks, latest release `v0.3.0` (2026-12-27), Rust

---

## 1. Summary

Obscura is a lightweight headless browser engine written in **Rust** using **V8** for JavaScript execution, exposing a **Chrome DevTools Protocol (CDP)** endpoint (compatible with `playwright-core` and `puppeteer-core`) plus a built-in **MCP server** mode — with **no Chromium process** or Node.js dependency.

- **Native rendering:** CSS layout/paint, viewport & full-page screenshots, activity-driven CDP screencasting, and raster PDF export.
- **Experimental WebGL 1:** Separate Linux x86-64 preview archive requiring `bubblewrap` and unprivileged user namespaces.
- **Build variants:** default (rendering, no stealth), `-stealth` (stealth transport / anti-detect), `-no-render`, and `-no-render-stealth` across Linux (`x86_64`/`aarch64`), macOS (`x86_64`/`aarch64`), and Windows (`x86_64`).
- **Auth & local dev:** Supports `OBSCURA_CDP_TOKEN` for CDP server auth.
- **Benchmark claim (vendor README):** Crawling 997 pages in `4.67 s` vs. Lightpanda (`7.40 s`) and Chrome (`35.70 s`). (Verify independently before relying on numbers.)

---

## 2. Comparison vs. Noodlecup (`@noodlecup/browser`)

| Capability | Obscura | Noodlecup (`@noodlecup/browser`) |
|---|---|---|
| **JS-capable engine** | Rust + V8 (no Chromium) | Real Chrome / Chromium (`ManagedCdpDriver`), Electron `WebContentsView`, optional MV3 extension bridge |
| **Low-RAM static fetch** | Built-in Rust engine | Static fetch + HTML→Markdown/text/structured extraction (`web/fetch.ts`, `extract.ts`) — no JS without Chrome |
| **CDP / Playwright control** | Exposes CDP server | Connects over CDP + `browser_run_playwright` |
| **MCP tools** | Built-in MCP server | **27** built-in tools (`mcp-server.ts`) incl. `@eN` refs, a11y, perf, WebMCP, console/network, takeover |
| **Screenshots & PDF** | Native screenshot, screencast, raster PDF | CDP screenshots (`browser_screenshot`, `browser_preview_verify`); no Chromium-free PDF export |
| **Anti-bot / stealth** | `-stealth` builds + fingerprint options | None |
| **Parallel scrape pool** | `obscura-worker` pool | None |
| **Live interactive UI / takeover** | Headless only | Electron right-panel Browser tab + `browser_request_takeover` + real Chrome profile + domain/risk policy |

---

## 3. Verdict

For Noodlecup, Obscura is strictly a **performance & memory boost for headless background JS work** — **not** a core capability gap or a replacement for real Chromium / Electron `WebContentsView`.

**Tradeoff:** Obscura is not full Blink/Chromium. Complex SPAs, pixel-accurate visual QA, WebGL 2, browser extensions, and live human takeover must stay on Electron `WebContentsView` / real Chrome.

---

## 4. Trigger Criteria (When to Implement)

Implement **only** when one or more of the following happens in real usage:
1. Heavy JS-rendered background scraping/fetching hits headless Chromium RAM or cold-start limits.
2. We need a concurrent batch-scraping worker pool inside `@noodlecup/browser`.
3. Users explicitly ask for Chromium-free raster PDF export or optional `-stealth` transport.

---

## 5. Future Integration Design (Clean-Room, Optional)

If triggered, write `docs/obscura-driver-blueprint.md` before coding:
1. **Binary detection (`packages/browser/src/obscura-detect.ts`):** Detect optional user-installed `obscura` binary on `PATH` / configured path (never bundle silently by default).
2. **Driver adapter (`packages/browser/src/obscura-driver.ts`):** Register behind existing `BrowserDriverRegistry` (`packages/browser/src/driver-registry.ts`) as an **opt-in** headless driver (`mode: "obscura"`), reusing `ManagedCdpDriver` CDP logic where compatible.
3. **Security & defaults:**
   - Loopback-only bind (`127.0.0.1`) with ephemeral random `OBSCURA_CDP_TOKEN` passed via env (never logged, never in CLI args).
   - Same `BrowserPolicy` host/SSRF/domain checks as existing drivers (`packages/browser/src/policy.ts`).
   - Keep `obscura` disabled by default; explicit fallback to Chromium when a page fails fidelity checks or requires takeover.
4. **Tests:** Unit tests with a fake CDP/process seam (no network required) + opt-in `NOODLECUP_LIVE_SMOKE=1` smoke check.
