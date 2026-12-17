/**
 * 内置模板目录 + 启用前确认页的节点摘要 / 权限汇总。
 *
 * 模板资源由前端 import 打进包里（不走 tauri resources）；权限码取自
 * `protocol/node-v1/registry.json` 的节点级 `permissions`（与 NodeSpec 预声明同源）。
 */
import registry from "../../../../protocol/node-v1/registry.json";
import type { TaskGraph } from "../types";
import dailyReminder from "./builtin/daily-reminder.json";
import monthlyBillReminder from "./builtin/monthly-bill-reminder.json";
import priceMonitor from "./builtin/price-monitor.json";
import { parseTaskTemplate, type TaskTemplate } from "./types";

const BUILTIN_TEMPLATE_SOURCES: readonly unknown[] = [
  dailyReminder,
  monthlyBillReminder,
  priceMonitor,
];

export const BUILTIN_TEMPLATES: readonly TaskTemplate[] = BUILTIN_TEMPLATE_SOURCES.map(
  parseTaskTemplate,
).filter((template): template is TaskTemplate => template !== null);

export function findTemplate(id: string): TaskTemplate | undefined {
  return BUILTIN_TEMPLATES.find((template) => template.id === id);
}

export function nodePermissions(nodeType: string): string[] {
  return registry.nodes.find((node) => node.type === nodeType)?.permissions ?? [];
}

/** 图中全部节点所需权限（去重，保持出现顺序）。 */
export function graphPermissions(graph: TaskGraph): string[] {
  return [...new Set(graph.nodes.flatMap((node) => nodePermissions(node.type)))];
}

const ANCHOR_TYPES = new Set(["start", "end"]);

export interface NodeSummary {
  id: string;
  type: string;
  permissions: string[];
}

/** 确认页的节点摘要：按图中顺序列出非锚点节点及其权限。 */
export function summarizeGraph(graph: TaskGraph): NodeSummary[] {
  return graph.nodes
    .filter((node) => !ANCHOR_TYPES.has(node.type))
    .map((node) => ({ id: node.id, type: node.type, permissions: nodePermissions(node.type) }));
}
