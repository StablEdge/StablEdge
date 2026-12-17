/** Markdown 公式渲染（KaTeX）的常量。 */

/** marked 扩展名；块级与行内分开注册。 */
export const MATH_TOKEN = {
  BLOCK: "sdMathBlock",
  INLINE: "sdMathInline",
} as const;

/** 渲染结果外层容器的 class，样式见 `index.css` 的 `.sd-math-*`。 */
export const MATH_CLASS = {
  BLOCK: "sd-math-block",
  INLINE: "sd-math-inline",
} as const;

/**
 * 流式在写块每帧都会重新解析，同一公式反复交给 KaTeX 排版；按 (模式, 源码) 缓存 HTML。
 * 上限只为防止超长对话里无界增长，超出后整表清空重建。
 */
export const MATH_RENDER_CACHE_MAX = 500;

/** 单个公式源码长度上限：超长内容多半不是公式（误配的 `$`），不交给 KaTeX。 */
export const MATH_SOURCE_MAX_CHARS = 10_000;

/** KaTeX 不支持 `align*`，换成等价的 `aligned`（KaTeX#1007）。 */
export const KATEX_UNSUPPORTED_ENV_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\begin\{align\*\}/g, "\\begin{aligned}"],
  [/\\end\{align\*\}/g, "\\end{aligned}"],
];
