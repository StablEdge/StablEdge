import { SITE_FAVICON_CACHE_MAX_ENTRIES } from "../../features/chat/markdown-links/constants";
import { LruMap } from "../../features/workspace-cache";
import { fetchBrowserFavicon } from "../../stores/browserTabManager";

/**
 * 抓取失败（`null`）结果的缓存有效期。失败多半由网络环境造成（反爬 403、超时、
 * 公共图标服务不可达），用户切换网络或代理后应能恢复，不必重启应用；
 * 又不能每次重渲都重抓，所以只在过期后的下一次挂载时重试。
 */
export const SITE_FAVICON_FAILURE_TTL_MS = 5 * 60 * 1000;

type SiteFaviconEntry = { icon: string | null; at: number };

/**
 * 对话网址的站点图标，按 origin 缓存在内存里：一段长对话里同一个站点可能出现上百次，
 * 每次重渲都去宿主出网抓一遍会把列表拖卡。只把 origin 交给宿主，不带具体页面路径。
 * 抓到的图标不过期；失败结果按 {@link SITE_FAVICON_FAILURE_TTL_MS} 过期，之后的挂载会重抓。
 * 结果最多留 {@link SITE_FAVICON_CACHE_MAX_ENTRIES} 个 origin（按最近使用淘汰）；在途请求只在抓取期间登记。
 */
const inflight = new Map<string, Promise<string | null>>();
const resolved = new LruMap<string, SiteFaviconEntry>(SITE_FAVICON_CACHE_MAX_ENTRIES);

function isExpiredFailure(entry: SiteFaviconEntry): boolean {
  return entry.icon === null && Date.now() - entry.at >= SITE_FAVICON_FAILURE_TTL_MS;
}

export function siteOrigin(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** 已抓到的结果（同步读取，避免已缓存的图标挂载时先闪一下地球）；未抓过返回 undefined。 */
export function cachedSiteFavicon(origin: string): string | null | undefined {
  const entry = resolved.get(origin);
  if (!entry) return undefined;
  if (!isExpiredFailure(entry)) return entry.icon;
  resolved.delete(origin);
  return undefined;
}

export function loadSiteFavicon(origin: string): Promise<string | null> {
  const entry = resolved.get(origin);
  if (entry && !isExpiredFailure(entry)) return Promise.resolve(entry.icon);
  if (entry) resolved.delete(origin);
  let pending = inflight.get(origin);
  if (!pending) {
    pending = fetchBrowserFavicon(`${origin}/`)
      .then((icon) => {
        resolved.set(origin, { icon, at: Date.now() });
        return icon;
      })
      .finally(() => inflight.delete(origin));
    inflight.set(origin, pending);
  }
  return pending;
}

/** 当前缓存的 origin 数（单测用）。 */
export function siteFaviconCacheSizeForTest(): number {
  return resolved.size;
}

/** 站点名称：主机名去掉 `www.`。 */
export function siteName(href: string): string {
  try {
    return new URL(href).hostname.replace(/^www\./i, "");
  } catch {
    return href;
  }
}

export function __resetSiteFaviconCacheForTests(): void {
  inflight.clear();
  resolved.clear();
}
