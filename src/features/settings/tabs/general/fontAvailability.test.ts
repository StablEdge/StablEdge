// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 假的 2D 上下文：只有 `installed` 里的字体排在字体串最前面时宽度才和泛称字体不同。 */
function fakeContext(installed: readonly string[]) {
  const ctx = {
    font: "",
    measureText: () => {
      const first = ctx.font
        .replace(/^72px\s+/, "")
        .split(",")[0]
        .trim();
      const name = first.replace(/^"|"$/g, "");
      return { width: installed.includes(name) ? 120 : 100 };
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

async function loadWith(ctx: CanvasRenderingContext2D | null) {
  vi.resetModules();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
  return import("./fontAvailability");
}

describe("fontAvailability", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("只检测具体字体：泛称、变量和自带的 HarmonyOS Sans 不算", async () => {
    const { concreteFontNames } = await loadWith(null);
    expect(concreteFontNames("'Inter', system-ui, sans-serif")).toEqual(["Inter"]);
    expect(concreteFontNames('var(--font-sans), "HarmonyOS Sans SC", ui-sans-serif')).toEqual([]);
    expect(concreteFontNames("SimSun, serif")).toEqual(["SimSun"]);
  });

  it("量不了时一律当作已安装，不误标", async () => {
    const { isFontStackInstalled } = await loadWith(null);
    expect(isFontStackInstalled("'PingFang SC', sans-serif")).toBe(true);
  });

  it("宽度和三种基准都一样就是没装；栈里任一具体字体装了就算装了", async () => {
    const { isFontStackInstalled } = await loadWith(fakeContext(["Microsoft YaHei"]));
    expect(isFontStackInstalled("'Microsoft YaHei', sans-serif")).toBe(true);
    expect(isFontStackInstalled("'PingFang SC', sans-serif")).toBe(false);
    expect(isFontStackInstalled('"PingFang SC", "Microsoft YaHei", sans-serif')).toBe(true);
    expect(isFontStackInstalled("system-ui, sans-serif")).toBe(true);
    expect(isFontStackInstalled(null)).toBe(true);
  });
});
