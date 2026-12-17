import type { BrowserVisitStat } from "../../stores/browserHistoryStore";
import type { HomeWebsiteShortcut } from "./editorHomeConfig";
import { clusterLaunchUrl, siteClusterKey } from "./siteCluster";

export interface ClusterStat {
  siteKey: string;
  launchUrl: string;
  title: string;
  visitCount: number;
  typedCount: number;
  lastVisited: number;
}

const MS_PER_DAY = 86_400_000;

/** 将 URL 级统计聚合为 site cluster。 */
export function aggregateClusterStats(stats: readonly BrowserVisitStat[]): ClusterStat[] {
  const map = new Map<string, ClusterStat>();
  for (const row of stats) {
    const siteKey = siteClusterKey(row.url);
    if (!siteKey) continue;
    const existing = map.get(siteKey);
    const typedCount = row.typedCount ?? 0;
    if (!existing) {
      map.set(siteKey, {
        siteKey,
        launchUrl: clusterLaunchUrl(row.url),
        title: row.title,
        visitCount: row.visitCount,
        typedCount,
        lastVisited: row.lastVisited,
      });
      continue;
    }
    const useRow = row.lastVisited >= existing.lastVisited;
    map.set(siteKey, {
      siteKey: existing.siteKey,
      launchUrl: useRow ? clusterLaunchUrl(row.url) : existing.launchUrl,
      title: useRow ? row.title : existing.title,
      visitCount: existing.visitCount + row.visitCount,
      typedCount: existing.typedCount + typedCount,
      lastVisited: Math.max(existing.lastVisited, row.lastVisited),
    });
  }
  return [...map.values()];
}

function recencyScore(lastVisited: number, now: number): number {
  const ageDays = (now - lastVisited) / MS_PER_DAY;
  if (ageDays <= 1) return 1;
  if (ageDays <= 7) return 0.75;
  if (ageDays <= 30) return 0.45;
  if (ageDays <= 90) return 0.2;
  return 0.05;
}

function frequencyScore(visitCount: number): number {
  return Math.log2(visitCount + 1);
}

function profileBoost(siteKey: string, boostDomains: readonly string[]): number {
  if (boostDomains.length === 0) return 0;
  return boostDomains.some((d) => siteKey === d || siteKey.endsWith(`.${d}`)) ? 0.35 : 0;
}

/** 计算 cluster frecency 分数（越高越靠前）。 */
export function computeFrecencyScore(
  cluster: ClusterStat,
  now: number,
  boostDomains: readonly string[],
): number {
  const freq = frequencyScore(cluster.visitCount);
  const recency = recencyScore(cluster.lastVisited, now);
  const typed = Math.min(cluster.typedCount, 10) * 0.08;
  const boost = profileBoost(cluster.siteKey, boostDomains);
  return freq * 0.45 + recency * 0.35 + typed + boost;
}

function shortcutFromCluster(
  cluster: ClusterStat,
  siteIcons: Readonly<Record<string, string>>,
): HomeWebsiteShortcut {
  return {
    id: `stats-${cluster.siteKey}`,
    title: cluster.title || cluster.launchUrl,
    url: cluster.launchUrl,
    icon: siteIcons[cluster.siteKey],
  };
}

function shortcutFromPinned(
  site: HomeWebsiteShortcut,
  siteIcons: Readonly<Record<string, string>>,
): HomeWebsiteShortcut {
  const key = siteClusterKey(site.url);
  if (site.icon || !key || !siteIcons[key]) return site;
  return { ...site, icon: siteIcons[key] };
}

export interface RankHomeWebsitesInput {
  pinnedSites: readonly HomeWebsiteShortcut[];
  stats: readonly BrowserVisitStat[];
  hiddenSiteKeys: readonly string[];
  boostDomains: readonly string[];
  mixGlobalStats: boolean;
  siteIcons?: Readonly<Record<string, string>>;
  max: number;
  now?: number;
}

/** 固定项优先，再按 frecency 自动补位，按 cluster 去重。 */
export function rankHomeWebsites(input: RankHomeWebsitesInput): HomeWebsiteShortcut[] {
  const { pinnedSites, stats, hiddenSiteKeys, boostDomains, mixGlobalStats, max } = input;
  const siteIcons = input.siteIcons ?? {};
  const now = input.now ?? Date.now();
  const hidden = new Set(hiddenSiteKeys);
  const out: HomeWebsiteShortcut[] = [];
  const seen = new Set<string>();

  for (const site of pinnedSites) {
    const key = siteClusterKey(site.url);
    if (!key || hidden.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(shortcutFromPinned(site, siteIcons));
    if (out.length >= max) return out;
  }

  const ranked = mixGlobalStats
    ? aggregateClusterStats(stats)
        .filter((c) => !hidden.has(c.siteKey) && !seen.has(c.siteKey))
        .map((c) => ({ c, score: computeFrecencyScore(c, now, boostDomains) }))
        .sort((a, b) => b.score - a.score || b.c.lastVisited - a.c.lastVisited)
    : [];

  for (const { c } of ranked) {
    seen.add(c.siteKey);
    out.push(shortcutFromCluster(c, siteIcons));
    if (out.length >= max) return out;
  }
  return out;
}
