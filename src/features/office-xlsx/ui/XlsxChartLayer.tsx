/**
 * 旧 DOM 网格的嵌入图表覆盖层：按锚点（列/行 + 像素偏移）绝对定位在网格上。
 * 绘制见 XlsxChartSvg（与 Canvas 对象层共用），数据由 worker 端解析。
 */
import type { XlsxChartPlacement } from "./xlsxGridUtils";
import { XlsxChartCard } from "./XlsxChartSvg";

export function XlsxChartLayer({ placements }: { placements: XlsxChartPlacement[] }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {placements.map((item, i) => (
        <div key={i} className="absolute" style={{ left: item.left, top: item.top }}>
          <XlsxChartCard chart={item.chart} width={item.width} height={item.height} />
        </div>
      ))}
    </div>
  );
}
