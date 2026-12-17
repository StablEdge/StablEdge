import { describe, expect, it } from "vitest";
import {
  clusterLaunchUrl,
  registrableDomain,
  sameSiteCluster,
  siteClusterKey,
} from "./siteCluster";

describe("siteCluster", () => {
  it("normalizes www and path into same cluster", () => {
    const a = "https://www.stackoverflow.com/questions/123/foo";
    const b = "https://stackoverflow.com/users/456";
    expect(siteClusterKey(a)).toBe("stackoverflow.com");
    expect(siteClusterKey(b)).toBe("stackoverflow.com");
    expect(sameSiteCluster(a, b)).toBe(true);
  });

  it("handles multi-part public suffix", () => {
    expect(siteClusterKey("https://news.bbc.co.uk/world")).toBe("bbc.co.uk");
    expect(registrableDomain("shop.example.co.uk")).toBe("example.co.uk");
  });

  it("strips query and hash for launch url", () => {
    expect(clusterLaunchUrl("https://npmjs.com/package/react?activeTab=versions#readme")).toBe(
      "https://npmjs.com/",
    );
  });

  it("rejects non-http schemes", () => {
    expect(siteClusterKey("about:blank")).toBeNull();
    expect(siteClusterKey("file:///C:/test.html")).toBeNull();
  });
});
