"use client";

import * as React from "react";

type ThemeSetting = "dark" | "light" | "system";
type ResolvedTheme = "dark" | "light";

interface ThemeContextValue {
  theme: ThemeSetting;
  resolvedTheme: ResolvedTheme;
  setTheme: (next: ThemeSetting) => void;
}

const STORAGE_KEY = "jee-duo-theme";

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

/**
 * Inline script string rendered by the Server Component root layout inside <head>
 * so the correct theme class is applied before first paint (no flash, no client-side
 * <script> element rendered by a React client component).
 */
export const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem('${STORAGE_KEY}')||'dark';var d=s==='system'?window.matchMedia('(prefers-color-scheme: dark)').matches:s!=='light';var r=document.documentElement;r.classList.toggle('dark',d);r.style.colorScheme=d?'dark':'light';}catch(e){document.documentElement.classList.add('dark');}})();`;

function resolve(setting: ThemeSetting): ResolvedTheme {
  if (setting === "system") {
    if (typeof window === "undefined") return "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return setting;
}

function applyToDocument(resolved: ResolvedTheme) {
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = React.useState<ThemeSetting>("dark");
  const [resolvedTheme, setResolvedTheme] = React.useState<ResolvedTheme>("dark");

  // Read persisted preference after mount via microtask to avoid synchronous setState in effect
  React.useEffect(() => {
    const id = setTimeout(() => {
      let stored: ThemeSetting = "dark";
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw === "light" || raw === "dark" || raw === "system") stored = raw;
      } catch {
        // storage unavailable
      }
      setThemeState(stored);
      const r = resolve(stored);
      setResolvedTheme(r);
      applyToDocument(r);
    }, 0);
    return () => clearTimeout(id);
  }, []);

  // Follow OS changes when "system" is selected
  React.useEffect(() => {
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      const r = resolve("system");
      setResolvedTheme(r);
      applyToDocument(r);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  const setTheme = React.useCallback((next: ThemeSetting) => {
    setThemeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // storage unavailable
    }
    const r = resolve(next);
    setResolvedTheme(r);
    applyToDocument(r);
  }, []);

  const value = React.useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = React.useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return ctx;
}
