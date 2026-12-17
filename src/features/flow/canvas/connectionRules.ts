/**
 * Flow 域连接合法性规则（画布通用层，与场景无关的纯函数）。
 *
 * 画布通用件归 Flow 域，场景域只负责组装。
 */
import type { Edge } from "@xyflow/react";
import type { PortDefinition, DataType } from "../../../types/workflow";
import { isAssignable, type TypeRef } from "../nodes/defs/dataType";

function typeRefOf(port: PortDefinition): TypeRef {
  return port.dataType === "list"
    ? { dataType: "list", elementType: port.elementType ?? "any" }
    : { dataType: port.dataType };
}

/**
 * 类型判定本体在 `nodes/defs/dataType.ts`，本函数只做端口 → 类型引用的取值。
 * 判定与"节点包升级兼容性"共用同一套规则，避免两处各写一份 subtyping。
 */
export function canConnect(
  sourcePort: PortDefinition | undefined,
  targetPort: PortDefinition | undefined,
): boolean {
  if (!sourcePort || !targetPort) return false;
  return isAssignable(typeRefOf(sourcePort), typeRefOf(targetPort));
}

export function inferEdgeDataType(sourcePort: PortDefinition | undefined): DataType {
  return sourcePort?.dataType ?? "any";
}

/** DFS cycle detection: would adding source→target create a cycle? */
export function wouldCreateCycle(source: string, target: string, edges: Edge[]): boolean {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.source) ?? [];
    list.push(e.target);
    adj.set(e.source, list);
  }
  // temporarily add the new edge
  const list = adj.get(source) ?? [];
  list.push(target);
  adj.set(source, list);

  const visited = new Set<string>();
  const stack = new Set<string>();

  function dfs(node: string): boolean {
    if (stack.has(node)) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    stack.add(node);
    for (const next of adj.get(node) ?? []) {
      if (dfs(next)) return true;
    }
    stack.delete(node);
    return false;
  }

  return dfs(target);
}
