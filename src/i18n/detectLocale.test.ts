import { describe, expect, it } from "vitest";

import { DEFAULT_LOCALE, LOCALE_PREF_SYSTEM, SUPPORTED_LOCALES } from "./constants";

import { detectLocale, readUiLocalePref } from "./detectLocale";

describe("detectLocale", () => {
  it("优先使用已存 pref", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(detectLocale(locale)).toBe(locale);
    }
  });

  it("system / 非法 pref 回退到 navigator 或默认", () => {
    // 固定成不支持的语言：否则结果取决于跑测试机器的系统语言（Linux 门禁容器 LANG 为空时是 en-US）。
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "sw-KE",
    });

    expect(detectLocale("system")).toBe(DEFAULT_LOCALE);

    expect(detectLocale("xx-XX")).toBe(DEFAULT_LOCALE);

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("无 pref 时英文 navigator 映射 en-US", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "en-GB",
    });

    expect(detectLocale()).toBe("en-US");

    expect(detectLocale("system")).toBe("en-US");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("zh-TW 映射 zh-TW；zh-HK / zh-HK-* 映射 zh-HK", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "zh-TW",
    });

    expect(detectLocale()).toBe("zh-TW");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "zh-HK",
    });

    expect(detectLocale()).toBe("zh-HK");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("es navigator 映射 es-ES", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "es-MX",
    });

    expect(detectLocale()).toBe("es-ES");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("de navigator 映射 de-DE", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "de-AT",
    });

    expect(detectLocale()).toBe("de-DE");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("ko navigator 映射 ko-KR", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "ko-KR",
    });

    expect(detectLocale()).toBe("ko-KR");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("ja navigator 映射 ja-JP", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "ja-JP",
    });

    expect(detectLocale()).toBe("ja-JP");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });

  it("th navigator 映射 th-TH", () => {
    const original = navigator.language;

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: "th-TH",
    });

    expect(detectLocale()).toBe("th-TH");

    Object.defineProperty(navigator, "language", {
      configurable: true,

      value: original,
    });
  });
});

describe("readUiLocalePref", () => {
  it("缺省或非法值视为 system", () => {
    expect(readUiLocalePref()).toBe(LOCALE_PREF_SYSTEM);

    expect(readUiLocalePref("")).toBe(LOCALE_PREF_SYSTEM);

    expect(readUiLocalePref("xx-XX")).toBe(LOCALE_PREF_SYSTEM);
  });

  it("保留显式 pref", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(readUiLocalePref(locale)).toBe(locale);
    }

    expect(readUiLocalePref("system")).toBe("system");
  });
});
