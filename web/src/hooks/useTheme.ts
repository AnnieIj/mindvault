import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

const STORAGE_KEY = "mindvault-theme";

function getInitialTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

/**
 * Tracks the active light/dark theme, applies it to the document root (so
 * Tailwind's `dark:` variants take effect), and persists the user's choice to
 * localStorage so it survives a reload. Cross-tab sync is handled via the
 * storage event so all open MindVault tabs stay in sync.
 */
export function useTheme(): { theme: Theme; toggleTheme: () => void } {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  // Apply theme class and persist whenever theme changes.
  useEffect(() => {
    applyTheme(theme);
    localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  // Cross-tab sync: when another tab writes a new theme to localStorage, pick
  // it up and apply it here without a page reload.
  useEffect(() => {
    function handleStorageChange(event: StorageEvent) {
      if (event.key !== STORAGE_KEY) return;
      const next = event.newValue;
      if (next === "light" || next === "dark") {
        setTheme(next);
      }
    }

    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, []);

  const toggleTheme = () => setTheme((prev) => (prev === "dark" ? "light" : "dark"));

  return { theme, toggleTheme };
}
