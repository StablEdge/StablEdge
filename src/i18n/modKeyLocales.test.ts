import { describe, expect, it } from "vitest";

import { buildI18nResources } from "./resources";

/**
 * 图形版语言包里的快捷键文案（U-05、U-16）：主修饰键一律写 `{{mod}}`，由 i18n 按平台渲染成
 * Ctrl / ⌘；各语言 `{{mod}}` 个数与 en-US 一致。`tui.json` 不在图形版包里，终端里 Ctrl 就是 Ctrl。
 */
const SOURCE_LOCALE = "en-US";
const MOD_PLACEHOLDER = "{{mod}}";
/** 写死的修饰键名：Ctrl（德语 Strg）、Cmd、⌘。 */
const LITERAL_MOD = /\b(?:Ctrl|Strg|Cmd)\b|⌘/;
/** 绑定只认物理 Ctrl（macOS 上也是 Ctrl）的键，文案照写 Ctrl：useXlsxZoom 只认 ctrlKey。 */
const LITERAL_CTRL_KEYS = new Set([
  "editor:office.xlsxPolish.zoom.in",
  "editor:office.xlsxPolish.zoom.out",
]);

const resources = buildI18nResources() as Record<string, Record<string, Record<string, string>>>;
const countMod = (value: string) => value.split(MOD_PLACEHOLDER).length - 1;

describe("语言包快捷键文案按平台显示", () => {
  it("除只认物理 Ctrl 的键外，不写死 Ctrl / Strg / Cmd / ⌘", () => {
    const offenders: string[] = [];
    for (const [locale, namespaces] of Object.entries(resources)) {
      for (const [ns, entries] of Object.entries(namespaces)) {
        for (const [key, value] of Object.entries(entries)) {
          if (LITERAL_CTRL_KEYS.has(`${ns}:${key}`)) continue;
          if (typeof value === "string" && LITERAL_MOD.test(value)) {
            offenders.push(`${locale}/${ns}:${key}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("各语言的 {{mod}} 个数与 en-US 一致", () => {
    const mismatches: string[] = [];
    for (const [ns, sourceEntries] of Object.entries(resources[SOURCE_LOCALE])) {
      for (const [key, sourceValue] of Object.entries(sourceEntries)) {
        const expected = countMod(sourceValue);
        for (const [locale, namespaces] of Object.entries(resources)) {
          const value = namespaces[ns]?.[key];
          if (typeof value === "string" && countMod(value) !== expected) {
            mismatches.push(`${locale}/${ns}:${key}`);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("这次改成占位的键在 zh-CN 里确实带 {{mod}}", () => {
    const zh = resources["zh-CN"];
    for (const [ns, key] of [
      ["chat", "question.submitShortcut"],
      ["editor", "annotations.notePlaceholder"],
      ["settings", "search.shortcut"],
      ["shell", "hideShortcut.title"],
      ["skills", "bundle.toolbar.hintMod"],
    ] as const) {
      expect(zh[ns][key]).toContain(MOD_PLACEHOLDER);
    }
  });
});
