/**
 * 从 CSS 语义 token 读图表配色：明暗切换、工作区面板改写 `--surface` 时自动跟随，
 * 组件和编译器里不写任何色值。从图表容器上读（而不是根元素），面板级覆盖才生效。
 */
import type { ChartPalette } from "./chartRenderer";

/** 系列色依次取这些 token；超过个数时 ECharts 循环使用。 */
export const CHART_SERIES_TOKENS = [
  "--brand-500",
  "--success",
  "--warning",
  "--danger",
  "--state-running",
  "--syntax-fn",
  "--syntax-string",
  "--syntax-number",
] as const;

export const CHART_TOKENS = {
  text: "--fg",
  muted: "--fg-muted",
  line: "--border-default",
  surface: "--surface",
  heatLow: "--brand-50",
  heatHigh: "--brand-600",
} as const;

export function readChartPalette(element: Element): ChartPalette {
  const style = getComputedStyle(element);
  const read = (token: string) => style.getPropertyValue(token).trim();
  return {
    text: read(CHART_TOKENS.text),
    muted: read(CHART_TOKENS.muted),
    line: read(CHART_TOKENS.line),
    surface: read(CHART_TOKENS.surface),
    heatLow: read(CHART_TOKENS.heatLow),
    heatHigh: read(CHART_TOKENS.heatHigh),
    series: CHART_SERIES_TOKENS.map(read).filter(Boolean),
  };
}
