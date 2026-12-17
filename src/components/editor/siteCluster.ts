/** 常见多级公共后缀（eTLD+1 计算用）。 */
const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.cn",
  "net.cn",
  "org.cn",
  "com.au",
  "co.jp",
  "co.kr",
  "com.br",
  "com.mx",
  "co.nz",
  "com.sg",
  "com.hk",
  "com.tw",
]);

/** 去掉 www. 并小写化 host。 */
export function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/**
 * 计算可注册域名（eTLD+1）作为 site cluster 主键。
 * 例：`stackoverflow.com`、`npmjs.com`、`example.co.uk`。
 */
export function registrableDomain(host: string): string {
  const h = normalizeHost(host);
  const parts = h.split(".").filter(Boolean);
  if (parts.length <= 1) return h;
  if (parts.length === 2) return h;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

/** 从 URL 提取 site cluster key；非 http(s) 返回 null。 */
export function siteClusterKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return registrableDomain(parsed.hostname);
  } catch {
    return null;
  }
}

/** 归一化 launch URL：保留 origin，去掉 path/query/hash。 */
export function clusterLaunchUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;
    return `${parsed.protocol}//${parsed.hostname}/`;
  } catch {
    return url;
  }
}

/** 两个 URL 是否属于同一 site cluster。 */
export function sameSiteCluster(a: string, b: string): boolean {
  const ka = siteClusterKey(a);
  const kb = siteClusterKey(b);
  return ka !== null && ka === kb;
}
