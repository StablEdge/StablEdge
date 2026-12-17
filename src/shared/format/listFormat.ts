/**
 * 按界面语言把几个名字连成一串：中文「A、B、C」，英文「A, B, C」（U-17）。
 *
 * 用 `Intl.ListFormat` 的 conjunction + narrow：unit 在中文里没有分隔符（「AB」）、英文 narrow
 * 只有空格；conjunction 的 long / short 在中文末项前加「和」、英文加「and」，列举能力名时太啰嗦。
 * 运行环境没有 `Intl.ListFormat` 时退回英文逗号，不退回中文顿号。
 */

const FALLBACK_SEPARATOR = ", ";

export function formatNameList(items: readonly string[], locale: string): string {
  if (typeof Intl.ListFormat !== "function") return items.join(FALLBACK_SEPARATOR);
  return new Intl.ListFormat(locale, { style: "narrow", type: "conjunction" }).format(items);
}
