/**
 * P7-3 抽出：input resolver / 模板变量替换。
 *
 * - `resolveInputs`：按入边 portId 把上游 outputs 拉成本节点的 inputs 字典。
 * - `resolveTemplateValue` / `resolveConfigString`：解析 `{{nodeId.portId}}`
 *   形式的变量引用，区分整段精确匹配（保留原始类型）与字符串内嵌（强转字符串）。
 *
 * 模板变量真源仍是 `outputs` Map，未跑完的引用会立刻抛错——这是与之前一致
 * 的"上游不可用 = 节点失败"语义。
 */
import type { Edge } from "@xyflow/react";
import type { WorkflowEdgeData } from "../../../types/workflow";

const VAR_REF_RE = /\{\{([^.\s}]+)\.([^}\s]+)\}\}/g;

export function resolveInputs(
  nodeId: string,
  edges: Edge<WorkflowEdgeData>[],
  outputs: Map<string, Record<string, unknown>>,
): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  const assignedPorts = new Set<string>();
  for (const e of edges) {
    if (e.target !== nodeId) continue;
    const srcOut = outputs.get(e.source);
    if (!srcOut) continue;
    const srcPort = e.data?.sourcePort || e.sourceHandle || "";
    const tgtPort = e.data?.targetPort || e.targetHandle || "";
    if (srcPort && tgtPort && srcOut[srcPort] !== undefined) {
      if (!assignedPorts.has(tgtPort)) {
        inputs[tgtPort] = srcOut[srcPort];
      } else {
        inputs[tgtPort] =
          Array.isArray(inputs[tgtPort]) && assignedPorts.has(`${tgtPort}:multi`)
            ? [...(inputs[tgtPort] as unknown[]), srcOut[srcPort]]
            : [inputs[tgtPort], srcOut[srcPort]];
        assignedPorts.add(`${tgtPort}:multi`);
      }
      assignedPorts.add(tgtPort);
    }
  }
  return inputs;
}

export function stringifyResolvedValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function getReferencedOutput(
  refNodeId: string,
  refPortId: string,
  outputs: Map<string, Record<string, unknown>>,
): unknown {
  const nodeOut = outputs.get(refNodeId);
  if (!nodeOut || nodeOut[refPortId] === undefined) {
    throw new Error(`引用变量不可用: {{${refNodeId}.${refPortId}}}`);
  }
  return nodeOut[refPortId];
}

export function resolveTemplateValue(
  value: unknown,
  outputs: Map<string, Record<string, unknown>>,
): unknown {
  if (typeof value !== "string" || !value.includes("{{")) return value;

  const exact = value.match(/^\{\{([^.\s}]+)\.([^}\s]+)\}\}$/);
  if (exact) {
    return getReferencedOutput(exact[1], exact[2], outputs);
  }

  return value.replace(VAR_REF_RE, (_match, refNodeId: string, refPortId: string) =>
    stringifyResolvedValue(getReferencedOutput(refNodeId, refPortId, outputs)),
  );
}

export function resolveConfigString(
  value: unknown,
  outputs: Map<string, Record<string, unknown>>,
): string {
  return stringifyResolvedValue(resolveTemplateValue(value, outputs));
}
