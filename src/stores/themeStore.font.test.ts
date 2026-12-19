import { describe, expect, it } from "vitest";
import {
  FONT_DEFAULT_REVISION,
  FONT_DEFAULT_REVISION_KEY,
  FONT_FAMILY_OPTIONS,
  fontFamilyOptionsForHost,
  getLegacyDefaultFontFamily,
} from "./themeFonts";
import {
  FONT_FAMILY_HARMONY,
  getDefaultFontFamily,
  getFontFamilyValue,
  normalizePersistedFont,
  useThemeStore,
} from "./themeStore";

const WIN = "Win32";
const MAC = "MacIntel";

describe("字体偏好", () => {
  it("预设字体返回自己的字体栈", () => {
    expect(getFontFamilyValue("yahei")).toBe("'Microsoft YaHei', sans-serif");
    expect(getFontFamilyValue("system")).toBe("system-ui, sans-serif");
  });

  it("旧的手填自定义选项回到默认字体", () => {
    expect(normalizePersistedFont({ fontFamily: "custom" }, WIN)).toEqual({
      fontFamily: getDefaultFontFamily(),
      fontDefaultRevision: FONT_DEFAULT_REVISION,
    });
  });

  it("默认字体是鸿蒙；鸿蒙选项的取值是按界面语言切换的 --font-sans", () => {
    expect(getDefaultFontFamily()).toBe(FONT_FAMILY_HARMONY);
    expect(useThemeStore.getInitialState().fontFamily).toBe(FONT_FAMILY_HARMONY);
    expect(getFontFamilyValue(FONT_FAMILY_HARMONY)).toBe("var(--font-sans)");
  });

  it("「系统默认」仍是原来的系统字体栈，不含鸿蒙", () => {
    expect(getFontFamilyValue("system")).not.toContain("HarmonyOS");
  });

  it("0.4.5 之前的平台默认：macOS 苹方，其他系统思源黑体", () => {
    expect(getLegacyDefaultFontFamily(MAC)).toBe("pingfang");
    expect(getLegacyDefaultFontFamily(WIN)).toBe("noto");
    expect(getLegacyDefaultFontFamily("Linux x86_64")).toBe("noto");
  });

  it("外观默认跟随系统", () => {
    expect(useThemeStore.getInitialState().mode).toBe("system");
  });

  it("预设字体原样保留", () => {
    expect(normalizePersistedFont({ fontFamily: "yahei" }, WIN).fontFamily).toBe("yahei");
  });
});

describe("字体下拉按宿主系统列预设", () => {
  const keysOf = (current: string, linux: boolean) =>
    fontFamilyOptionsForHost(current, linux).map((option) => option.key);
  const allKeys = FONT_FAMILY_OPTIONS.map((option) => option.key);

  it("非 Linux：全部预设原样列出，含微软雅黑", () => {
    expect(keysOf("harmony", false)).toEqual(allKeys);
    expect(keysOf("yahei", false)).toEqual(allKeys);
  });

  it("Linux：不列微软雅黑，其它预设和顺序不变", () => {
    expect(keysOf("harmony", true)).toEqual(allKeys.filter((key) => key !== "yahei"));
  });

  it("Linux：存着的正是微软雅黑时照列，下拉能显示它的名字；存的值仍是合法预设", () => {
    expect(keysOf("yahei", true)).toEqual(allKeys);
    expect(normalizePersistedFont({ fontFamily: "yahei" }, "Linux x86_64").fontFamily).toBe(
      "yahei",
    );
  });
});

describe("默认字体一次性迁到鸿蒙", () => {
  it("没迁移过的旧默认值迁走：Windows 的 noto、mac 的 pingfang", () => {
    expect(normalizePersistedFont({ fontFamily: "noto" }, WIN).fontFamily).toBe("harmony");
    expect(normalizePersistedFont({ fontFamily: "pingfang" }, MAC).fontFamily).toBe("harmony");
  });

  it("不是本平台旧默认值的选择不迁", () => {
    expect(normalizePersistedFont({ fontFamily: "pingfang" }, WIN).fontFamily).toBe("pingfang");
    expect(normalizePersistedFont({ fontFamily: "noto" }, MAC).fontFamily).toBe("noto");
    expect(normalizePersistedFont({ fontFamily: "system" }, WIN).fontFamily).toBe("system");
  });

  it("迁移后写上版本号；已迁移过的用户再选旧默认值不会被二次迁走", () => {
    const first = normalizePersistedFont({ fontFamily: "noto" }, WIN);
    expect(first.fontDefaultRevision).toBe(FONT_DEFAULT_REVISION);
    const chosenAgain = { fontFamily: "noto", [FONT_DEFAULT_REVISION_KEY]: FONT_DEFAULT_REVISION };
    expect(normalizePersistedFont(chosenAgain, WIN).fontFamily).toBe("noto");
    const macAgain = { fontFamily: "pingfang", [FONT_DEFAULT_REVISION_KEY]: FONT_DEFAULT_REVISION };
    expect(normalizePersistedFont(macAgain, MAC).fontFamily).toBe("pingfang");
  });
});
