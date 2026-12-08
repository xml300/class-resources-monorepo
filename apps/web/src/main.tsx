import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

const RELOAD_GUARD_KEY = "__app_asset_reload_ts__";
const RELOAD_COOLDOWN_MS = 15_000;
const VERSION_CHECK_MIN_INTERVAL_MS = 15_000;

function reloadOnceForNewBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || "0");
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    // ignore storage errors in private browsing
  }
  window.location.reload();
  return true;
}

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Unable to preload CSS/i.test(msg)
  );
}

// Recover cleanly if an already-open tab tries to load a deleted lazy chunk after a deploy
window.addEventListener("vite:preloadError", (event) => {
  const payload = (event as Event & { payload?: unknown }).payload;
  if (isChunkLoadError(payload) && reloadOnceForNewBuild()) {
    event.preventDefault();
  }
});

if (import.meta.env.PROD && typeof __APP_BUILD_ID__ === "string") {
  let lastCheckedAt = 0;

  const checkForNewBuild = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastCheckedAt < VERSION_CHECK_MIN_INTERVAL_MS) return;
    lastCheckedAt = now;
    try {
      const res = await fetch(`/version.json?t=${now}`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      if (!res.ok) return;
      const data = (await res.json()) as { buildId?: string };
      if (data.buildId && data.buildId !== __APP_BUILD_ID__) {
        reloadOnceForNewBuild();
      }
    } catch {
      // ignore transient offline/network errors
    }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void checkForNewBuild(false);
    }
  });

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      void checkForNewBuild(true);
    }
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
