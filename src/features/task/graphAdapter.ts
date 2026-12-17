/**
 * TaskGraph（Rust typed 存储形状）↔ Flow 引擎 / 画布图形状的适配器。
 *
 * - [`taskGraphToFlow`]：执行与画布共用（画布需要 position / handle，
 *   执行引擎忽略它们）。有存盘坐标用存盘的，老图没有 `layout` 时按拓扑
 *   分层补齐，避免打开就把用户排过的图打回直排。
 * - [`flowToTaskGraph`]：画布保存回 typed `TaskGraph`（未知节点类型即
 *   抛错——闭集与 Rust discriminated union 对齐，结构校验兜底在 Rust）。
 * - wire config（camelCase，Rust serde 形状）与通用 runner 读的
 *   snake_case 键（`system_prompt` / `max_passes` / `max_length`）在此
 *   双向换形，换形单点收敛本文件。
 *
 * 纯函数、无 IO，可单测。
 */
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../types/workflow";
import { runnerConfigToWire, wireConfigToRunner } from "../flow/nodes/defs/nodeSpec";
import { tTasks } from "../../i18n/t";
import { TASK_NODE_LABEL_KEYS } from "./constants";
import { getTaskEffectiveOutputs, getTaskNodeSpec } from "./nodeRegistry";
import type { TaskEdge, TaskGraph, TaskNode } from "./types";

/** 自动布局网格（列宽 / 行高 / 画布留白）。 */
const LAYOUT = { colWidth: 320, rowHeight: 180, marginX: 40, marginY: 40 } as const;

/** start / end 是图的结构锚点，画布上不可删（Rust 校验硬性要求）。 */
const UNDELETABLE_TYPES = new Set(["start", "end"]);

// ── wire config ↔ runner config 换形（字段映射由 NodeSpec 驱动） ──

function toRunnerConfig(type: string, config: Record<string, unknown>): Record<string, unknown> {
  const spec = getTaskNodeSpec(type);
  return spec ? wireConfigToRunner(spec, config) : { ...config };
}

function toWireConfig(type: string, config: Record<string, unknown>): Record<string, unknown> {
  const spec = getTaskNodeSpec(type);
  if (!spec) throw new Error(tTasks("error.unknownNodeType", { type }));
  return runnerConfigToWire(spec, config);
}

/**
 * 画布节点 → typed `TaskNode`。`sourceDraft`（script 源码的前端暂存键）
 * 不入 wire config；未知类型抛错（palette 是闭集，正常路径不可达）。
 */
function flowNodeToTaskNode(node: Node<WorkflowNodeData>): TaskNode {
  const id = node.id;
  const config = toWireConfig(node.data.nodeType, node.data.config);
  switch (node.data.nodeType) {
    case "start":
      return { type: "start", id, config } as TaskNode;
    case "end":
      return { type: "end", id };
    case "text_input":
      return { type: "text_input", id, config } as TaskNode;
    case "llm":
      return { type: "llm", id, config } as TaskNode;
    case "condition":
      return { type: "condition", id, config } as TaskNode;
    case "human_review":
      return { type: "human_review", id, config } as TaskNode;
    case "script":
      return { type: "script", id, config } as TaskNode;
    case "agent":
      return { type: "agent", id, config } as TaskNode;
    case "notify":
      return { type: "notify", id, config } as TaskNode;
    case "remote":
      return { type: "remote", id, config } as TaskNode;
    case "delay":
      return { type: "delay", id, config } as TaskNode;
    case "code":
      return { type: "code", id, config } as TaskNode;
    case "template":
      return { type: "template", id, config } as TaskNode;
    case "variable_aggregator":
      return { type: "variable_aggregator", id, config } as TaskNode;
    case "http_request":
      return { type: "http_request", id, config } as TaskNode;
    case "iteration":
      return { type: "iteration", id, config } as TaskNode;
    case "loop":
      return { type: "loop", id, config } as TaskNode;
    case "image_gen":
      return { type: "image_gen", id, config } as TaskNode;
    case "video_gen":
      return { type: "video_gen", id, config } as TaskNode;
    default:
      throw new Error(tTasks("error.unknownNodeType", { type: node.data.nodeType }));
  }
}

// ── 自动布局：拓扑分层（最长路径层级），同层纵向排开 ──

function layoutPositions(graph: TaskGraph): Map<string, { x: number; y: number }> {
  const level = new Map<string, number>();
  for (const n of graph.nodes) level.set(n.id, 0);
  // 松弛 |V| 轮足以收敛（保存侧已拒环，防御性上限避免死循环）。
  for (let i = 0; i < graph.nodes.length; i += 1) {
    let changed = false;
    for (const e of graph.edges) {
      const next = (level.get(e.from) ?? 0) + 1;
      if (next > (level.get(e.to) ?? 0)) {
        level.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const rowsPerLevel = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of graph.nodes) {
    const lv = level.get(n.id) ?? 0;
    const row = rowsPerLevel.get(lv) ?? 0;
    rowsPerLevel.set(lv, row + 1);
    pos.set(n.id, {
      x: LAYOUT.marginX + lv * LAYOUT.colWidth,
      y: LAYOUT.marginY + row * LAYOUT.rowHeight,
    });
  }
  return pos;
}

/** 拓扑序节点类型链（列表卡片的 flow 预览条数据）。 */
export function taskGraphTopoTypes(graph: TaskGraph): string[] {
  const pos = layoutPositions(graph);
  return [...graph.nodes]
    .sort((a, b) => {
      const pa = pos.get(a.id)!;
      const pb = pos.get(b.id)!;
      return pa.x - pb.x || pa.y - pb.y;
    })
    .map((n) => n.type);
}

export function taskNodeLabel(type: string): string {
  return TASK_NODE_LABEL_KEYS[type] ? tTasks(TASK_NODE_LABEL_KEYS[type]) : type;
}

export function taskGraphToFlow(graph: TaskGraph): {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
} {
  const fallback = layoutPositions(graph);
  const saved = graph.layout ?? {};
  const nodes: Node<WorkflowNodeData>[] = graph.nodes.map((n) => {
    const stored = saved[n.id];
    return {
      id: n.id,
      type: "workflowNode",
      position: stored ?? fallback.get(n.id) ?? { x: 0, y: 0 },
      deletable: !UNDELETABLE_TYPES.has(n.type),
      data: {
        nodeType: n.type,
        label: taskNodeLabel(n.type),
        config: toRunnerConfig(n.type, { ...(n.config ?? {}) } as Record<string, unknown>),
        runStatus: "idle",
        progress: 0,
        passCount: 0,
        durationMs: null,
        tokenCount: null,
        inputData: {},
        outputData: {},
        outputAssets: [],
        error: null,
      },
    };
  });

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const edges: Edge<WorkflowEdgeData>[] = graph.edges.map((e) => {
    const sourceNode = nodesById.get(e.from);
    const sourcePort = sourceNode
      ? getTaskEffectiveOutputs(sourceNode.data.nodeType, sourceNode.data.config).find(
          (port) => port.id === e.fromPort,
        )
      : undefined;
    return {
      id: `${e.from}:${e.fromPort}->${e.to}:${e.toPort}`,
      type: "dataFlowEdge",
      source: e.from,
      sourceHandle: e.fromPort,
      target: e.to,
      targetHandle: e.toPort,
      data: {
        sourcePort: e.fromPort,
        targetPort: e.toPort,
        dataType: sourcePort?.dataType ?? "any",
        isCycleEdge: false,
      },
    };
  });

  return { nodes, edges };
}

/** 画布形状 → typed `TaskGraph`（保存路径；结构校验兜底在 Rust）。 */
export function flowToTaskGraph(
  nodes: Node<WorkflowNodeData>[],
  edges: Edge<WorkflowEdgeData>[],
): TaskGraph {
  const taskEdges: TaskEdge[] = edges.map((e) => ({
    from: e.source,
    fromPort: e.data?.sourcePort ?? e.sourceHandle ?? "trigger",
    to: e.target,
    toPort: e.data?.targetPort ?? e.targetHandle ?? "trigger",
  }));
  const layout: Record<string, { x: number; y: number }> = {};
  for (const node of nodes) {
    layout[node.id] = { x: node.position.x, y: node.position.y };
  }
  return { nodes: nodes.map(flowNodeToTaskNode), edges: taskEdges, layout };
}
