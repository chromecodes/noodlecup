import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { PairScreen } from "./components/mobile/PairScreen.js";
import { applyFontPrefsToRoot, readFontPrefs } from "./lib/fontPrefs.js";
import { normalizePairPath } from "./lib/mobile.js";
import { registerServiceWorker } from "./lib/mobileApi.js";
import { hasNativeConnection, isCapacitorNative } from "./lib/mobileConnection.js";
import "./index.css";

function RootRouter() {
  const isNative = isCapacitorNative();
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [nativeConnected, setNativeConnected] = useState(() => !isNative || hasNativeConnection());

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Register SW on secure/loopback http(s) origins only (never Electron file:// or Capacitor native).
  useEffect(() => {
    if (isNative) return;
    if (window.location.protocol === "https:" || window.location.protocol === "http:") {
      void registerServiceWorker();
    }
  }, [isNative]);

  if (normalizePairPath(pathname) || (isNative && !nativeConnected)) {
    return (
      <PairScreen
        onPaired={() => {
          setNativeConnected(true);
          window.history.pushState(null, "", "/");
          setPathname("/");
        }}
      />
    );
  }

  return <App />;
}

const el = document.getElementById("root");
if (!el) throw new Error("missing #root");
// Apply persisted font prefs before first paint so the UI never flashes the
// wrong family/size/color (Settings → General → Fonts).
applyFontPrefsToRoot(readFontPrefs());
createRoot(el).render(
  <StrictMode>
    <RootRouter />
  </StrictMode>,
);
