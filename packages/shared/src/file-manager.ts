const defaultUserAgent = (): string =>
  typeof navigator !== "undefined" ? navigator.userAgent : "";

/**
 * What the OS calls its file manager, for UI text around "reveal this file on disk".
 * Uses the user agent so it works synchronously in the desktop webview, the extension's
 * pages and its service worker.
 */
export function fileManagerName(userAgent: string = defaultUserAgent()): string {
  if (/Windows/i.test(userAgent)) return "资源管理器";
  if (/Mac/i.test(userAgent)) return "Finder";
  return "文件管理器";
}

// Space a Latin name off from surrounding CJK text ("Finder 定位"), but not a CJK one ("资源管理器定位").
const isLatin = (name: string) => /^[A-Za-z]/.test(name);

/** Label of the reveal-video action: "Finder 定位视频" / "资源管理器定位视频". */
export function revealVideoLabel(userAgent: string = defaultUserAgent()): string {
  const name = fileManagerName(userAgent);
  return isLatin(name) ? `${name} 定位视频` : `${name}定位视频`;
}

/** "在 Finder 中" / "在资源管理器中". */
export function inFileManager(userAgent: string = defaultUserAgent()): string {
  const name = fileManagerName(userAgent);
  return isLatin(name) ? `在 ${name} 中` : `在${name}中`;
}
