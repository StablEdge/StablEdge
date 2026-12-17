import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import enEditor from "../../i18n/locales/en-US/editor.json";
import zhEditor from "../../i18n/locales/zh-CN/editor.json";
import {
  DEFAULT_BROWSER_IDENTITY_ID,
  browserIdentityDisplayName,
} from "./browserIdentityConstants";
import { SEARCH_ENGINES } from "./constants";
import { searchEngineLabel } from "./searchEngineDisplay";

/** 从扁平语言包取值的最小 t：键不存在时回退 defaultValue。 */
function fakeT(bundle: Record<string, string>): TFunction {
  const lookup = (key: string, opts?: { defaultValue?: string }) =>
    bundle[key] ?? opts?.defaultValue ?? key;
  return lookup as unknown as TFunction;
}

const engine = (id: string) => {
  const found = SEARCH_ENGINES.find((e) => e.id === id);
  if (!found) throw new Error(`missing engine ${id}`);
  return found;
};

describe("searchEngineLabel（U-17）", () => {
  it("百度按界面语言取名", () => {
    expect(searchEngineLabel(engine("baidu"), fakeT(enEditor))).toBe("Baidu");
    expect(searchEngineLabel(engine("baidu"), fakeT(zhEditor))).toBe("百度");
  });

  it("Google、Bing 直接用品牌名", () => {
    const t = fakeT(enEditor);
    expect(searchEngineLabel(engine("google"), t)).toBe(engine("google").label);
    expect(searchEngineLabel(engine("bing"), t)).toBe(engine("bing").label);
  });
});

describe("browserIdentityDisplayName（U-17）", () => {
  it("默认身份忽略落盘名，显示当前语言文案", () => {
    expect(
      browserIdentityDisplayName({ id: DEFAULT_BROWSER_IDENTITY_ID, name: "默认身份" }, "Default"),
    ).toBe("Default");
  });

  it("其他身份显示用户起的名字", () => {
    expect(browserIdentityDisplayName({ id: "work", name: "工作" }, "Default")).toBe("工作");
  });
});
