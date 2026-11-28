import type { ThemeMode } from "./storage";

export function applyThemeMode(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "dark") {
    root.classList.add("dark");
  } else if (mode === "light") {
    root.classList.remove("dark");
  } else {
    const prefersDark =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    root.classList.toggle("dark", Boolean(prefersDark));
  }
}

export function subscribeSystemTheme(mode: ThemeMode): () => void {
  applyThemeMode(mode);
  if (mode !== "system" || typeof window === "undefined" || !window.matchMedia) {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => applyThemeMode("system");
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
