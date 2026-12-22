/**
 * Shared layout tokens for the console chrome.
 *
 * `SIDEBAR_WIDTH_CLASS` is the single source of truth for the 260px panel
 * width: the thread sidebar (`Sidebar.tsx`) and the Settings page's left
 * navigation pane both consume this token, so the two panels can never
 * drift apart. Keep in sync with the `w-[260px]` used in `Sidebar.tsx`.
 */
export const SIDEBAR_WIDTH_CLASS = "w-[260px]";
