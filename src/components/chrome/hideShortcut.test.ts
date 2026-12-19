import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  hideShortcutLabel,
  hideShortcutMinimizeDescKey,
  hideShortcutText,
  isHideShortcut,
} from "./hideShortcut";

function key(init: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: "h",
    code: "KeyH",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    ...init,
  } as KeyboardEvent;
}

describe("隐藏快捷键（按平台）", () => {
  it("Windows：Ctrl+H 触发（行为不变）", () => {
    expect(isHideShortcut(key({ ctrlKey: true }), false)).toBe(true);
    expect(isHideShortcut(key({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isHideShortcut(key({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(hideShortcutLabel(false)).toBe("Ctrl+H");
  });

  it("macOS：只认 ⌃⌘H；⌘H / ⌥⌘H 留给系统菜单，Ctrl+H 留给终端退格", () => {
    expect(isHideShortcut(key({ ctrlKey: true, metaKey: true }), true)).toBe(true);
    // ⌃⌘ 组合下 key 可能是控制字符，只看物理键位
    expect(isHideShortcut(key({ key: "\b", ctrlKey: true, metaKey: true }), true)).toBe(true);
    expect(isHideShortcut(key({ metaKey: true }), true)).toBe(false);
    expect(isHideShortcut(key({ metaKey: true, altKey: true }), true)).toBe(false);
    expect(isHideShortcut(key({ ctrlKey: true }), true)).toBe(false);
    expect(isHideShortcut(key({ ctrlKey: true, metaKey: true, repeat: true }), true)).toBe(false);
    expect(hideShortcutLabel(true)).toBe("⌃⌘H");
  });

  it("文案插值：Windows 取译文按键名（德语 Strg+H），macOS 用 ⌃⌘H 与程序坞说明", () => {
    expect(hideShortcutText(() => "Strg+H", false)).toBe("Strg+H");
    expect(hideShortcutText(() => "Strg+H", true)).toBe("⌃⌘H");
    expect(hideShortcutMinimizeDescKey(false)).toBe("hideShortcut.minimize.desc");
    expect(hideShortcutMinimizeDescKey(true)).toBe("hideShortcut.minimize.descMac");
  });
});

describe("隐藏快捷键文案（全部语言）", () => {
  const localesDir = join(process.cwd(), "src/i18n/locales");
  const load = (locale: string, ns: string): Record<string, string> =>
    JSON.parse(readFileSync(join(localesDir, locale, `${ns}.json`), "utf8").replace(/^\uFEFF/, ""));
  const locales = readdirSync(localesDir);

  it.each(locales)("%s：组合键走 {{shortcut}} 插值，mac 有程序坞文案", (locale) => {
    const shell = load(locale, "shell");
    const settings = load(locale, "settings");
    const interpolated = [
      shell["hideShortcut.title"],
      shell["hideShortcut.clean.desc"],
      settings["general.hideShortcut.title"],
    ];
    for (const text of interpolated) {
      expect(text).toContain("{{shortcut}}");
      expect(text).not.toMatch(/(Ctrl|Strg)\+H/);
    }
    expect(settings["general.hideShortcut.desc"]).not.toMatch(/(Ctrl|Strg)\+H/);
    expect(shell["hideShortcut.keyLabel"]).toMatch(/^(Ctrl|Strg)\+H$/);
    expect(shell["hideShortcut.minimize.descMac"]).toMatch(/Dock|程序[坞塢]/);
  });
});
