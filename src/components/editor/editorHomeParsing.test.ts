import { describe, expect, it } from "vitest";
import { readHomeTapConfig } from "./editorHomeParsing";

describe("readHomeTapConfig", () => {
  it("migrates legacy websites into frontend profile", () => {
    const raw = JSON.stringify({
      websites: [{ id: "custom", title: "Example", url: "https://example.com" }],
      fileShortcuts: [],
      tabShortcuts: [],
    });
    const config = readHomeTapConfig(raw);
    expect(config.activeProfileId).toBe("frontend");
    expect(config.profileRegistered).toBe(true);
    expect(config.siteIcons).toEqual({});
    const frontend = config.profiles.find((p) => p.id === "frontend");
    expect(frontend?.pinnedSites.some((s) => s.url === "https://example.com")).toBe(true);
  });

  it("reads profile-aware config", () => {
    const raw = JSON.stringify({
      activeProfileId: "designer",
      profiles: [
        {
          id: "designer",
          pinnedSites: [{ id: "figma", title: "Figma", url: "https://figma.com" }],
          hiddenSiteKeys: ["dribbble.com"],
          mixGlobalStats: true,
        },
      ],
      siteIcons: { "figma.com": "data:image/png;base64,abc" },
      fileShortcuts: [],
      tabShortcuts: [],
    });
    const config = readHomeTapConfig(raw);
    expect(config.activeProfileId).toBe("designer");
    expect(config.siteIcons["figma.com"]).toBe("data:image/png;base64,abc");
    expect(config.profiles.find((p) => p.id === "general")).toBeTruthy();
  });
});
