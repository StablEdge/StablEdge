/**
 * 节点选择层（内测反馈 0100）的交互逻辑：何时弹、搜索过滤、键盘怎么跳、新节点落在哪、
 * 补哪条边。候选本身怎么算见 `nodePickerCandidates`；组件和 hook 只做组装。
 */
import type { Connection, Edge, FinalConnectionState, XYPosition } from "@xyflow/react";

import type { PortDefinition } from "../../../../types/workflow";
import type {
  NodePickerCandidate,
  NodePickerDirection,
  NodePickerGroup,
  NodePickerOrigin,
} from "./nodePickerCandidates";
import {
  FLOW_NODE_SELECTOR,
  TASK_NODE_CARD_HALF_HEIGHT,
  TASK_NODE_CARD_WIDTH,
} from "./nodePickerConstants";
import { isTaskConnectionAllowed } from "./taskGraphEditorModel";

type DropState = Pick<FinalConnectionState, "isValid" | "toNode" | "fromHandle">;

/**
 * 只有落在空白处（没吸附到任何端口，`isValid === null`）才弹。`false` 表示停在了
 * 类型不兼容的端口上，不能当空白处理；落在节点卡片上也不弹。
 */
export function shouldOpenNodePicker(state: DropState, target: EventTarget | null): boolean {
  if (!state.fromHandle || state.isValid !== null || state.toNode) return false;
  const element = target as Element | null;
  return typeof element?.closest !== "function" || element.closest(FLOW_NODE_SELECTOR) === null;
}

/** 松手点的屏幕坐标（鼠标取 client，触摸取最后离开的那根手指）。 */
export function clientPointOf(event: MouseEvent | TouchEvent): XYPosition | null {
  if ("changedTouches" in event) {
    const touch = event.changedTouches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  return { x: event.clientX, y: event.clientY };
}

/** 按展示名（i18n 之后）过滤，大小写不敏感；空组去掉。 */
export function filterNodePickerGroups(
  groups: readonly NodePickerGroup[],
  query: string,
  labelOf: (type: string) => string,
): NodePickerGroup[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      candidates: group.candidates.filter((candidate) =>
        labelOf(candidate.type).toLocaleLowerCase().includes(needle),
      ),
    }))
    .filter((group) => group.candidates.length > 0);
}

export function flattenNodePickerGroups(groups: readonly NodePickerGroup[]): NodePickerCandidate[] {
  return groups.flatMap((group) => group.candidates);
}

export function firstEnabledType(items: readonly NodePickerCandidate[]): string | null {
  return items.find((item) => item.port !== null)?.type ?? null;
}

/** ↑↓ 键高亮移动：跳过置灰项，首尾循环；没有可选项时返回 `null`。 */
export function stepEnabledType(
  items: readonly NodePickerCandidate[],
  current: string | null,
  delta: 1 | -1,
): string | null {
  const enabled = items.filter((item) => item.port !== null);
  if (enabled.length === 0) return null;
  const index = enabled.findIndex((item) => item.type === current);
  if (index < 0) return delta > 0 ? enabled[0].type : enabled[enabled.length - 1].type;
  return enabled[(index + delta + enabled.length) % enabled.length].type;
}

/**
 * 新节点左上角：正向让左侧输入口对准松手点，反向再往左挪一个卡片宽，让右侧输出口对准松手点。
 */
export function pickedNodePosition(
  dropFlowPoint: XYPosition,
  direction: NodePickerDirection,
): XYPosition {
  return {
    x: dropFlowPoint.x - (direction === "reverse" ? TASK_NODE_CARD_WIDTH : 0),
    y: dropFlowPoint.y - TASK_NODE_CARD_HALF_HEIGHT,
  };
}

/** 正向：原输出口 → 新节点输入口；反向：新节点输出口 → 原输入口。 */
export function buildPickedConnection(
  origin: NodePickerOrigin,
  newNodeId: string,
  newPort: PortDefinition,
): { connection: Connection; sourcePort: PortDefinition; targetPort: PortDefinition } {
  const forward = origin.direction === "forward";
  const near = { node: origin.nodeId, handle: origin.handleId, port: origin.port };
  const added = { node: newNodeId, handle: newPort.id, port: newPort };
  const source = forward ? near : added;
  const target = forward ? added : near;
  return {
    connection: {
      source: source.node,
      sourceHandle: source.handle,
      target: target.node,
      targetHandle: target.handle,
    },
    sourcePort: source.port,
    targetPort: target.port,
  };
}

/** 与画布 `isValidConnection` 同一套判定：类型可赋值且不成环。 */
export function isPickedConnectionValid(
  picked: ReturnType<typeof buildPickedConnection>,
  edges: Edge[],
): boolean {
  return isTaskConnectionAllowed(picked.connection, picked.sourcePort, picked.targetPort, edges);
}
