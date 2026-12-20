# Fix Blueprint — Chat Onboarding & `+ New Thread` Redirect Bug

> Branch: `fix/chat-onboarding` (branched from `main` `1bd402d`).
> Trigger: Live testing after authenticating `Gravity782` (`antigravity`, `status: ready`) showed clicking `+ New Thread` silently jumped to `Providers & Accounts` with no visible message and no way to add a project there.

## Root Cause

1. In `apps/console/src/App.tsx`, `newThread()` checked `if (!project || !profile)` and unconditionally called `setView("providers")` — even when a ready profile already existed and only a **project** was missing (`projects` was `[]`).
2. `ProvidersView` never received or rendered the top-level `error` banner, and the Chat empty state (`!activeThread`) also dropped `error`.
3. `AddProjectForm` lived only inside the sidebar header, had no error handling, no `Enter` submit, no cancel button, and no prompt on the main empty state.
4. `fold()` contained a duplicate unreachable `case "thinking":` line under `case "status":`.

## Design of the Fix

- **Separate missing-project vs missing-profile flows in `newThread()`:**
  - `!profile` → open `ProvidersView` with a clear banner passed via `notice`/`initialError` so the user knows why they were taken there.
  - `!project` (with at least one profile present) → stay in Chat view, expand the sidebar if collapsed, open `AddProjectForm`, and display a clear inline notice in both the empty state and sidebar.
  - Both exist → prefer `activeThread.projectId` (fallback `projects[0]`) and ready profile (fallback `profiles[0]`), create the thread, select it, and clear any stale error.
- **Show errors everywhere:** render the dismissible error banner at the top of the main Chat pane (for both active-thread and empty-state views) and pass/display `notice` inside `ProvidersView`.
- **Self-contained `AddProjectForm`:** handle async errors inline, support `Enter` submit, add `Cancel` button, trim inputs cleanly, and also offer the form inline on the Chat empty state when `projects.length === 0`.
- **Clean up `fold()`:** remove duplicate unreachable `case "thinking":`.
- **No backend or schema changes** (preserves user's live `~/.noodlecup/noodlecup.db` and `Gravity782` profile untouched).
