/**
 * 主题的品牌标志（`brand.logo`）登记处：应用内所有 StablEdge 标志（标题栏、空对话页、编辑器首页、
 * 关于页、登录页、启动画面）从这里取地址，没有就画官方标志。
 *
 * 两层：`account` 是当前账号生效的主题（SkinBridge 写），`login` 是设备级登录页主题
 * （登录页 / 启动画面写）。只收本窗口签发的 `blob:` 地址，别的一律当作没有。
 */
import { useSyncExternalStore } from "react";

export type BrandLogoLayer = "account" | "login";

const urls: Record<BrandLogoLayer, string | null> = { account: null, login: null };
const listeners = new Set<() => void>();

function accept(url: string | null | undefined): string | null {
  return typeof url === "string" && url.startsWith("blob:") ? url : null;
}

export function setBrandLogo(layer: BrandLogoLayer, url: string | null | undefined): void {
  const next = accept(url);
  if (urls[layer] === next) return;
  urls[layer] = next;
  for (const listener of listeners) listener();
}

export function getBrandLogo(layer: BrandLogoLayer): string | null {
  return urls[layer];
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 某一层的主题标志地址；没有时为 null（画官方标志）。 */
export function useBrandLogoUrl(layer: BrandLogoLayer = "account"): string | null {
  return useSyncExternalStore(
    subscribe,
    () => urls[layer],
    () => null,
  );
}
