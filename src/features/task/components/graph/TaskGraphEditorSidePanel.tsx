import type { Edge, Node } from "@xyflow/react";

import type { StartFieldDef, WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import type { TaskGraphEditorSession } from "../../taskGraphStore";
import { isProtectedTaskNode } from "./taskGraphEditorModel";
import { TaskNodeConfigPanel } from "./TaskNodeConfigPanel";
import { TaskSettingsPanel } from "./TaskSettingsPanel";
import { TaskTestRunSidebar } from "./TaskTestRunSidebar";

interface TaskGraphEditorSidePanelProps {
  testSidebarOpen: boolean;
  startFields: StartFieldDef[];
  running: boolean;
  selectedNode: Node<WorkflowNodeData> | null;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  meta: TaskGraphEditorSession["meta"];
  onRun: (values: Record<string, unknown>) => void;
  onSelectNode: (nodeId: string | null) => void;
  onCloseTestSidebar: () => void;
  onConfigChange: (nodeId: string, patch: Record<string, unknown>) => void;
  onEditSubgraph: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onMetaChange: (patch: Partial<TaskGraphEditorSession["meta"]>) => void;
}

export function TaskGraphEditorSidePanel({
  testSidebarOpen,
  startFields,
  running,
  selectedNode,
  nodes,
  edges,
  meta,
  onRun,
  onSelectNode,
  onCloseTestSidebar,
  onConfigChange,
  onEditSubgraph,
  onDeleteNode,
  onMetaChange,
}: TaskGraphEditorSidePanelProps) {
  if (testSidebarOpen) {
    return (
      <TaskTestRunSidebar
        fields={startFields}
        running={running}
        onStart={onRun}
        onSelectNode={onSelectNode}
        onClose={onCloseTestSidebar}
      />
    );
  }

  if (!selectedNode) {
    return <TaskSettingsPanel meta={meta} onChange={onMetaChange} />;
  }

  const protectedNode = isProtectedTaskNode(selectedNode);
  return (
    <TaskNodeConfigPanel
      node={selectedNode}
      nodes={nodes}
      edges={edges}
      onConfigChange={onConfigChange}
      onEditSubgraph={onEditSubgraph}
      onDelete={protectedNode ? undefined : onDeleteNode}
      onClose={() => onSelectNode(null)}
    />
  );
}
