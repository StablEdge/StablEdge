import { BaseEdge, getBezierPath, useNodes, type Edge, type EdgeProps } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import { normalizeEdgeDataType } from "../nodes/defs/dataType";
import { EDGE_STROKE } from "./portColors";

type DataFlowEdgeType = Edge<WorkflowEdgeData, "dataFlowEdge">;

export function DataFlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  source,
  target,
  data,
  selected,
}: EdgeProps<DataFlowEdgeType>) {
  const distance = Math.hypot(Math.abs(targetX - sourceX), Math.abs(targetY - sourceY));
  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    curvature: Math.min(0.25, Math.max(0.05, distance / 800)),
  });
  const color = EDGE_STROKE[normalizeEdgeDataType(data?.dataType)];
  const nodes = useNodes();
  const targetData = nodes.find((node) => node.id === target)?.data as WorkflowNodeData | undefined;
  const sourceData = nodes.find((node) => node.id === source)?.data as WorkflowNodeData | undefined;
  const isFlowing =
    sourceData?.runStatus === "success" &&
    (targetData?.runStatus === "queued" || targetData?.runStatus === "running");

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        interactionWidth={24}
        style={{
          stroke: selected ? "#3b82f6" : color,
          strokeWidth: selected ? 2.5 : 2,
          transition: "stroke 0.15s, stroke-width 0.15s",
        }}
      />
      {isFlowing && (
        <BaseEdge
          path={edgePath}
          style={{
            stroke: color,
            strokeWidth: 2.5,
            strokeDasharray: "6 4",
            animation: "wf-flow-dash 0.5s linear infinite",
          }}
        />
      )}
    </>
  );
}
