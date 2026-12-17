/**
 * ```stabledge-chart 代码块的首屏入口：只有骨架占位和两个懒加载边界，必须保持很小（<10KB）。
 *
 * 加载分两级：
 * 1. `ChartView`（校验、图 / 表切换、导出）在首次遇到图表块时加载，不含图表库；
 * 2. `ChartCanvas` 进入视口附近时才 `import("./echartsRuntime")`，切到表格视图或校验失败时
 *    ECharts 根本不会加载。
 */
import { lazy, Suspense, type ReactNode } from "react";

const ChartView = lazy(() => import("./ChartView"));

/** 流式未闭合与懒加载期间的占位：固定高度，闭合 / 加载完成后不跳动。 */
export function ChartSkeleton() {
  return (
    <div
      data-testid="chart-skeleton"
      aria-busy="true"
      className="my-3 h-72 animate-pulse rounded-lg border border-line bg-surface-hover"
    />
  );
}

export interface ChartBlockProps {
  /** 代码块正文（已闭合）。 */
  source: string;
  /** 校验失败且取不到表格时显示的原代码块。 */
  rawBlock: ReactNode;
}

export function ChartBlock({ source, rawBlock }: ChartBlockProps) {
  return (
    <Suspense fallback={<ChartSkeleton />}>
      <ChartView source={source} rawBlock={rawBlock} />
    </Suspense>
  );
}
