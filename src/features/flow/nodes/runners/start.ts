/**
 * start 节点 runner。
 *
 * 优先取当前执行上下文注入的运行时值，否则用 field 的
 * defaultValue；start 永远输出 `trigger: true`，下游 dataFlowEdge 可用作
 * 触发信号。
 */
import type { Node } from "@xyflow/react";
import type { StartFieldDef, WorkflowNodeData } from "../../../../types/workflow";
import type { StartRunnerConfig } from "../defs/start";
import type { ExecContext } from "../../engine/types";

export async function execStart(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const config = node.data.config as StartRunnerConfig;
  const fields = (config.fields ?? []) as StartFieldDef[];
  const overrides = ctx.startInputs ?? {};
  const result: Record<string, unknown> = { ...overrides, trigger: true };
  for (const f of fields) {
    result[f.id] = overrides[f.id] ?? f.defaultValue ?? "";
  }
  return result;
}
