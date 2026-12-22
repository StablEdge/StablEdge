import i18next from "i18next";
import { describe, expect, it } from "vitest";

import {
  formatShortcut,
  formatShortcutCombo,
  getModKeyLabel,
  localizeModKeyText,
  localizeShortcutText,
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

describe("localizeShortcutText", () => {
  it("Windows 原样返回", () => {
    expect(localizeShortcutText("撤销（Ctrl+Z）", false)).toBe("撤销（Ctrl+Z）");
    expect(localizeShortcutText("Rückgängig (Strg+Z)", false)).toBe("Rückgängig (Strg+Z)");
  });

  it("macOS 把 Ctrl+字母 组合换成菜单写法，其它词不动", () => {
    expect(localizeShortcutText("撤销（Ctrl+Z）", true)).toBe("撤销（⌘Z）");
    expect(localizeShortcutText("Rückgängig (Strg+Z)", true)).toBe("Rückgängig (⌘Z)");
    expect(localizeShortcutText("Press Ctrl+Z to undo.", true)).toBe("Press ⌘Z to undo.");
    expect(localizeShortcutText("Ctrl+Y or Ctrl+Shift+Z", true)).toBe("⌘Y or ⇧⌘Z");
    expect(localizeShortcutText("查找和替换（Ctrl+F）", true)).toBe("查找和替换（⌘F）");
    expect(localizeShortcutText("Ctrl+Enter 保存", true)).toBe("Ctrl+Enter 保存");
    expect(localizeShortcutText("Ctrl 键", true)).toBe("Ctrl 键");
  });
});

describe("formatShortcutCombo", () => {
  it("Windows：Ctrl+Shift+Alt+Key，与原有文案写法一致", () => {
    expect(formatShortcutCombo({ key: "H", mod: true }, false)).toBe("Ctrl+H");
    expect(formatShortcutCombo({ key: "C", mod: true, shift: true, alt: true }, false)).toBe(
      "Ctrl+Shift+Alt+C",
    );
    expect(formatShortcutCombo({ key: "F", shift: true, alt: true }, false)).toBe("Shift+Alt+F");
    expect(formatShortcutCombo({ key: "Delete" }, false)).toBe("Delete");
    expect(formatShortcutCombo({ key: "F2" }, false)).toBe("F2");
  });

  it("macOS：按 ⌃⌥⇧⌘ 顺序拼符号，不加 +，特殊键用符号", () => {
    expect(formatShortcutCombo({ key: "H", ctrl: true, meta: true }, true)).toBe("⌃⌘H");
    expect(formatShortcutCombo({ key: "c", mod: true, shift: true, alt: true }, true)).toBe("⌥⇧⌘C");
    expect(formatShortcutCombo({ key: "F", shift: true, alt: true }, true)).toBe("⌥⇧F");
    expect(formatShortcutCombo({ key: "Backspace", mod: true }, true)).toBe("⌘⌫");
    expect(formatShortcutCombo({ key: "Z", mod: true, shift: true }, true)).toBe("⇧⌘Z");
    expect(formatShortcutCombo({ key: "F2" }, true)).toBe("F2");
  });
});

describe("localizeModKeyText", () => {
  it("Windows 原样返回", () => {
    expect(localizeModKeyText("Ctrl + Enter 提交", false)).toBe("Ctrl + Enter 提交");
    expect(localizeModKeyText("Strg+Eingabe", false)).toBe("Strg+Eingabe");
  });

  it("macOS 把 Ctrl / Strg 换成 ⌘，不动其它词", () => {
    expect(localizeModKeyText("Ctrl + Enter 提交", true)).toBe("⌘ + Enter 提交");
    expect(localizeModKeyText("写点备注…（Ctrl+Enter 保存）", true)).toBe(
      "写点备注…（⌘+Enter 保存）",
    );
    expect(localizeModKeyText("Strg+Umschalt+N öffnet", true)).toBe("⌘+Umschalt+N öffnet");
    expect(localizeModKeyText("Ctrl 键", true)).toBe("Ctrl 键");
  });
});
