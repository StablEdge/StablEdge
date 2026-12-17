/**
 * 节点选择层开着时，从拖出的端口到松手点画一条预览虚线（颜色随端口类型）。
 * 挂在 ViewportPortal 里用画布坐标绘制；选择层一关就随之卸载。
 */
import { getBezierPath, Position, ViewportPortal, type XYPosition } from "@xyflow/react";

import type { DataType } from "../../../../types/workflow";
import { EDGE_STROKE } from "../../../flow/canvas/portColors";
import { NODE_PICKER } from "./nodePickerConstants";

interface NodePickerPreviewEdgeProps {
  from: XYPosition;
  fromPosition: Position;
  to: XYPosition;
  dataType: DataType;
}

export function NodePickerPreviewEdge({
  from,
  fromPosition,
  to,
  dataType,
}: NodePickerPreviewEdgeProps) {
  const [path] = getBezierPath({
    sourceX: from.x,
    sourceY: from.y,
    sourcePosition: fromPosition,
    targetX: to.x,
    targetY: to.y,
    targetPosition: fromPosition === Position.Left ? Position.Right : Position.Left,
  });

  return (
    <ViewportPortal>
      <svg
        aria-hidden
        data-testid="node-picker-preview-edge"
        className="pointer-events-none absolute left-0 top-0 h-px w-px overflow-visible"
      >
        <path
          d={path}
          fill="none"
          stroke={EDGE_STROKE[dataType]}
          strokeWidth={NODE_PICKER.previewStrokeWidth}
          strokeDasharray={NODE_PICKER.previewDashArray}
        />
      </svg>
    </ViewportPortal>
  );
}
