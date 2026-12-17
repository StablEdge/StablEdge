import { beforeEach, describe, expect, it } from "vitest";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { pluginExamplePrefKey, pluginsTurnedOff, setPluginExamplePref } from "./examplePrefs";
import { starterCard } from "./pluginCardTestFixtures";
import {
  pluginCandidatesOf,
  pluginCardId,
  roundRobinPlugins,
  type PluginCandidateInput,
} from "./pluginCards";

const NOW = 1_000_000;

const input = (over: Partial<PluginCandidateInput> = {}): PluginCandidateInput => ({
  cards: [],
  enabled: true,
  pluginsOff: new Set(),
  hidden: new Set(),
  now: NOW,
  ...over,
});

const ids = (list: { id: string }[]) => list.map((item) => item.id);

describe("pluginCandidatesOf", () => {
  it("总开关关了一张不出", () => {
    const cards = [starterCard()];
    expect(pluginCandidatesOf(input({ cards, enabled: false }))).toEqual([]);
  });

  it("排除单独关掉的插件、藏掉的卡和已过期的动态卡", () => {
    const cards = [
      starterCard({ pluginId: "a", cardId: "1" }),
      starterCard({ pluginId: "a", cardId: "2", expiresAt: NOW }),
      starterCard({ pluginId: "a", cardId: "3", expiresAt: NOW + 1, source: "dynamic" }),
      starterCard({ pluginId: "b", cardId: "1" }),
      starterCard({ pluginId: "c", cardId: "1" }),
    ];
    const result = pluginCandidatesOf(
      input({ cards, pluginsOff: new Set(["b"]), hidden: new Set([pluginCardId("c", "1")]) }),
    );

    expect(ids(result)).toEqual([pluginCardId("a", "1"), pluginCardId("a", "3")]);
  });

  it("保持宿主排好的顺序（插件之间、插件内都不重排）", () => {
    const cards = [
      starterCard({ pluginId: "used", cardId: "1", pluginInstalledAt: 1 }),
      starterCard({ pluginId: "old", cardId: "2", pluginInstalledAt: 10 }),
      starterCard({ pluginId: "new", cardId: "1", pluginInstalledAt: 20 }),
      starterCard({ pluginId: "old", cardId: "1", pluginInstalledAt: 10 }),
    ];

    expect(ids(pluginCandidatesOf(input({ cards })))).toEqual([
      pluginCardId("used", "1"),
      pluginCardId("old", "2"),
      pluginCardId("new", "1"),
      pluginCardId("old", "1"),
    ]);
  });
});

describe("roundRobinPlugins", () => {
  const item = (pluginId: string, n: number) => ({ pluginId, id: `${pluginId}${n}` });

  it("每个插件轮流出一张，单个插件和合计都有上限", () => {
    const list = [item("a", 1), item("a", 2), item("a", 3), item("a", 4), item("b", 1)];

    expect(ids(roundRobinPlugins(list, 8, 3))).toEqual(["a1", "b1", "a2", "a3"]);
    expect(ids(roundRobinPlugins(list, 2, 3))).toEqual(["a1", "b1"]);
  });
});

describe("插件相关偏好", () => {
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
  });

  it("按插件关掉后能读出来，重新打开就不算关", () => {
    setPluginExamplePref("a", false);
    setPluginExamplePref("b", false);
    setPluginExamplePref("b", true);
    const values = useUiPreferences.getState().values;

    expect(values[pluginExamplePrefKey("a")]).toBe("0");
    expect([...pluginsTurnedOff(values)]).toEqual(["a"]);
  });
});
