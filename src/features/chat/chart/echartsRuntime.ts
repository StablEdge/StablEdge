/**
 * ECharts 运行时：只在懒加载 chunk 里出现（`ChartCanvas` 动态 import），不进首屏包。
 *
 * 按需引入 5 种图 + 6 个组件 + Canvas 渲染器；不注册 Toolbox / DataZoom / Dataset 等
 * 组件，即使 option 里混进 dataView、transform 也没有对应实现可执行。
 */
import { init, use as registerModules } from "echarts/core";
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import {
  AriaComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EchartsOption } from "./compileToEcharts";
import { CHART_PNG_PIXEL_RATIO } from "./constants";

// ECharts 的模块注册函数名叫 `use`，改名避免被当成 React Hook。
registerModules([
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  HeatmapChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  VisualMapComponent,
  AriaComponent,
  TitleComponent,
  CanvasRenderer,
]);

export interface MountedChart {
  setOption(option: EchartsOption): void;
  /** PNG data URL；`background` 填实底，透明 PNG 贴到别处会看不清文字。 */
  toPngDataUrl(background: string): string;
  dispose(): void;
}

/** 在容器上建实例，尺寸跟随容器（ResizeObserver），`dispose` 时一并断开。 */
export function mountChart(element: HTMLElement, option: EchartsOption): MountedChart {
  const chart = init(element, null, { renderer: "canvas" });
  chart.setOption(option, { notMerge: true });
  const observer = new ResizeObserver(() => chart.resize());
  observer.observe(element);
  return {
    setOption: (next) => chart.setOption(next, { notMerge: true }),
    toPngDataUrl: (background) =>
      chart.getDataURL({
        type: "png",
        pixelRatio: CHART_PNG_PIXEL_RATIO,
        backgroundColor: background,
      }),
    dispose: () => {
      observer.disconnect();
      chart.dispose();
    },
  };
}
