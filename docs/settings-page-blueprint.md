# Cleaner Settings Page Blueprint

## Goal
Replace the crowded single-scroll `ProvidersView` screen with a calm, BB-style **2-pane Settings Page** whose left navigation sidebar **inherits the exact same `w-[260px]` width as the thread panel (`Sidebar.tsx`)**, containing **only** these 6 sections:

1. **General**
2. **Providers**
3. **Appearance**
4. **Keyboard**
5. **Updates**
6. **Help & Community**

## Strict Project Rules
- **Zero duplication & pure components:**
  - Extract a single shared sidebar-width constant **`SIDEBAR_WIDTH_CLASS = "w-[260px]"`** (e.g. in `apps/console/src/lib/layout.ts`) — or use the exact `w-[260px]` shared token so the Settings side panel and thread panel always match!
  - **Reuse** existing `<ProviderIcon>`, `<AddAccountWizard>`, `<StatusDot>`, `<TtsSettingsSection>`, `parseQuota`, `readRailPrefs` / `writeRailPrefs`, `NOODLECUP_VERSION` (from `@noodlecup/domain`).
  - Zero hardcoded hex colors — strict 3-tone zinc OKLCH tokens (`950` workspace, `900` chrome, `850` borders).
- **Zero overlap with parallel agent (`thr_3kr82p5psn`):**
  - Do **NOT** edit `App.tsx`, `Sidebar.tsx`, `ActivityRail.tsx`, `WorkspaceTopBar.tsx`, `RightPanel.tsx`, `Timeline.tsx`, or any backend/domain/db files!
  - Keep `ProvidersView.tsx`'s **exact existing prop signature** and have it render `<SettingsView {...props} />` (defaulting to `"general"` or `"providers"`? Default to **`"providers"`** when opened from the existing `"Providers"` button, OR `"general"` — let's default to `"general"` with an optional `initialSection?: SettingsSectionId` prop so future callers can deep-link straight to `"providers"`!).

## Layout (`apps/console/src/components/settings/SettingsView.tsx`)
```text
┌──────────────────────┬────────────────────────────────────────────────┐
│ Settings Panel       │ Section Content (zinc-950, max-w-3xl, p-6)     │
│ w-[260px] (zinc-900) │                                                │
│ border-r (zinc-850)  │  <Title & 1-line subtitle>                     │
├──────────────────────┤                                                │
│ ← Back to workspace  │  Clean grouped cards (zinc-900, zinc-850       │
│                      │  borders, generous spacing)                    │
│  Settings            │                                                │
│  • General           │                                                │
│  • Providers         │                                                │
│  • Appearance        │                                                │
│  • Keyboard          │                                                │
│  • Updates           │                                                │
│  • Help & Community  │                                                │
└──────────────────────┴────────────────────────────────────────────────┘
```

## Exact 6 Sections (`apps/console/src/components/settings/`)
1. **`GeneralSection.tsx` (`General`):**
   - **Startup module** selector (`Home`, `Chat`, `Dashboard`, `Last active`) backed by `readRailPrefs()` / `writeRailPrefs()`.
   - **Text-to-Speech** card reusing **`<TtsSettingsSection />`** cleanly (no duplicated TTS controls!).
   - **Secret storage backend** read-only info row showing `secretBackend` honestly (e.g. `encrypted-file` or OS keychain).
2. **`ProvidersSection.tsx` (`Providers`):**
   - Clean extracted provider cards & management logic moved directly from `ProvidersView.tsx` (`Add Account` button opening `<AddAccountWizard>`, `<ProviderIcon>`, `<StatusDot>`, `EnvVarEditor`, `DefaultModelEditor`, quota summary, Refresh / Re-auth / Delete with 409 cascade confirm). Zero duplicated code!
3. **`AppearanceSection.tsx` (`Appearance`):**
   - **Theme mode** selector cards (`Dark` — 3-tone zinc 950/900/850, `Light` — mirrored off-white), wired to `theme` / `onToggleTheme`.
   - **Activity rail badges** toggle (`showBadges` in `readRailPrefs()` / `writeRailPrefs()`).
   - Quiet note describing the 3-tone zinc surface hierarchy.
4. **`KeyboardSection.tsx` (`Keyboard`):**
   - Clean read-only shortcut reference table using styled `<kbd>` pills:
     - `Ctrl/Cmd + 1..5` — Switch visible activity rail module
     - `Ctrl/Cmd + B` — Toggle thread sidebar
     - `Ctrl/Cmd + J` — Toggle docked right panel
     - `Enter` — Send message
     - `Shift + Enter` — Insert newline
     - `Esc` — Close dialogs / fullscreen diagram
5. **`UpdatesSection.tsx` (`Updates`):**
   - Displays current version (`NOODLECUP_VERSION` from `@noodlecup/domain`).
   - Honest status card: `"Automatic update checks are not configured yet. Pull the latest changes from origin/main and rebuild to update."` (Never fabricates an update check or fake "Up to date!" timestamp.)
6. **`HelpSection.tsx` (`Help & Community`):**
   - Clean link cards:
     - **Source Repository** — `https://github.com/chromecodes/noodlecup`
     - **Report an Issue** — `https://github.com/chromecodes/noodlecup/issues`
     - **Local Docs & Handover Guide** — points to `docs/agent-history/README.md` and `docs/agent-history/handover-and-architecture.md` with subtle copyable path via `<CopyButton>`.

## Data-Driven Section Registry
Define `SETTINGS_SECTIONS` array (`{ id, label, description, icon }`) in `apps/console/src/components/settings/sections.ts` (zero `if/else` nav sprawl!).

## Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `grep -rn '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/settings apps/console/src/components/ProvidersView.tsx` (must be empty)
- Verify `SettingsView` left panel uses `w-[260px]` (matching `Sidebar.tsx`).
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
