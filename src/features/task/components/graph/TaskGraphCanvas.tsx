import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  type Edge,
  type EdgeTypes,
  type IsValidConnection,
  type Node,
  type NodeTypes,
  type OnConnect,
  type OnConnectEnd,
  type OnConnectStart,
  type OnEdgesChange,
  type OnMoveStart,
  type OnNodesChange,
} from "@xyflow/react";
import type { ReactNode } from "react";

import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { DataFlowEdge } from "../../../flow/canvas/DataFlowEdge";
import { TASK_CONNECTION_RADIUS } from "./nodePickerConstants";
import { TaskFlowNode } from "./TaskFlowNode";
import { DENSITY_FIXED_CLASS } from "../../../../shared/theme/constants";

const NODE_TYPES: NodeTypes = { workflowNode: TaskFlowNode };
const EDGE_TYPES: EdgeTypes = { dataFlowEdge: DataFlowEdge };
const DEFAULT_EDGE_OPTIONS = { type: "dataFlowEdge" } as const;

interface TaskGraphCanvasProps {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  isDark: boolean;
  onNodesChange: OnNodesChange<Node<WorkflowNodeData>>;
  onEdgesChange: OnEdgesChange<Edge<WorkflowEdgeData>>;
  onConnect: OnConnect;
  onConnectStart?: OnConnectStart;
  onConnectEnd?: OnConnectEnd;
  onMoveStart?: OnMoveStart;
  isValidConnection: IsValidConnection;
  onSelectNode: (nodeId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onEnterSubgraph: (nodeId: string) => void;
  onClearSelection: () => void;
  /** 画在画布里的附加层（如拖线选节点的预览虚线）。 */
  children?: ReactNode;
}

export function TaskGraphCanvas({
  nodes,
  edges,
  isDark,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onConnectStart,
  onConnectEnd,
  onMoveStart,
  isValidConnection,
  onSelectNode,
  onSelectEdge,
  onEnterSubgraph,
  onClearSelection,
  children,
}: TaskGraphCanvasProps) {
  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={onConnect}
      onConnectStart={onConnectStart}
      onConnectEnd={onConnectEnd}
      onMoveStart={onMoveStart}
      connectionRadius={TASK_CONNECTION_RADIUS}
      isValidConnection={isValidConnection}
      onNodeClick={(_, node) => onSelectNode(node.id)}
      onEdgeClick={(_, edge) => onSelectEdge(edge.id)}
      onNodeDoubleClick={(_, node) => {
        if (node.data.nodeType === "iteration" || node.data.nodeType === "loop") {
          onEnterSubgraph(node.id);
        }
      }}
      onPaneClick={onClearSelection}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
      fitView
      deleteKeyCode={["Backspace", "Delete"]}
      proOptions={{ hideAttribution: true }}
      className={`${DENSITY_FIXED_CLASS} bg-surface-canvas`}
      style={{ width: "100%", height: "100%" }}
    >
      <Background
        variant={BackgroundVariant.Dots}
        gap={16}
        size={1}
        color={isDark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.1)"}
      />
      <Controls position="bottom-right" />
      <MiniMap
        position="bottom-left"
        maskColor={isDark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.08)"}
        nodeColor={isDark ? "#3f3f46" : "#e5e7eb"}
        nodeStrokeColor={isDark ? "#52525b" : "#d1d5db"}
      />
      {children}
    </ReactFlow>
  );
}
