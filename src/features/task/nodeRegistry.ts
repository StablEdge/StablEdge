/**
 * 任务中心场景域的节点注册表（设计 §4.3 规则 2：palette 分域注册）。
 *
 * 核心图原语来自 `features/flow/nodes/defs`，本域按 Rust `TaskNode`
 * 闭集组装（含 iteration / loop / template / variable_aggregator），
 * 再追加任务节点包（script / agent / notify）。用 Flow 组装接口拼出
 * `TASK_NODE_TYPES` / palette，并注入 `FlowNodeRegistryProvider`。
 *
 * 本文件禁止内联任何节点定义。
 */
import type { NodeTypeDefinition, PortDefinition } from "../../types/workflow";
import type { NodeSpec } from "../flow/nodes/defs/nodeSpec";
import { startDef } from "../flow/nodes/defs/start";
import { endDef } from "../flow/nodes/defs/end";
import { textInputDef } from "../flow/nodes/defs/textInput";
import { llmDef } from "../flow/nodes/defs/llm";
import { conditionDef } from "../flow/nodes/defs/condition";
import { humanReviewDef } from "../flow/nodes/defs/humanReview";
import { codeDef } from "../flow/nodes/defs/code";
import { delayDef } from "../flow/nodes/defs/delay";
import { httpRequestDef } from "../flow/nodes/defs/httpRequest";
import { iterationDef } from "../flow/nodes/defs/iteration";
import { loopDef } from "../flow/nodes/defs/loop";
import { templateDef } from "../flow/nodes/defs/template";
import { variableAggregatorDef } from "../flow/nodes/defs/variableAggregator";
import {
  buildNodeTypes,
  computeEffectiveOutputs,
  type PaletteGroup,
} from "../flow/registry/nodeTypes";
import type { FlowNodeRegistry } from "../flow/canvas/registryContext";
import { nodePortIds } from "../flow/nodes/defs/ports";
import { tTasks } from "../../i18n/t";
import { TASK_NODE_LABEL_KEYS } from "./constants";
import { scriptDef } from "./nodes-def/script";
import { agentNodeDef } from "./nodes-def/agentNode";
import { notifyDef } from "./nodes-def/notify";
import { remoteDef } from "./nodes-def/remote";
import { imageGenDef } from "./nodes-def/imageGen";
import { videoGenDef } from "./nodes-def/videoGen";

/** 任务图节点闭集（与 Rust `TaskNode` discriminated union 一一对应）。 */
export const TASK_NODE_DEFS = [
  startDef,
  endDef,
  textInputDef,
  llmDef,
  conditionDef,
  humanReviewDef,
  scriptDef,
  agentNodeDef,
  notifyDef,
  remoteDef,
  delayDef,
  codeDef,
  templateDef,
  variableAggregatorDef,
  httpRequestDef,
  iterationDef,
  loopDef,
  imageGenDef,
  videoGenDef,
] as const satisfies readonly NodeSpec[];

export type TaskNodeType = (typeof TASK_NODE_DEFS)[number]["type"];

export const TASK_NODE_TYPES: Record<string, NodeTypeDefinition> = buildNodeTypes(TASK_NODE_DEFS);

export const TASK_NODE_IO: Record<TaskNodeType, { inputs: string[]; outputs: string[] }> =
  Object.fromEntries(
    TASK_NODE_DEFS.map((definition) => [definition.type, nodePortIds(definition)]),
  ) as Record<TaskNodeType, { inputs: string[]; outputs: string[] }>;

export function getTaskNodeTypeDef(type: string): NodeTypeDefinition | undefined {
  return TASK_NODE_TYPES[type];
}

export function getTaskNodeSpec(type: string): NodeSpec | undefined {
  return TASK_NODE_DEFS.find((definition) => definition.type === type);
}

export function getTaskEffectiveOutputs(
  nodeType: string,
  config: Record<string, unknown>,
): PortDefinition[] {
  return computeEffectiveOutputs(TASK_NODE_TYPES[nodeType], config);
}

/** 本域 palette（labelKey 走 `tasks` namespace）。 */
export const TASK_PALETTE_GROUPS: readonly PaletteGroup[] = [
  { labelKey: "palette.io", types: ["start", "end", "text_input"] },
  {
    labelKey: "palette.exec",
    types: ["script", "agent", "llm", "code", "http_request", "template", "variable_aggregator"],
  },
  {
    labelKey: "palette.control",
    types: ["condition", "iteration", "loop", "delay", "human_review", "notify", "remote"],
  },
];

/**
 * 注入给 Flow 画布展示件的任务域注册表。
 * label：`nodeType.*` → `tasks.node.*`；`port.*` → 本域词表。
 */
export const TASK_FLOW_REGISTRY: FlowNodeRegistry = {
  getDef: getTaskNodeTypeDef,
  getEffectiveOutputs: getTaskEffectiveOutputs,
  translateLabel: (labelKey: string, options?: Record<string, unknown>): string => {
    if (labelKey.startsWith("nodeType.")) {
      const type = labelKey.slice("nodeType.".length);
      const key = TASK_NODE_LABEL_KEYS[type];
      return key ? tTasks(key) : type;
    }
    if (labelKey.startsWith("port.") || labelKey.startsWith("node.")) {
      return tTasks(labelKey, options);
    }
    return labelKey;
  },
};
