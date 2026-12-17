import type { NodeExecutor } from "../../flow/engine/types";
import { execPassthrough } from "../../flow/nodes/runners";

export function pickNodeExecutors(
  source: Record<string, NodeExecutor>,
  types: readonly string[],
): Record<string, NodeExecutor> {
  const next: Record<string, NodeExecutor> = {};
  for (const type of types) {
    const executor = source[type];
    if (executor) next[type] = executor;
  }
  return next;
}

export const graphNodeFallback = execPassthrough;
