/**
 * 图表渲染层（v1：只读饼图/柱状图）。
 *
 * 用 buildChartLayout 产出的绘制原语映射成 SVG 元素；布局按 frame「自然像素」(box/scale)
 * 计算，SVG 以 viewBox 等比映射到 box 像素盒，使扇区/柱/标签随缩放一致缩放（DRY：与预览共用布局）。
 * 数据就地编辑推后期。
 */
import type { ReactElement } from "react";
import type { CSSProperties } from "react";
import { buildChartLayout, chartNaturalSize, type ChartDrawOp } from "../render/pptxChartLayout";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";

interface PptxChartLayerProps {
  items: PptxRenderItem[];
  scale: number;
}

function frameStyle(box: ShapeBox): CSSProperties {
  return {
    position: "absolute",
    left: box.leftPx,
    top: box.topPx,
    width: box.widthPx,
    height: box.heightPx,
  };
}

function opElement(op: ChartDrawOp, index: number): ReactElement | null {
  switch (op.kind) {
    case "path":
      return <path key={index} d={op.d} fill={op.fill} />;
    case "circle":
      return <circle key={index} cx={op.cx} cy={op.cy} r={op.r} fill={op.fill} />;
    case "rect":
      return <rect key={index} x={op.x} y={op.y} width={op.w} height={op.h} fill={op.fill} />;
    case "line":
      return (
        <line
          key={index}
          x1={op.x1}
          y1={op.y1}
          x2={op.x2}
          y2={op.y2}
          stroke={op.stroke}
          strokeWidth={1}
        />
      );
    case "text":
      return (
        <text
          key={index}
          x={op.x}
          y={op.y}
          fontSize={op.size}
          fill={op.fill}
          textAnchor={op.anchor}
        >
          {op.text}
        </text>
      );
    default:
      return null;
  }
}

/** PPTX 图表层（只读）；与表格同层，放在 SVG 背景与文本框之间。 */
export function PptxChartLayer({ items, scale }: PptxChartLayerProps) {
  return (
    <>
      {items.map((item) => {
        if (item.kind !== "chart") return null;
        const { natW, natH } = chartNaturalSize(item.box.widthPx, item.box.heightPx, scale);
        const { ops } = buildChartLayout(item.chart, natW, natH);
        return (
          <div key={item.key} style={frameStyle(item.box)}>
            <svg
              width={item.box.widthPx}
              height={item.box.heightPx}
              viewBox={`0 0 ${natW} ${natH}`}
            >
              {ops.map(opElement)}
            </svg>
          </div>
        );
      })}
    </>
  );
}
