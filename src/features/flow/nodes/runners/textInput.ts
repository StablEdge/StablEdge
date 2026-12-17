/** text_input 节点 runner：解析 content 中的变量引用，按 max_length 截断。 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { resolveConfigString } from "../../engine/inputResolver";
import type { ExecContext } from "../../engine/types";
import type { TextInputRunnerConfig } from "../defs/textInput";

export async function execTextInput(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const config = node.data.config as TextInputRunnerConfig;
  const maxLen = Number(config.max_length ?? 0);
  let text = resolveConfigString(config.content ?? "", ctx.outputs);
  if (maxLen > 0) text = text.slice(0, maxLen);
  return { text };
}
