/**
 * 图表渲染器接口：入口 `ChartBlock.lazy.tsx` 只依赖这层类型，具体实现（ECharts）在懒加载
 * chunk 里。换库只需另写一个满足 `ChartRendererProps` 的组件，入口与 DSL 不动。
 */
import type { ChartSpec } from "./chartSpec";

export type ChartTheme = "light" | "dark";

export interface ChartSize {
  /** 画布高度（px）；宽度跟随容器。 */
  height: number;
}

/** 渲染器就绪后交给入口的能力：目前只有 PNG 导出。 */
export interface ChartRendererHandle {
  /** 当前画面的 PNG data URL（含背景色，深色主题下导出也不透明）。 */
  toPngDataUrl(): string;
}

export interface ChartRendererProps {
  spec: ChartSpec;
  theme: ChartTheme;
  size: ChartSize;
  /** 挂载完成交出句柄，卸载（滚出视口 / 切到表格）时交回 null。 */
  onReady?: (handle: ChartRendererHandle | null) => void;
}

/** 渲染器从 CSS 语义 token 读出的配色，传给纯函数编译器。 */
export interface ChartPalette {
  text: string;
  muted: string;
  line: string;
  surface: string;
  series: string[];
  /** 热力图色阶的两端。 */
  heatLow: string;
  heatHigh: string;
}
