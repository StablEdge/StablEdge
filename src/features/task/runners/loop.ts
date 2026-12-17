import type { Node } from "@xyflow/react";
import type { TaskGraph } from "../../../generated/commands";
import type { WorkflowNodeData } from "../../../types/workflow";
import { resolveTemplateValue } from "../../flow/engine/inputResolver";
import type { ExecContext } from "../../flow/engine/types";
import type { ConditionClause } from "../../flow/nodes/defs/nodeSpec";
import { evaluateConditionOperator } from "../../flow/nodes/runners/condition";
import { taskGraphToFlow } from "../graphAdapter";

function getEndResult(graph: TaskGraph, outputs: Map<string, Record<string, unknown>>): unknown {
  const end = graph.nodes.find((candidate) => candidate.type === "end");
  return end ? outputs.get(end.id)?.result : undefined;
}

function clauseMatches(
  clause: ConditionClause,
  fallback: unknown,
  outputs: Map<string, Record<string, unknown>>,
): boolean {
  const left = clause.left.trim() ? resolveTemplateValue(clause.left, outputs) : fallback;
  const right = resolveTemplateValue(clause.right, outputs);
  return evaluateConditionOperator(clause.operator, left, right);
}

export async function execLoop(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const config = node.data.config;
  const graph = config.subgraph as TaskGraph;
  const flow = taskGraphToFlow(graph);
  if (!ctx.runSubflow) throw new Error("当前执行器不支持循环子图");
  const clauses = (config.break_conditions ?? []) as ConditionClause[];
  const maxLoops = Math.max(1, Math.min(1000, Number(config.max_loops ?? 10)));
  let previous: unknown = inputs.input;
  let passes = 0;
  for (; passes < maxLoops; passes += 1) {
    if (ctx.cancelled()) break;
    const run = await ctx.runSubflow(flow.nodes, flow.edges, {
      startInputs: { previous, pass: passes },
      scope: `${node.id}/${passes}`,
    });
    if (run.failedNodeId) throw new Error(`第 ${passes + 1} 次循环失败: ${run.failedNodeId}`);
    previous = getEndResult(graph, run.outputs);
    const shouldBreak =
      clauses.length > 0 &&
      (config.logical_operator === "or"
        ? clauses.some((clause) => clauseMatches(clause, previous, run.outputs))
        : clauses.every((clause) => clauseMatches(clause, previous, run.outputs)));
    ctx.updateProgress(node.id, Math.round(((passes + 1) / maxLoops) * 100));
    if (shouldBreak) {
      passes += 1;
      break;
    }
  }
  return { output: previous, passes };
}
