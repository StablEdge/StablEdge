/**
 * 节点选择层（内测反馈 0100）的候选：拖出的是哪个口、哪些节点能接、接到哪个口、
 * 行右侧怎么写。类型判定一律走 `canConnect`（本体在 `isAssignable`），不另写规则。
 */
import type { FinalConnectionState, Node } from "@xyflow/react";

import type { DataType, PortDefinition, WorkflowNodeData } from "../../../../types/workflow";
import { canConnect } from "../../../flow/canvas/connectionRules";
import type { PaletteGroup } from "../../../flow/registry/nodeTypes";
import { buildTaskNodeDefaultConfig } from "../../builder/graphOpApplier";
import { isTaskNodeExecutionBlocked } from "../../constants";
import {
  getTaskEffectiveOutputs,
  getTaskNodeTypeDef,
  TASK_PALETTE_GROUPS,
} from "../../nodeRegistry";
import { NODE_PICKER, TASK_DATA_TYPE_LABEL_KEYS } from "./nodePickerConstants";
import { findTaskPort } from "./taskGraphEditorModel";

/** forward：从输出口拖出，新节点接在下游；reverse：从输入口拖出，新节点接在上游。 */
export type NodePickerDirection = "forward" | "reverse";

export interface NodePickerOrigin {
  nodeId: string;
  handleId: string;
  direction: NodePickerDirection;
  /** 拖出的那个口。 */
  port: PortDefinition;
}

export interface NodePickerCandidate {
  type: string;
  icon: string | undefined;
  /** 新节点上要连的口；接不上时为 `null`（置灰、不可选）。 */
  port: PortDefinition | null;
  /** 新节点朝向拖出口那一侧所有口的类型（去重），接不上时提示用。 */
  portTypes: DataType[];
}

export interface NodePickerGroup {
  labelKey: string;
  candidates: NodePickerCandidate[];
}

export function resolveNodePickerOrigin(
  nodes: readonly Node<WorkflowNodeData>[],
  fromHandle: FinalConnectionState["fromHandle"],
): NodePickerOrigin | null {
  if (!fromHandle?.id) return null;
  const direction: NodePickerDirection = fromHandle.type === "target" ? "reverse" : "forward";
  const port = findTaskPort(
    nodes,
    fromHandle.nodeId,
    fromHandle.id,
    direction === "forward" ? "out" : "in",
  );
  return port ? { nodeId: fromHandle.nodeId, handleId: fromHandle.id, direction, port } : null;
}

function candidateFor(
  type: string,
  origin: Pick<NodePickerOrigin, "direction" | "port">,
): NodePickerCandidate {
  const def = getTaskNodeTypeDef(type);
  const ports =
    origin.direction === "forward"
      ? (def?.inputs ?? [])
      : getTaskEffectiveOutputs(type, buildTaskNodeDefaultConfig(type));
  // 多个口都能接时取第一个。
  const port =
    ports.find((candidate) =>
      origin.direction === "forward"
        ? canConnect(origin.port, candidate)
        : canConnect(candidate, origin.port),
    ) ?? null;
  return {
    type,
    icon: def?.icon,
    port,
    portTypes: [...new Set(ports.map((candidate) => candidate.dataType))],
  };
}

/** 候选按节点库分组；排除项与节点库同一份（`excludedTypes`），另外排除暂不可执行的节点。 */
export function buildNodePickerGroups(
  origin: Pick<NodePickerOrigin, "direction" | "port">,
  excludedTypes: ReadonlySet<string>,
  groups: readonly PaletteGroup[] = TASK_PALETTE_GROUPS,
): NodePickerGroup[] {
  return groups
    .map((group) => ({
      labelKey: group.labelKey,
      candidates: group.types
        .filter((type) => !excludedTypes.has(type) && !isTaskNodeExecutionBlocked(type))
        .map((type) => candidateFor(type, origin)),
    }))
    .filter((group) => group.candidates.length > 0);
}

type Translate = (key: string, options?: Record<string, string>) => string;

/**
 * 行右侧说明。能接：正向「接 上下文」、反向「从 文本输出 口接出」；接不上：正向
 * 「要 文本 / 对象」、反向「只出 列表 / 数字」。新节点那一侧没有口时返回 `null`。
 */
export function describeNodePickerHint(
  candidate: NodePickerCandidate,
  direction: NodePickerDirection,
  translate: Translate,
): string | null {
  const forward = direction === "forward";
  if (candidate.port) {
    return translate(forward ? "graph.nodePicker.connectTo" : "graph.nodePicker.connectFrom", {
      port: translate(candidate.port.label),
    });
  }
  if (candidate.portTypes.length === 0) return null;
  const types = candidate.portTypes
    .map((dataType) => translate(TASK_DATA_TYPE_LABEL_KEYS[dataType]))
    .join(NODE_PICKER.typeSeparator);
  return translate(forward ? "graph.nodePicker.requires" : "graph.nodePicker.provides", { types });
}
