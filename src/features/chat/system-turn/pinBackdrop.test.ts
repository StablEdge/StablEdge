import resolveConfig from "tailwindcss/resolveConfig";
import { describe, expect, it } from "vitest";
import tailwindConfig from "../../../../tailwind.config";
import { PIN_BACKDROP_CLASS } from "./constants";

/** 取 `bg-<颜色>` 里的颜色名（去掉变体前缀和 /透明度）。 */
function backgroundColorNames(classes: string): string[] {
  return classes
    .split(/\s+/)
    .map((cls) => cls.split(":").pop() ?? "")
    .filter((cls) => cls.startsWith("bg-"))
    .map((cls) => cls.slice("bg-".length).split("/")[0]!);
}

describe("吸顶遮罩底色（U-06）", () => {
  it("底色和下方遮罩都用 Tailwind 里存在的颜色，否则不生成样式、透出正文", () => {
    const colors = resolveConfig(tailwindConfig).theme.colors as unknown as Record<string, unknown>;
    const names = backgroundColorNames(PIN_BACKDROP_CLASS);
    expect(names.length).toBe(2);
    const resolveColor = (name: string): unknown => {
      const direct = colors[name];
      if (typeof direct === "string") return direct;
      if (direct && typeof direct === "object") return (direct as Record<string, unknown>).DEFAULT;
      const [group, ...rest] = name.split("-");
      const nested = colors[group ?? ""];
      return nested && typeof nested === "object"
        ? (nested as Record<string, unknown>)[rest.join("-")]
        : undefined;
    };
    for (const name of names) {
      expect(resolveColor(name), `bg-${name}`).toBeTruthy();
    }
  });

  it("实底，不带透明度", () => {
    expect(PIN_BACKDROP_CLASS).not.toMatch(/bg-[\w-]+\/\d+/);
  });
});
