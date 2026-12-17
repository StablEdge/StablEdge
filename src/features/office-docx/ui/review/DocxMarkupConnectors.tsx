import {
  DOCX_MARKUP_CONNECTOR_ATTACH_PX,
  DOCX_MARKUP_CONNECTOR_OPACITY,
  DOCX_MARKUP_CONNECTOR_WIDTH_PX,
} from "../../constants";

export interface MarkupConnector {
  id: string;
  /** 作者色。 */
  color: string;
  /** 正文里的起点：定位元素首行的左下角。 */
  fromX: number;
  fromY: number;
  /** 气泡顶边（批注栏坐标 = 页面坐标）。 */
  bubbleTop: number;
}

interface DocxMarkupConnectorsProps {
  connectors: readonly MarkupConnector[];
  /** 版心右边：连线先沿行底水平拉到这里。 */
  turnX: number;
  /** 气泡左缘：再斜接到这里。 */
  endX: number;
  height: number;
}

/**
 * 气泡（批注、修订）指回正文的连线：从改动位置的行底水平拉到版心右边，再斜接到气泡左缘（WPS 的画法）。
 * 画在页面盒上的一层 SVG 里，不接收鼠标事件；起点在版心右边以外的（超宽表格）直接斜接。
 */
export function DocxMarkupConnectors({
  connectors,
  turnX,
  endX,
  height,
}: DocxMarkupConnectorsProps) {
  if (connectors.length === 0) return null;
  return (
    <svg
      aria-hidden
      data-docx-markup-connectors=""
      width={endX}
      height={height}
      style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }}
    >
      {connectors.map((connector) => {
        const turn = Math.max(turnX, connector.fromX);
        const endY = connector.bubbleTop + DOCX_MARKUP_CONNECTOR_ATTACH_PX;
        return (
          <polyline
            key={connector.id}
            data-docx-markup-connector={connector.id}
            points={`${connector.fromX},${connector.fromY} ${turn},${connector.fromY} ${endX},${endY}`}
            fill="none"
            stroke={connector.color}
            strokeWidth={DOCX_MARKUP_CONNECTOR_WIDTH_PX}
            strokeOpacity={DOCX_MARKUP_CONNECTOR_OPACITY}
          />
        );
      })}
    </svg>
  );
}
