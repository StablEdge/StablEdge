import { describe, expect, it } from "vitest";
import {
  ISLAND_SIZE_METRICS,
  ISLAND_SIZE_NAMES,
  islandSizeSpec,
  PREF_KEY_ISLAND_ANCHOR,
  PREF_KEY_ISLAND_BROWSER_MODE,
  PREF_KEY_ISLAND_SIZE,
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_WORKSPACE,
  parseIslandAnchor,
  parseIslandBrowserMode,
  parseIslandSizeName,
  readIslandPrefs,
  serializeIslandAnchor,
} from "./islandPrefs";

describe("islandPrefs", () => {
  it("anchor round-trips and rejects garbage", () => {
    expect(parseIslandAnchor(serializeIslandAnchor({ x: 1800, y: 1000 }))).toEqual({
      x: 1800,
      y: 1000,
    });
    expect(parseIslandAnchor(undefined)).toBeNull();
    expect(parseIslandAnchor("not json")).toBeNull();
    expect(parseIslandAnchor('{"x":"a","y":2}')).toBeNull();
    expect(parseIslandAnchor('{"x":10.6,"y":20.2}')).toEqual({ x: 11, y: 20 });
  });

  it("reads defaults when nothing is set", () => {
    expect(readIslandPrefs({})).toEqual({
      workspaceUuid: null,
      threadId: null,
      anchor: null,
      size: "medium",
      browserMode: "hybrid",
    });
  });

  it("reads stored values and treats empty strings as unset", () => {
    expect(
      readIslandPrefs({
        [PREF_KEY_ISLAND_WORKSPACE]: "ws-1",
        [PREF_KEY_ISLAND_THREAD]: "",
        [PREF_KEY_ISLAND_ANCHOR]: '{"x":5,"y":6}',
        [PREF_KEY_ISLAND_SIZE]: "large",
        [PREF_KEY_ISLAND_BROWSER_MODE]: "userOnly",
      }),
    ).toEqual({
      workspaceUuid: "ws-1",
      threadId: null,
      anchor: { x: 5, y: 6 },
      size: "large",
      browserMode: "userOnly",
    });
  });

  it("falls back to defaults for unknown size / browser mode values", () => {
    expect(parseIslandSizeName("huge")).toBe("medium");
    expect(parseIslandSizeName(undefined)).toBe("medium");
    expect(parseIslandBrowserMode("agentOnly")).toBe("hybrid");
    expect(parseIslandBrowserMode(undefined)).toBe("hybrid");
  });

  it("keeps the orb window at least twice the ball so the halo is not clipped", () => {
    // 宿主的 ORB_SIZE 注释与 `island.css` 都依赖这条约定。
    for (const name of ISLAND_SIZE_NAMES) {
      const { ball, orb } = ISLAND_SIZE_METRICS[name];
      expect(orb).toBeGreaterThanOrEqual(ball * 2);
      expect(islandSizeSpec(name).orb).toBe(orb);
    }
  });
});
