/**
 * 语义字号档的单一来源。纯常量、不依赖任何运行时模块：tailwind.config.ts 也直接引用它。
 *
 * 为什么不再用 rem 比例：基准 15px 时 0.6875rem / 0.75rem / 0.875rem 算出 10.31 / 11.25 /
 * 13.125px，Windows 上小数字号会落在像素格之间、抗锯齿后发虚，中文在 12px 以下更是难认。
 * 所以每档显示设置直接给一组整数像素，并给小字设下限：micro ≥ 11、caption ≥ 12。
 */

export type TypeScaleTier = "micro" | "caption" | "body" | "body-lg" | "subtitle" | "title";

export type TypeScale = Record<TypeScaleTier, number>;

/** 写在 `<html>` 上的变量名，tailwind 的 `text-*` 档位与 index.css 都读它们。 */
export const TYPE_SCALE_VAR: Record<TypeScaleTier, string> = {
  micro: "--fs-micro",
  caption: "--fs-caption",
  body: "--fs-body",
  "body-lg": "--fs-body-lg",
  subtitle: "--fs-subtitle",
  title: "--fs-title",
};

export const TYPE_SCALE_TIERS = Object.keys(TYPE_SCALE_VAR) as TypeScaleTier[];

/**
 * 按显示设置里的「默认文字尺寸」（px）取各档整数字号。
 * body-lg 是侧栏对话标题这类「比正文略大、又不到小标题」的列表主文字：取 body + 1，
 * 并夹在 body 与 subtitle 之间。
 */
export const TYPE_SCALE_BY_BASE_PX: Record<number, TypeScale> = {
  12: { micro: 11, caption: 12, body: 12, "body-lg": 13, subtitle: 14, title: 20 },
  13: { micro: 11, caption: 12, body: 13, "body-lg": 14, subtitle: 14, title: 20 },
  14: { micro: 11, caption: 12, body: 13, "body-lg": 14, subtitle: 15, title: 21 },
  15: { micro: 11, caption: 12, body: 13, "body-lg": 14, subtitle: 15, title: 22 },
  16: { micro: 12, caption: 13, body: 14, "body-lg": 15, subtitle: 16, title: 24 },
  17: { micro: 12, caption: 13, body: 15, "body-lg": 16, subtitle: 17, title: 26 },
  18: { micro: 13, caption: 14, body: 16, "body-lg": 17, subtitle: 18, title: 27 },
  19: { micro: 13, caption: 14, body: 17, "body-lg": 18, subtitle: 19, title: 28 },
  20: { micro: 14, caption: 15, body: 18, "body-lg": 19, subtitle: 20, title: 30 },
  21: { micro: 14, caption: 15, body: 19, "body-lg": 20, subtitle: 21, title: 31 },
};

export const DEFAULT_TYPE_SCALE_BASE_PX = 15;

/** 每档行高 = 字号 + 固定像素，保证行高也是整数，文字基线不落在半像素上。 */
export const TYPE_SCALE_LEADING_PX: Record<TypeScaleTier, number> = {
  micro: 5,
  caption: 6,
  body: 6,
  "body-lg": 6,
  subtitle: 8,
  title: 8,
};

/**
 * 等宽字体：英文字体都不带中文，末尾补上雅黑 / 苹方，代码与终端里的中文不再交给系统
 * 随机兜底（Windows 常落到宋体，和英文粗细不一致、小字号下发糊）。
 */
export const MONO_FONT_STACK = [
  "JetBrains Mono",
  "Cascadia Mono",
  "Fira Code",
  "Consolas",
  "Microsoft YaHei UI",
  "Microsoft YaHei",
  "PingFang SC",
  "monospace",
];

export function getTypeScale(basePx: number): TypeScale {
  return TYPE_SCALE_BY_BASE_PX[basePx] ?? TYPE_SCALE_BY_BASE_PX[DEFAULT_TYPE_SCALE_BASE_PX];
}

/** CSS `font-family` 值；带空格的字体名加引号。 */
export function cssFontStack(fonts: readonly string[]): string {
  return fonts.map((font) => (font.includes(" ") ? `"${font}"` : font)).join(", ");
}
