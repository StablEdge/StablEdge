/**
 * 默认界面字体（0.4.5 起为 HarmonyOS Sans SC）按界面语言取字体栈。
 *
 * 鸿蒙 SC 是简体字库：只有简体中文和英文界面把它放第一位；其他语言（含繁体中文，
 * 繁体字会缺字）先用用户自己装的思源系字体，再接各语种的系统字体。思源字体不随包。
 * 字体文件与 @font-face 见 `public/fonts/harmonyos-sans-sc/` 与 `./harmonyFont.css`。
 *
 * ThemeBridge 按当前界面语言把字体栈写进 `<html>` 的 `--font-sans`；设置里的「鸿蒙字体」
 * 选项取值就是 `var(--font-sans)`，所以切语言时默认字体跟着换，「系统默认」、其他预设
 * 和自定义字体照旧按用户的选择覆盖。
 */
import { cssFontStack } from "../../stores/typeScale";

/** @font-face 里登记的字体族名。 */
export const HARMONY_FONT_FAMILY = "HarmonyOS Sans SC";

/** 全局界面字体族变量（index.css `:root` 里的首帧值、插件主题 `--se-font-sans` 的源头）。 */
export const FONT_SANS_VAR = "--font-sans";
export const FONT_SANS_VAR_REF = `var(${FONT_SANS_VAR})`;

/** 鸿蒙之后接的回退字体：沿用改版前 `--font-sans` 的字体栈，顺序不变。 */
export const HARMONY_FALLBACK_STACK = [
  "Inter",
  "Source Han Sans SC",
  "Microsoft YaHei",
  "system-ui",
  "sans-serif",
] as const;

/** 简体中文、英文界面的默认字体栈（index.css 的首帧值与它一致，有测试守着）。 */
export const HARMONY_FONT_STACK = [HARMONY_FONT_FAMILY, ...HARMONY_FALLBACK_STACK] as const;

/** 用鸿蒙作默认字体的界面语言：完整标签（小写）或主语言子标签。 */
const HARMONY_LOCALE_TAGS: readonly string[] = ["zh-cn", "zh-hans", "zh"];
const HARMONY_LANGUAGES: readonly string[] = ["en"];

/** 非鸿蒙语言的字体栈末尾：系统 UI 字体，最后是通用无衬线。 */
const GENERIC_TAIL = ["system-ui", "sans-serif"] as const;

/** 拉丁、西里尔等字母文字：思源系在前（只用于其中混排的中日韩字符），再接 Segoe UI。 */
const ALPHABETIC_STACK = ["Source Han Sans", "Noto Sans CJK SC", "Segoe UI", ...GENERIC_TAIL];

/** 繁体中文：思源 / Noto 繁体，再接微软正黑体。 */
const TRADITIONAL_CHINESE_STACK = [
  "Source Han Sans TC",
  "Noto Sans CJK TC",
  "Microsoft JhengHei",
  ...GENERIC_TAIL,
];

/**
 * 按主语言子标签取的字体栈；表里没有的语言按字母文字处理。
 * 韩语界面目前未上线，先登记好，上线时不用再改字体。
 */
const LANGUAGE_FONT_STACKS: Readonly<Record<string, readonly string[]>> = {
  zh: TRADITIONAL_CHINESE_STACK,
  ja: [
    "Source Han Sans",
    "Source Han Sans JP",
    "Noto Sans CJK JP",
    "Yu Gothic",
    "Meiryo",
    ...GENERIC_TAIL,
  ],
  ko: [
    "Source Han Sans K",
    "Source Han Sans KR",
    "Noto Sans CJK KR",
    "Malgun Gothic",
    ...GENERIC_TAIL,
  ],
  bn: ["Source Han Sans", "Noto Sans CJK SC", "Nirmala UI", ...GENERIC_TAIL],
  th: ["Source Han Sans", "Noto Sans CJK SC", "Leelawadee UI", ...GENERIC_TAIL],
};

function languageOf(tag: string): string {
  return tag.split("-")[0];
}

/** 这个界面语言默认是否用鸿蒙。 */
export function usesHarmonyFont(locale: string): boolean {
  const tag = locale.toLowerCase();
  return HARMONY_LOCALE_TAGS.includes(tag) || HARMONY_LANGUAGES.includes(languageOf(tag));
}

/** 界面语言 → 默认字体栈（字体名列表）。 */
export function defaultFontStackFor(locale: string): readonly string[] {
  if (usesHarmonyFont(locale)) return HARMONY_FONT_STACK;
  const tag = locale.toLowerCase();
  return LANGUAGE_FONT_STACKS[languageOf(tag)] ?? ALPHABETIC_STACK;
}

/** 界面语言 → 默认字体栈的 CSS `font-family` 值。 */
export function defaultFontCssFor(locale: string): string {
  return cssFontStack(defaultFontStackFor(locale));
}

/** 把当前界面语言的默认字体栈写到根节点的 `--font-sans`。 */
export function applyLocaleFontStack(root: HTMLElement, locale: string): void {
  root.style.setProperty(FONT_SANS_VAR, defaultFontCssFor(locale));
}
