import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { applyFontPrefsToRoot, readFontPrefs } from "./lib/fontPrefs.js";
import "./index.css";

const el = document.getElementById("root");
if (!el) throw new Error("missing #root");
// Apply persisted font prefs before first paint so the UI never flashes the
// wrong family/size/color (Settings → General → Fonts).
applyFontPrefsToRoot(readFontPrefs());
createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
