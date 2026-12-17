/**
 * 语言菜单的名字（`localeLabel.ts`）：本族文字画得出来就原样显示，画不出来退回英文名。
 * 试画函数注入进去，钉住判定规则；node 环境没有 canvas，默认试画一律算画得出来（显示不变）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { LOCALE_DISPLAY_NAMES, LOCALE_ENGLISH_NAMES, SUPPORTED_LOCALES } from "./constants";
import {
  canvasGlyphProbe,
  localeMenuLabel,
  resetGlyphProbeForTest,
  textRenders,
} from "./localeLabel";

/** 只认拉丁字母、西里尔字母和中日韩字符，模拟缺阿拉伯、孟加拉、泰文字体的系统。 */
const NO_AR_BN_TH = (char: string) => !/[\u0600-\u06ff\u0980-\u09ff\u0e00-\u0e7f]/u.test(char);

afterEach(() => {
  resetGlyphProbeForTest();
});

describe("textRenders", () => {
  it("字母全画得出来才算画得出来", () => {
    expect(textRenders("English", () => true)).toBe(true);
    expect(textRenders("ไทย", NO_AR_BN_TH)).toBe(false);
  });

  it("只看字母，空格和标点不参与判定", () => {
    const seen: string[] = [];
    textRenders("Bahasa Melayu (1)", (char) => {
      seen.push(char);
      return true;
    });
    expect(seen).not.toContain(" ");
    expect(seen).not.toContain("(");
    expect(seen).not.toContain("1");
  });

  it("有一个字母画不出来就算画不出来", () => {
    expect(textRenders("Aไ", NO_AR_BN_TH)).toBe(false);
  });
});

describe("localeMenuLabel", () => {
  it("字体齐全时每种语言都原样显示本族名字", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const native = LOCALE_DISPLAY_NAMES[locale];
      expect(localeMenuLabel(locale, native, () => true)).toBe(native);
    }
  });

  it("缺阿拉伯、孟加拉、泰文字体时这三行退回英文名，其余不变", () => {
    expect(localeMenuLabel("ar-EG", LOCALE_DISPLAY_NAMES["ar-EG"], NO_AR_BN_TH)).toBe("Arabic");
    expect(localeMenuLabel("bn-BD", LOCALE_DISPLAY_NAMES["bn-BD"], NO_AR_BN_TH)).toBe("Bengali");
    expect(localeMenuLabel("th-TH", LOCALE_DISPLAY_NAMES["th-TH"], NO_AR_BN_TH)).toBe("Thai");
    expect(localeMenuLabel("ja-JP", LOCALE_DISPLAY_NAMES["ja-JP"], NO_AR_BN_TH)).toBe("日本語");
    expect(localeMenuLabel("ru-RU", LOCALE_DISPLAY_NAMES["ru-RU"], NO_AR_BN_TH)).toBe("Русский");
  });

  it("英文名只用 ASCII，任何系统都画得出来", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(LOCALE_ENGLISH_NAMES[locale]).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it("拿不到 canvas 时默认试画按画得出来处理，显示不变", () => {
    expect(canvasGlyphProbe("ไ")).toBe(true);
    expect(localeMenuLabel("th-TH", LOCALE_DISPLAY_NAMES["th-TH"])).toBe("ไทย");
  });
});
