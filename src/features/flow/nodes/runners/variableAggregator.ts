import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { stringifyResolvedValue } from "../../engine/inputResolver";
import type { ExecContext } from "../../engine/types";

export async function execVariableAggregator(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  _ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const values = Array.isArray(inputs.inputs)
    ? inputs.inputs
    : inputs.inputs === undefined
      ? []
      : [inputs.inputs];
  const strategy = String(node.data.config.strategy ?? "first");
  if (strategy === "list") return { output: values };
  if (strategy === "join") {
    const separator = String(node.data.config.separator ?? "\n");
    return { output: values.map(stringifyResolvedValue).join(separator) };
  }
  return { output: values.find((value) => value !== undefined && value !== null) ?? null };
}
