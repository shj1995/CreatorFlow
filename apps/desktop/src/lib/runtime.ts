/**
 * Runtime utilities supporting BOTH Tauri v2 WKWebView and standard browser dev mode.
 */

export interface ConnectionConfig {
  baseUrl: string;
  apiKey: string;
}

export interface ServerInfo {
  baseUrl: string;
  port: number;
  apiKey?: string;
}

const STORAGE_BASE_URL = 'creatorflow.apiBaseUrl';
const STORAGE_API_KEY = 'creatorflow.apiKey';
const DEFAULT_BASE_URL = 'http://127.0.0.1:28650';

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export function loadStoredConnection(): ConnectionConfig {
  try {
    const baseUrl =
      localStorage.getItem(STORAGE_BASE_URL)?.trim().replace(/\/+$/, '') ||
      DEFAULT_BASE_URL;
    const apiKey = localStorage.getItem(STORAGE_API_KEY) ?? '';
    return { baseUrl, apiKey };
  } catch {
    return { baseUrl: DEFAULT_BASE_URL, apiKey: '' };
  }
}

export function saveStoredConnection(config: ConnectionConfig): void {
  try {
    const cleanUrl =
      config.baseUrl.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
    localStorage.setItem(STORAGE_BASE_URL, cleanUrl);
    localStorage.setItem(STORAGE_API_KEY, config.apiKey ?? '');
  } catch {
    // Ignore storage failures in restricted contexts
  }
}

export async function discoverServerConnection(): Promise<ConnectionConfig> {
  const stored = loadStoredConnection();
  if (!isTauriRuntime()) {
    return stored;
  }

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const info = await invoke<Record<string, unknown>>('get_server_info');
    if (info && typeof info === 'object') {
      const port = typeof info.port === 'number' ? info.port : 28650;
      const baseUrl =
        typeof info.baseUrl === 'string' && info.baseUrl
          ? info.baseUrl.replace(/\/+$/, '')
          : typeof info.apiUrl === 'string' && info.apiUrl
            ? info.apiUrl.replace(/\/+$/, '')
            : `http://127.0.0.1:${port}`;
      const apiKey =
        typeof info.apiKey === 'string' ? info.apiKey : stored.apiKey;
      return { baseUrl, apiKey };
    }
  } catch {
    // Fall back to stored or default URL if Tauri IPC isn't available yet
  }
  return stored;
}

export async function pickLocalMediaFile(
  kind: 'video' | 'image',
): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<string | null>('pick_media_file', { kind });
    return typeof result === 'string' && result.trim() ? result.trim() : null;
  } catch {
    return null;
  }
}

export async function revealViaTauri(path: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('reveal_in_finder', { path });
    return true;
  } catch {
    return false;
  }
}

export function buildWsUrl(baseUrl: string, apiKey?: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  const wsBase = clean
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://');
  const url = `${wsBase}/ws`;
  if (apiKey && apiKey.trim()) {
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}token=${encodeURIComponent(apiKey.trim())}`;
  }
  return url;
}

export function openExternalUrl(url: string): void {
  if (!url) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
