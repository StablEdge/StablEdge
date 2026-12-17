/**
 * 画布态（React Flow 节点 / 边 + 元信息）⇄ `TaskDefinition` 读取与落盘的单一实现。
 *
 * 任务画布编辑器与对话页任务档共用：元信息校验 → 脚本源码换规范文件名 →
 * 图换形 → `task_save`。脚本文件名单点在 Rust，前端禁止自拼（设计 §5.1）。
 */
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../types/workflow";
import { tTasks } from "../../i18n/t";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { TASK_SCHEMA_VERSION } from "./constants";
import { flowToTaskGraph, taskGraphToFlow } from "./graphAdapter";
import { isMonthlyExpr, parseMonthlyExpr } from "./templates/scheduleRule";
import type { TaskDefinition, TaskGraph, TaskMetaForm, TaskSchedule } from "./types";

/** 新建任务的初始图：仅 start / end 锚点（Rust 结构校验的最小合法形状）。 */
export const BLANK_TASK_GRAPH: TaskGraph = {
  nodes: [
    { type: "start", id: "start" },
    { type: "end", id: "end" },
  ],
  edges: [],
  layout: {},
};

/** daily 调度表达式格式（Rust `parse_hhmm` 同语义）。 */
const DAILY_EXPR_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** 元信息校验（保存前单点）；返回 `tasks` namespace 文案键，`null` = 通过。 */
export function validateTaskMeta(meta: TaskMetaForm): string | null {
  if (!meta.name.trim()) return "error.nameRequired";
  if (meta.scheduleKind === "interval") {
    const minutes = Number(meta.scheduleExpr.trim());
    if (!Number.isInteger(minutes) || minutes <= 0) return "error.intervalInvalid";
  }
  if (meta.scheduleKind === "daily" && isMonthlyExpr(meta.scheduleExpr)) {
    return parseMonthlyExpr(meta.scheduleExpr) ? null : "error.monthlyInvalid";
  }
  if (meta.scheduleKind === "daily" && !DAILY_EXPR_RE.test(meta.scheduleExpr.trim())) {
    return "error.dailyInvalid";
  }
  return null;
}

function metaToSchedule(meta: TaskMetaForm): TaskSchedule | null {
  if (meta.scheduleKind === "none") return null;
  return {
    kind: meta.scheduleKind,
    expr: meta.scheduleExpr.trim(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export interface TaskPersistSource {
  taskId: string;
  createdAt: string;
  workspace: string | null;
  meta: TaskMetaForm;
}

export interface TaskPersistResult {
  definition: TaskDefinition;
  /** script 节点已回填规范 `scriptFile` 的节点列表。 */
  nodes: Node<WorkflowNodeData>[];
}

export interface TaskFlowLoaded extends TaskPersistSource {
  definition: TaskDefinition;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
}

/** 读取已保存任务并还原为画布态；script 节点回读源码到 `sourceDraft`。 */
export async function loadTaskDefinitionFlow(taskId: string): Promise<TaskFlowLoaded> {
  const definition = await invokeCmd(CMD.TASK_GET, { taskId });
  const { nodes, edges } = taskGraphToFlow(definition.graph);
  for (const node of nodes) {
    if (node.data.nodeType !== "script") continue;
    const fileName = String(node.data.config.scriptFile ?? "");
    if (!fileName) continue;
    node.data.config.sourceDraft = await invokeCmd(CMD.TASK_SCRIPT_GET, { taskId, fileName });
  }
  return {
    definition,
    taskId,
    createdAt: definition.createdAt,
    workspace: definition.workspace ?? null,
    meta: {
      name: definition.name,
      description: definition.description ?? "",
      scheduleKind: definition.schedule ? definition.schedule.kind : "none",
      scheduleExpr: definition.schedule?.expr ?? "",
      enabled: definition.enabled,
    },
    nodes,
    edges,
  };
}

/** 校验并落盘；校验失败抛出已本地化的错误。 */
export async function persistTaskDefinition(
  source: TaskPersistSource,
  nodes: Node<WorkflowNodeData>[],
  edges: Edge<WorkflowEdgeData>[],
): Promise<TaskPersistResult> {
  const invalidKey = validateTaskMeta(source.meta);
  if (invalidKey) throw new Error(tTasks(invalidKey));
  const scopeToken = requireAccountScopeToken();
  const resolved = await Promise.all(
    nodes.map(async (node) => {
      if (node.data.nodeType !== "script") return node;
      const cfg = node.data.config;
      const scriptFile = await invokeCmd(CMD.TASK_SCRIPT_SAVE, {
        taskId: source.taskId,
        nodeId: node.id,
        runtime: cfg.runtime === "node" ? "node" : "python",
        content: String(cfg.sourceDraft ?? ""),
        scopeToken,
      });
      return { ...node, data: { ...node.data, config: { ...cfg, scriptFile } } };
    }),
  );
  const schedule = metaToSchedule(source.meta);
  const definition: TaskDefinition = {
    schemaVersion: TASK_SCHEMA_VERSION,
    id: source.taskId,
    name: source.meta.name.trim(),
    description: source.meta.description.trim() || undefined,
    // 无 schedule 恒 enabled=false；定时任务由设置面板开关决定。
    enabled: schedule ? source.meta.enabled : false,
    schedule,
    workspace: source.workspace,
    graph: flowToTaskGraph(resolved, edges),
    createdAt: source.createdAt,
    updatedAt: new Date().toISOString(),
  };
  await invokeCmd(CMD.TASK_SAVE, { definition, scopeToken });
  return { definition, nodes: resolved };
}
