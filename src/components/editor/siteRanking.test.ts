import { describe, expect, it } from "vitest";
import type { BrowserVisitStat } from "../../stores/browserHistoryStore";
import { aggregateClusterStats, computeFrecencyScore, rankHomeWebsites } from "./siteRanking";

function stat(
  url: string,
  visitCount: number,
  lastVisited: number,
  typedCount = 0,
): BrowserVisitStat {
  return { url, title: url, visitCount, lastVisited, typedCount };
}

describe("siteRanking", () => {
  it("aggregates urls into clusters", () => {
    const clusters = aggregateClusterStats([
      stat("https://stackoverflow.com/q/1", 3, 100),
      stat("https://www.stackoverflow.com/users/2", 2, 200),
    ]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.siteKey).toBe("stackoverflow.com");
    expect(clusters[0]?.visitCount).toBe(5);
  });

  it("prefers pinned over auto stats", () => {
    const now = Date.now();
    const cards = rankHomeWebsites({
      pinnedSites: [{ id: "gh", title: "GitHub", url: "https://github.com" }],
      stats: [stat("https://stackoverflow.com", 99, now)],
      hiddenSiteKeys: [],
      boostDomains: [],
      mixGlobalStats: true,
      max: 16,
      now,
    });
    expect(cards[0]?.title).toBe("GitHub");
    expect(cards.some((c) => c.url.includes("stackoverflow"))).toBe(true);
  });

  it("hydrates auto stats shortcuts from site icon cache", () => {
    const now = Date.now();
    const cards = rankHomeWebsites({
      pinnedSites: [],
      stats: [stat("https://example.com/page", 3, now)],
      hiddenSiteKeys: [],
      boostDomains: [],
      mixGlobalStats: true,
      siteIcons: { "example.com": "data:image/png;base64,abc" },
      max: 16,
      now,
    });
    expect(cards[0]?.icon).toBe("data:image/png;base64,abc");
  });

  it("applies profile boost", () => {
    const now = Date.now();
    const cluster = aggregateClusterStats([stat("https://figma.com/file/1", 2, now)])[0]!;
    const boosted = computeFrecencyScore(cluster, now, ["figma.com"]);
    const plain = computeFrecencyScore(cluster, now, []);
    expect(boosted).toBeGreaterThan(plain);
  });
});
