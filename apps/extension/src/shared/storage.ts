import {
  createDefaultExternalFieldMapping,
  createDefaultFillOptions,
  DEFAULT_ACCOUNT_ID,
  DEFAULT_API_BASE_URL,
  type CustomSelectorsMap,
  type ExternalApiConfig,
  type FillOptions,
  type PlatformId,
  type PlatformPublishState,
} from "@creatorflow/shared";

export type DataSourceMode = "local" | "external";
export type ThemeMode = "system" | "light" | "dark";

export interface ExtensionSettings {
  mode: DataSourceMode;
  localApiUrl: string;
  localApiKey: string;
  /** Bound CreatorFlow workspace account ID for this Chrome Profile */
  accountId: string;
  /** Display label of the bound account (synced from local desktop API or /pair page) */
  accountName: string;
  /** Keep a lightweight background runner WS connected so Desktop Publish Queue can dispatch jobs to this Chrome Profile */
  enableBackgroundRunner: boolean;
  externalApi: ExternalApiConfig;
  customSelectors: CustomSelectorsMap;
  fillOptions: FillOptions;
  tagPlacementOverridden?: boolean;
  /** When true (default), side panel is enabled only on the 5 supported creator sites and auto-hides elsewhere */
  autoHideSidePanel: boolean;
  theme: ThemeMode;
}

const SETTINGS_STORAGE_KEY = "creatorflow_ext_settings_v1";
const EXTERNAL_PUBLISH_STATES_KEY = "creatorflow_ext_publish_states_v1";
const SELECTED_WORK_ID_KEY = "creatorflow_ext_selected_work_id_v1";

export function createDefaultExtensionSettings(): ExtensionSettings {
  return {
    mode: "local",
    localApiUrl: DEFAULT_API_BASE_URL,
    localApiKey: "",
    accountId: DEFAULT_ACCOUNT_ID,
    accountName: "默认账号",
    enableBackgroundRunner: true,
    externalApi: {
      enabled: false,
      baseUrl: "",
      listEndpoint: "/works",
      method: "GET",
      authHeaderName: "Authorization",
      authHeaderValue: "",
      headers: {},
      mapping: createDefaultExternalFieldMapping(),
      autoSyncIntervalMins: 0,
    },
    customSelectors: {},
    fillOptions: createDefaultFillOptions(),
    tagPlacementOverridden: false,
    autoHideSidePanel: true,
    theme: "system",
  };
}

function mergeSettings(raw: Partial<ExtensionSettings> | undefined): ExtensionSettings {
  const defaults = createDefaultExtensionSettings();
  if (!raw || typeof raw !== "object") return defaults;

  const rawTagPlacement = raw.fillOptions?.tagPlacement;
  const tagPlacement =
    rawTagPlacement === "append_inline" ? "append_inline" : "append_newline";

  return {
    mode: raw.mode === "external" ? "external" : "local",
    localApiUrl:
      typeof raw.localApiUrl === "string" && raw.localApiUrl.trim()
        ? raw.localApiUrl.trim().replace(/\/+$/, "")
        : defaults.localApiUrl,
    localApiKey: typeof raw.localApiKey === "string" ? raw.localApiKey : defaults.localApiKey,
    accountId:
      typeof raw.accountId === "string" && raw.accountId.trim()
        ? raw.accountId.trim()
        : defaults.accountId,
    accountName:
      typeof raw.accountName === "string" && raw.accountName.trim()
        ? raw.accountName.trim()
        : defaults.accountName,
    enableBackgroundRunner: raw.enableBackgroundRunner !== false,
    externalApi: {
      ...defaults.externalApi,
      ...(raw.externalApi ?? {}),
      headers: {
        ...(defaults.externalApi.headers ?? {}),
        ...(raw.externalApi?.headers ?? {}),
      },
      mapping: {
        ...defaults.externalApi.mapping,
        ...(raw.externalApi?.mapping ?? {}),
      },
    },
    customSelectors: raw.customSelectors ? { ...raw.customSelectors } : {},
    fillOptions: {
      ...defaults.fillOptions,
      ...(raw.fillOptions ?? {}),
      tagPlacement,
    },
    tagPlacementOverridden: Boolean(raw.tagPlacementOverridden),
    autoHideSidePanel: raw.autoHideSidePanel !== false,
    theme: raw.theme === "light" || raw.theme === "dark" ? raw.theme : "system",
  };
}

export async function getExtensionSettings(): Promise<ExtensionSettings> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return createDefaultExtensionSettings();
  }
  const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  return mergeSettings(result[SETTINGS_STORAGE_KEY] as Partial<ExtensionSettings> | undefined);
}

export function isLocalQueryTarget(settings: ExtensionSettings): boolean {
  try {
    const u = new URL(settings.localApiUrl);
    return settings.mode === "local" && ["http:", "https:"].includes(u.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) &&
      !u.username && !u.password && !u.search && !u.hash && u.pathname === "/";
  } catch {
    return false;
  }
}

export async function saveExtensionSettings(
  patch: Partial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const current = await getExtensionSettings();
  const next = mergeSettings({
    ...current,
    ...patch,
    externalApi: patch.externalApi
      ? {
          ...current.externalApi,
          ...patch.externalApi,
          mapping: {
            ...current.externalApi.mapping,
            ...(patch.externalApi.mapping ?? {}),
          },
        }
      : current.externalApi,
    fillOptions: patch.fillOptions
      ? { ...current.fillOptions, ...patch.fillOptions }
      : current.fillOptions,
    customSelectors:
      patch.customSelectors !== undefined ? patch.customSelectors : current.customSelectors,
  });

  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  }
  return next;
}

export async function savePlatformCustomSelector(
  platform: PlatformId,
  fieldKey: string,
  selector: string,
): Promise<ExtensionSettings> {
  const current = await getExtensionSettings();
  const platformMap = { ...(current.customSelectors[platform] ?? {}) };
  const trimmed = selector.trim();
  if (trimmed) {
    platformMap[fieldKey] = trimmed;
  } else {
    delete platformMap[fieldKey];
  }
  return saveExtensionSettings({
    customSelectors: {
      ...current.customSelectors,
      [platform]: platformMap,
    },
  });
}

export function onExtensionSettingsChanged(
  callback: (settings: ExtensionSettings) => void,
): () => void {
  if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
    return () => {};
  }
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== "local") return;
    const change = changes[SETTINGS_STORAGE_KEY];
    if (change?.newValue) {
      callback(mergeSettings(change.newValue as Partial<ExtensionSettings>));
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export type ExternalPublishStatesMap = Record<string, Partial<Record<PlatformId, PlatformPublishState>>>;

export async function getExternalPublishStates(): Promise<ExternalPublishStatesMap> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return {};
  }
  const result = await chrome.storage.local.get(EXTERNAL_PUBLISH_STATES_KEY);
  const raw = result[EXTERNAL_PUBLISH_STATES_KEY];
  return raw && typeof raw === "object" ? (raw as ExternalPublishStatesMap) : {};
}

export async function saveExternalPublishState(
  workId: string,
  platform: PlatformId,
  state: PlatformPublishState,
): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  const all = await getExternalPublishStates();
  all[workId] = {
    ...(all[workId] ?? {}),
    [platform]: state,
  };
  await chrome.storage.local.set({ [EXTERNAL_PUBLISH_STATES_KEY]: all });
}

export async function getSelectedWorkId(): Promise<string | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  const result = await chrome.storage.local.get(SELECTED_WORK_ID_KEY);
  const val = result[SELECTED_WORK_ID_KEY];
  return typeof val === "string" && val.trim() ? val : null;
}

export async function saveSelectedWorkId(workId: string | null): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  if (workId && workId.trim()) {
    await chrome.storage.local.set({ [SELECTED_WORK_ID_KEY]: workId });
  } else {
    await chrome.storage.local.remove(SELECTED_WORK_ID_KEY);
  }
}

export function onSelectedWorkIdChanged(callback: (workId: string | null) => void): () => void {
  if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
    return () => {};
  }
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== "local") return;
    if (!(SELECTED_WORK_ID_KEY in changes)) return;
    const next = changes[SELECTED_WORK_ID_KEY]?.newValue;
    callback(typeof next === "string" && next.trim() ? next : null);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
