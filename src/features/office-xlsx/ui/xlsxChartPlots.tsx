/**
 * 嵌入图表的 SVG 绘图件（折线 / 柱状 / 横向柱 / 饼图），从 XlsxChartLayer 抽出来，
 * 旧 DOM 网格的 XlsxChartLayer 和 Canvas 对象层（XlsxCanvasObjectLayer）共用。
 * 数据形状取两边的公共部分：旧模型的 XlsxChart 和会话布局里的 XlsxObjectChartData 都能直接传。
 */
import type { ReactNode } from "react";

export type XlsxChartSeriesData = {
  name: string;
  color?: string | null;
  values?: number[];
  pointColors?: string[];
};

export type XlsxChartData = {
  /** `line` / `bar` / `bar_h` / `pie`；别的类型由调用方画占位。 */
  kind: string;
  title?: string | null;
  categories?: string[];
  series?: XlsxChartSeriesData[];
};

export const XLSX_CHART_DRAWABLE_KINDS: readonly string[] = ["line", "bar", "bar_h", "pie"];

export const CHART_PALETTE = ["#5B9BD5", "#ED7D31", "#A5A5A5", "#FFC000", "#70AD47", "#264478"];

export function seriesColor(series: XlsxChartSeriesData, index: number): string {
  return series.color ?? CHART_PALETTE[index % CHART_PALETTE.length]!;
}

function formatTick(value: number): string {
  return Math.abs(value) >= 1000
    ? value.toLocaleString("en-US")
    : String(Math.round(value * 100) / 100);
}

function valueDomain(series: XlsxChartSeriesData[]): { min: number; max: number } {
  let min = 0;
  let max = 0;
  for (const ser of series) {
    for (const value of ser.values ?? []) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (max === min) max = min + 1;
  return { min, max };
}

function Ticks({
  min,
  max,
  x,
  plotY,
  plotH,
  plotW,
}: {
  min: number;
  max: number;
  x: number;
  plotY: number;
  plotH: number;
  plotW: number;
}) {
  const ticks = Array.from({ length: 5 }, (_, i) => min + ((max - min) * i) / 4);
  return (
    <g>
      {ticks.map((tick, i) => {
        const y = plotY + plotH - (plotH * i) / 4;
        return (
          <g key={i}>
            <line x1={x} y1={y} x2={x + plotW} y2={y} stroke="#e3e6ea" strokeWidth={1} />
            <text x={x - 4} y={y + 3} fontSize={9} fill="#6b7280" textAnchor="end">
              {formatTick(tick)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function CategoryLabels({
  categories,
  plotX,
  plotY,
  plotW,
}: {
  categories: string[];
  plotX: number;
  plotY: number;
  plotW: number;
}) {
  const step = plotW / Math.max(categories.length, 1);
  return (
    <g>
      {categories.map((cat, i) => (
        <text
          key={i}
          x={plotX + step * i + step / 2}
          y={plotY + 12}
          fontSize={9}
          fill="#6b7280"
          textAnchor="middle"
        >
          {cat}
        </text>
      ))}
    </g>
  );
}

export interface PlotProps {
  chart: XlsxChartData;
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
}

function categoryCount(chart: XlsxChartData): number {
  const series = chart.series ?? [];
  return Math.max(chart.categories?.length ?? 0, ...series.map((s) => s.values?.length ?? 0), 1);
}

function LinePlot({ chart, plotX, plotY, plotW, plotH }: PlotProps) {
  const series = chart.series ?? [];
  const { min, max } = valueDomain(series);
  const count = categoryCount(chart);
  const xAt = (i: number) => plotX + (plotW / Math.max(count, 1)) * (i + 0.5);
  const yAt = (v: number) => plotY + plotH - ((v - min) / (max - min)) * plotH;
  return (
    <g>
      <Ticks min={min} max={max} x={plotX} plotY={plotY} plotH={plotH} plotW={plotW} />
      {series.map((ser, si) => (
        <polyline
          key={si}
          fill="none"
          stroke={seriesColor(ser, si)}
          strokeWidth={2}
          points={(ser.values ?? []).map((v, i) => `${xAt(i)},${yAt(v)}`).join(" ")}
        />
      ))}
      <CategoryLabels
        categories={chart.categories ?? []}
        plotX={plotX}
        plotY={plotY + plotH}
        plotW={plotW}
      />
    </g>
  );
}

function BarPlot({ chart, plotX, plotY, plotW, plotH }: PlotProps) {
  const series = chart.series ?? [];
  const { min, max } = valueDomain(series);
  const groupW = plotW / categoryCount(chart);
  const barW = (groupW * 0.6) / Math.max(series.length, 1);
  const yAt = (v: number) => plotY + plotH - ((v - min) / (max - min)) * plotH;
  const zeroY = yAt(Math.max(min, 0));
  return (
    <g>
      <Ticks min={min} max={max} x={plotX} plotY={plotY} plotH={plotH} plotW={plotW} />
      {series.map((ser, si) =>
        (ser.values ?? []).map((v, i) => {
          const x = plotX + groupW * i + groupW * 0.2 + barW * si;
          const y = yAt(Math.max(v, 0));
          return (
            <rect
              key={`${si}-${i}`}
              x={x}
              y={Math.min(y, zeroY)}
              width={barW}
              height={Math.abs(zeroY - y)}
              fill={seriesColor(ser, si)}
            />
          );
        }),
      )}
      <CategoryLabels
        categories={chart.categories ?? []}
        plotX={plotX}
        plotY={plotY + plotH}
        plotW={plotW}
      />
    </g>
  );
}

function BarHPlot({ chart, plotX, plotY, plotW, plotH }: PlotProps) {
  const series = chart.series ?? [];
  const { max } = valueDomain(series);
  const categories = chart.categories ?? [];
  const groupH = plotH / categoryCount(chart);
  const barH = (groupH * 0.6) / Math.max(series.length, 1);
  return (
    <g>
      {categories.map((cat, i) => (
        <text
          key={i}
          x={plotX - 4}
          y={plotY + groupH * i + groupH / 2 + 3}
          fontSize={9}
          fill="#6b7280"
          textAnchor="end"
        >
          {cat.length > 10 ? `${cat.slice(0, 9)}…` : cat}
        </text>
      ))}
      {series.map((ser, si) =>
        (ser.values ?? []).map((v, i) => (
          <rect
            key={`${si}-${i}`}
            x={plotX}
            y={plotY + groupH * i + groupH * 0.2 + barH * si}
            width={Math.max((Math.max(v, 0) / max) * plotW, 1)}
            height={barH}
            fill={seriesColor(ser, si)}
          />
        )),
      )}
    </g>
  );
}

function PiePlot({ chart, plotX, plotY, plotW, plotH }: PlotProps) {
  const series = chart.series?.[0];
  const values = series?.values ?? [];
  const total = values.reduce((sum, v) => sum + Math.max(v, 0), 0) || 1;
  const cx = plotX + plotW / 2;
  const cy = plotY + plotH / 2;
  const r = Math.min(plotW, plotH) / 2 - 4;
  let angle = -Math.PI / 2;
  return (
    <g>
      {values.map((value, i) => {
        const sweep = (Math.max(value, 0) / total) * Math.PI * 2;
        const start = angle;
        angle += sweep;
        const x1 = cx + r * Math.cos(start);
        const y1 = cy + r * Math.sin(start);
        const x2 = cx + r * Math.cos(angle);
        const y2 = cy + r * Math.sin(angle);
        const midAngle = start + sweep / 2;
        const percent = Math.round((Math.max(value, 0) / total) * 100);
        const color = series?.pointColors?.[i] ?? CHART_PALETTE[i % CHART_PALETTE.length]!;
        return (
          <g key={i}>
            <path
              d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`}
              fill={color}
              stroke="#fff"
              strokeWidth={1}
            />
            {percent >= 5 ? (
              <text
                x={cx + r * 0.62 * Math.cos(midAngle)}
                y={cy + r * 0.62 * Math.sin(midAngle)}
                fontSize={10}
                fill="#fff"
                textAnchor="middle"
              >
                {percent}%
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

/** 按 kind 选绘图件；不认识的 kind 返回 null（调用方画占位）。 */
export function renderChartPlot(plot: PlotProps): ReactNode {
  switch (plot.chart.kind) {
    case "pie":
      return <PiePlot {...plot} />;
    case "bar":
      return <BarPlot {...plot} />;
    case "bar_h":
      return <BarHPlot {...plot} />;
    case "line":
      return <LinePlot {...plot} />;
    default:
      return null;
  }
}
