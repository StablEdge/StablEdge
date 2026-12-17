/**
 * 一张嵌入图表的 SVG 卡片（标题 + 绘图区 + 图例），旧 DOM 网格和 Canvas 对象层共用。
 * kind 不在 XLSX_CHART_DRAWABLE_KINDS 里时只画标题和空绘图区，调用方应先判断、改画占位。
 */
import { memo } from "react";
import { CHART_PALETTE, renderChartPlot, seriesColor, type XlsxChartData } from "./xlsxChartPlots";

const TITLE_H = 28;
const LEGEND_W = 96;
const AXIS_W = 64;
const AXIS_H = 22;

export function legendEntries(chart: XlsxChartData): Array<{ label: string; color: string }> {
  if (chart.kind === "pie") {
    const series = chart.series?.[0];
    return (chart.categories ?? []).map((label, i) => ({
      label,
      color: series?.pointColors?.[i] ?? CHART_PALETTE[i % CHART_PALETTE.length]!,
    }));
  }
  return (chart.series ?? []).map((ser, i) => ({ label: ser.name, color: seriesColor(ser, i) }));
}

export const XlsxChartCard = memo(function XlsxChartCard({
  chart,
  width,
  height,
  className = "rounded-md border border-line bg-white shadow-sm",
}: {
  chart: XlsxChartData;
  width: number;
  height: number;
  className?: string;
}) {
  const hasAxis = chart.kind !== "pie";
  const plotX = hasAxis ? AXIS_W : 12;
  const plotY = (chart.title ? TITLE_H : 8) + 6;
  const plotW = Math.max(width - plotX - LEGEND_W - 8, 40);
  const plotH = Math.max(height - plotY - (hasAxis ? AXIS_H : 12), 40);
  const legend = legendEntries(chart);
  return (
    <svg width={width} height={height} className={className}>
      {chart.title ? (
        <text
          x={width / 2}
          y={19}
          fontSize={13}
          fontWeight={600}
          fill="#1f2328"
          textAnchor="middle"
        >
          {chart.title}
        </text>
      ) : null}
      {renderChartPlot({ chart, plotX, plotY, plotW, plotH })}
      {legend.map((entry, i) => (
        <g key={i}>
          <rect
            x={width - LEGEND_W + 4}
            y={plotY + i * 16}
            width={9}
            height={9}
            fill={entry.color}
          />
          <text x={width - LEGEND_W + 17} y={plotY + i * 16 + 8} fontSize={10} fill="#374151">
            {entry.label.length > 9 ? `${entry.label.slice(0, 8)}…` : entry.label}
          </text>
        </g>
      ))}
    </svg>
  );
});
