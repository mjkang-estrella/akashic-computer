"use client";

import { useSyncExternalStore } from "react";

const key = "akashic:theme";
function subscribe(refresh: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== key) return;
    document.documentElement.dataset.theme = event.newValue === "dark" ? "dark" : "light";
    refresh();
  }
  window.addEventListener("storage", sync);
  window.addEventListener(key, refresh);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(key, refresh);
  };
}

export function ThemeButton() {
  const dark = useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.theme === "dark",
    () => false,
  );
  function toggle() {
    const theme = dark ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(key, theme);
    } catch {
      // akashic-allow-empty-catch: The selected theme still applies to this document.
    }
    window.dispatchEvent(new Event(key));
  }
  return (
    <button
      className="theme-switch"
      aria-label="Dark mode"
      title="Dark mode"
      aria-pressed={dark}
      onClick={toggle}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path fill="currentColor" d="M12 3a9 9 0 0 0 0 18Z" />
      </svg>
    </button>
  );
}
