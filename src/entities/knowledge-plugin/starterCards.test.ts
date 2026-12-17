import { describe, expect, it } from "vitest";
import { PLUGIN_STARTER_CARDS_MAX, starterCardsSummary } from "./starterCards";

describe("starterCardsSummary", () => {
  it("没声明示例卡时为 null", () => {
    expect(starterCardsSummary({ contributions: {} })).toBeNull();
    expect(starterCardsSummary({ contributions: { starter_cards: [] } })).toBeNull();
    expect(starterCardsSummary(null)).toBeNull();
    expect(starterCardsSummary({ name: "plain" })).toBeNull();
  });

  it("静态卡按张数算，超过上限按上限算", () => {
    const cards = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: "x" }));
    expect(starterCardsSummary({ contributions: { starter_cards: cards(2) } })).toEqual({
      count: 2,
      dynamic: false,
    });
    expect(starterCardsSummary({ contributions: { starter_cards: cards(5) } })).toEqual({
      count: PLUGIN_STARTER_CARDS_MAX,
      dynamic: false,
    });
  });

  it("声明了 starter_provider 时张数随插件返回变化，按上限写「最多」", () => {
    const manifest = {
      contributions: { starter_provider: { worker: "main", method: "starter.list" } },
    };
    expect(starterCardsSummary(manifest)).toEqual({
      count: PLUGIN_STARTER_CARDS_MAX,
      dynamic: true,
    });
  });
});
