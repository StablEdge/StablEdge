import type { Node } from "@xyflow/react";
import type { TaskGraph } from "../../../generated/commands";
import type { WorkflowNodeData } from "../../../types/workflow";
import { resolveTemplateValue } from "../../flow/engine/inputResolver";
import type { ExecContext } from "../../flow/engine/types";
import { taskGraphToFlow } from "../graphAdapter";

function endResult(graph: TaskGraph, outputs: Map<string, Record<string, unknown>>): unknown {
  const end = graph.nodes.find((candidate) => candidate.type === "end");
  return end ? outputs.get(end.id)?.result : undefined;
}

export async function execIteration(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const config = node.data.config;
  const resolved = inputs.items ?? resolveTemplateValue(config.items ?? "", ctx.outputs);
  if (!Array.isArray(resolved)) throw new Error("迭代节点输入必须是数组");
  const max = Math.max(1, Math.min(1000, Number(config.max_iterations ?? 100)));
  if (resolved.length > max) throw new Error(`迭代项数量 ${resolved.length} 超过上限 ${max}`);
  const graph = config.subgraph as TaskGraph;
  const flow = taskGraphToFlow(graph);
  if (!ctx.runSubflow) throw new Error("当前执行器不支持迭代子图");
  const results: unknown[] = [];
  for (let index = 0; index < resolved.length; index += 1) {
    if (ctx.cancelled()) break;
    const run = await ctx.runSubflow(flow.nodes, flow.edges, {
      startInputs: { item: resolved[index], index },
      scope: `${node.id}/${index}`,
    });
    if (run.failedNodeId) {
      if (config.error_strategy !== "continue") {
        throw new Error(`第 ${index + 1} 次迭代失败: ${run.failedNodeId}`);
      }
      results.push(null);
    } else {
      results.push(endResult(graph, run.outputs));
    }
    ctx.updateProgress(node.id, Math.round(((index + 1) / Math.max(resolved.length, 1)) * 100));
  }
  return { results, count: results.length };
}
