import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { resolveConfigString } from "../../engine/inputResolver";
import type { ExecContext } from "../../engine/types";

export async function execTemplate(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  return { text: resolveConfigString(node.data.config.template ?? "", ctx.outputs) };
}
