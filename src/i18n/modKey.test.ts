import i18next from "i18next";
import { describe, expect, it } from "vitest";

import {
  formatShortcut,
  getModKeyLabel,
  MOD_KEY,
  modKeyDefaultVariables,
  modShortcut,
} from "./modKey";

const WINDOWS = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const LINUX = { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" };
const MAC = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" };

describe("modKey", () => {
  it("Windows / Linux 上主修饰键是 Ctrl，不出现 Cmd 和 ⌘", () => {
    for (const nav of [WINDOWS, LINUX]) {
      expect(getModKeyLabel(nav)).toBe("Ctrl");
      const label = formatShortcut([MOD_KEY, "Shift", "F"], nav);
      expect(label).toBe("Ctrl + Shift + F");
      expect(label).not.toMatch(/Cmd|⌘/);
    }
  });

  it("macOS 上主修饰键是 ⌘", () => {
    expect(getModKeyLabel(MAC)).toBe("⌘");
    expect(formatShortcut([MOD_KEY, "Shift", "F"], MAC)).toBe("⌘ + Shift + F");
    expect(formatShortcut([MOD_KEY, "F"], MAC)).toBe("⌘ + F");
  });

  it("没有 navigator 时按非 Mac 处理；非 Mod 键名原样保留", () => {
    expect(getModKeyLabel(null)).toBe("Ctrl");
    expect(formatShortcut(["Alt", "F2"], MAC)).toBe("Alt + F2");
  });

  it("modShortcut 紧凑写法按平台换主修饰键", () => {
    expect(modShortcut("Alt+Shift+H", LINUX)).toBe("Ctrl+Alt+Shift+H");
    expect(modShortcut("C", WINDOWS)).toBe("Ctrl+C");
    expect(modShortcut("F", MAC)).toBe("⌘+F");
  });

  it("文案里的 {{mod}} 不用调用点传参，由全局默认变量按平台渲染", async () => {
    const render = async (nav: typeof LINUX) => {
      const instance = i18next.createInstance();
      await instance.init({
        lng: "en-US",
        resources: { "en-US": { translation: { send: "{{mod}}+Enter sends it" } } },
        interpolation: { escapeValue: false, defaultVariables: modKeyDefaultVariables(nav) },
      });
      return instance;
    };
    expect((await render(LINUX)).t("send")).toBe("Ctrl+Enter sends it");
    expect((await render(WINDOWS)).t("send")).toBe("Ctrl+Enter sends it");
    const mac = await render(MAC);
    expect(mac.t("send")).toBe("⌘+Enter sends it");
    expect(mac.t("send", { mod: "X" })).toBe("X+Enter sends it");
  });
});
