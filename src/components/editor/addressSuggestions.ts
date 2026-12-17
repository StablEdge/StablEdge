import type { BrowserHistoryEntry, BrowserVisitStat } from "../../stores/browserHistoryStore";
import type { HomeWebsiteShortcut } from "./editorHomeConfig";
import { aggregateClusterStats, computeFrecencyScore } from "./siteRanking";
import { siteClusterKey } from "./siteCluster";

export type AddressSuggestionSource = "pinned" | "stats" | "history";

export interface AddressSuggestion {
  url: string;
  title: string;
  siteKey: string;
  source: AddressSuggestionSource;
  visitCount?: number;
}

function matchesQuery(item: AddressSuggestion, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    item.url.toLowerCase().includes(q) ||
    item.title.toLowerCase().includes(q) ||
    item.siteKey.includes(q)
  );
}

export interface BuildAddressSuggestionsInput {
  query: string;
  pinnedSites: readonly HomeWebsiteShortcut[];
  stats: readonly BrowserVisitStat[];
  entries: readonly BrowserHistoryEntry[];
  boostDomains: readonly string[];
  limit: number;
  now?: number;
}

/** 主页地址栏与浏览器工具栏共用的下拉建议引擎。 */
export function buildAddressSuggestions(input: BuildAddressSuggestionsInput): AddressSuggestion[] {
  const { query, pinnedSites, stats, entries, boostDomains, limit } = input;
  const trimmed = query.trim();
  const now = input.now ?? Date.now();
  const out: AddressSuggestion[] = [];
  const seen = new Set<string>();

  const push = (item: AddressSuggestion) => {
    if (!matchesQuery(item, trimmed)) return;
    if (seen.has(item.siteKey)) return;
    seen.add(item.siteKey);
    out.push(item);
  };

  for (const site of pinnedSites) {
    const siteKey = siteClusterKey(site.url);
    if (!siteKey) continue;
    push({ url: site.url, title: site.title, siteKey, source: "pinned" });
    if (out.length >= limit) return out;
  }

  const ranked = aggregateClusterStats(stats)
    .map((c) => ({ c, score: computeFrecencyScore(c, now, boostDomains) }))
    .sort((a, b) => b.score - a.score || b.c.lastVisited - a.c.lastVisited);

  for (const { c } of ranked) {
    push({
      url: c.launchUrl,
      title: c.title,
      siteKey: c.siteKey,
      source: "stats",
      visitCount: c.visitCount,
    });
    if (out.length >= limit) return out;
  }

  for (const e of entries) {
    const siteKey = siteClusterKey(e.url);
    if (!siteKey) continue;
    push({ url: e.url, title: e.title, siteKey, source: "history" });
    if (out.length >= limit) return out;
  }

  return out;
}
