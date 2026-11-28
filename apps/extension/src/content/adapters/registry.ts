import {
  PLATFORM_IDS,
  type PlatformAdapter,
  type PlatformId,
} from "@creatorflow/shared";
import { bilibiliAdapter } from "./bilibili";
import { channelsAdapter } from "./channels";
import { douyinAdapter } from "./douyin";
import { kuaishouAdapter } from "./kuaishou";
import { xiaohongshuAdapter } from "./xiaohongshu";

export const ADAPTER_REGISTRY: Record<PlatformId, PlatformAdapter> = {
  bilibili: bilibiliAdapter,
  douyin: douyinAdapter,
  xiaohongshu: xiaohongshuAdapter,
  channels: channelsAdapter,
  kuaishou: kuaishouAdapter,
};

export function getAdapter(id: PlatformId): PlatformAdapter {
  return ADAPTER_REGISTRY[id];
}

export function getAdapterForUrl(url: string): PlatformAdapter | null {
  if (!url) return null;
  for (const id of PLATFORM_IDS) {
    const adapter = ADAPTER_REGISTRY[id];
    if (adapter.matchUrl(url)) {
      return adapter;
    }
  }
  return null;
}

export function getAllAdapters(): PlatformAdapter[] {
  return PLATFORM_IDS.map((id) => ADAPTER_REGISTRY[id]);
}

export {
  bilibiliAdapter,
  channelsAdapter,
  douyinAdapter,
  kuaishouAdapter,
  xiaohongshuAdapter,
};
