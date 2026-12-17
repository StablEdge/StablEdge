import type { Edge, Node } from "@xyflow/react";
import type { DataType, WorkflowNodeData } from "../../../../types/workflow";
import { VariableRefInputBase } from "../../../flow/canvas/variableRef/VariableRefInputBase";
import { getTaskEffectiveOutputs, TASK_FLOW_REGISTRY } from "../../nodeRegistry";
import { INPUT_CLASS } from "../fieldStyles";

export interface TaskVariableContext {
  nodeId: string;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
}

const getTranslatedTaskOutputs: typeof getTaskEffectiveOutputs = (nodeType, config) =>
  getTaskEffectiveOutputs(nodeType, config).map((port) => ({
    ...port,
    label: TASK_FLOW_REGISTRY.translateLabel(port.label),
  }));

export function TaskVariableRefInput({
  value,
  onChange,
  variableContext,
  multiline,
  rows,
  placeholder,
  allowedDataTypes,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  variableContext: TaskVariableContext;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  allowedDataTypes?: DataType[];
  className?: string;
}) {
  return (
    <VariableRefInputBase
      value={value}
      onChange={onChange}
      nodes={variableContext.nodes}
      edges={variableContext.edges}
      selectedNodeId={variableContext.nodeId}
      getEffectiveOutputs={getTranslatedTaskOutputs}
      multiline={multiline}
      rows={rows}
      placeholder={placeholder}
      allowedDataTypes={allowedDataTypes}
      className={`${INPUT_CLASS} ${className}`}
    />
  );
}
