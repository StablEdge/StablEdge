/**
 * 标签栏胶囊的纯布局与拖拽规划：哪些标签进胶囊、显示顺序、未打开的协作对话占位，
 * 以及排序 / 合并落点该翻译成什么操作。未固定时协作对话收在下拉里，固定展开后常驻标签栏。
 */
import type { TabReorderPlacement } from "../../../shared/ui/WorkspaceTabBar";
import { MERGE_REASON } from "./constants";
import {
  canLink,
  masterOf,
  slaveIdsOf,
  type MergeVerdict,
  type ThreadLinkGroups,
} from "./threadLinkModel";

export interface CapsuleRun {
  masterId: string;
  /** 胶囊里紧跟主标签显示的已打开从对话标签：固定展开时全部，否则只有当前选中的那一个。 */
  openSlaves: string[];
  /** 固定展开时显示为斜体半透明占位的未打开从对话。 */
  ghostSlaves: string[];
  slaveCount: number;
  expanded: boolean;
}

export interface CapsuleLayout {
  /** 标签栏里的显示顺序（只含真实标签）。 */
  order: string[];
  /** 标签 id → 所在胶囊的主对话 id。 */
  capsuleOf: Record<string, string>;
  runs: Record<string, CapsuleRun>;
}

/**
 * 主对话标签开着时组成胶囊：固定展开时已开的从对话全部紧跟主标签、未开的显示占位；
 * 未固定时只留当前选中的从对话，其余收进下拉。主对话没开着的从对话标签照常按原位置显示。
 */
export function arrangeCapsuleTabs(
  tabIds: readonly string[],
  groups: ThreadLinkGroups,
  isExpanded: (masterId: string) => boolean,
  activeId: string | null,
): CapsuleLayout {
  const open = new Set(tabIds);
  const order: string[] = [];
  const capsuleOf: Record<string, string> = {};
  const runs: Record<string, CapsuleRun> = {};
  const placed = new Set<string>();
  for (const id of tabIds) {
    if (placed.has(id)) continue;
    const master = masterOf(groups, id);
    if (master && open.has(master)) continue;
    placed.add(id);
    order.push(id);
    const slaves = slaveIdsOf(groups, id);
    if (slaves.length === 0) continue;
    const expanded = isExpanded(id);
    capsuleOf[id] = id;
    const openSlaves = slaves.filter((s) => open.has(s) && (expanded || s === activeId));
    for (const slave of openSlaves) {
      placed.add(slave);
      order.push(slave);
      capsuleOf[slave] = id;
    }
    for (const slave of slaves) if (open.has(slave)) placed.add(slave);
    runs[id] = {
      masterId: id,
      openSlaves,
      ghostSlaves: expanded ? slaves.filter((s) => !open.has(s)) : [],
      slaveCount: slaves.length,
      expanded,
    };
  }
  return { order, capsuleOf, runs };
}

/** 拖到胶囊上任意位置 = 加入该主对话；否则就是目标标签本身。 */
export function resolveMergeTarget(layout: CapsuleLayout, targetId: string): string {
  return layout.capsuleOf[targetId] ?? targetId;
}

export function verdictForMerge(
  groups: ThreadLinkGroups,
  layout: CapsuleLayout,
  sourceId: string,
  targetId: string,
): MergeVerdict {
  return canLink(groups, sourceId, resolveMergeTarget(layout, targetId));
}

/**
 * 这次拖动是否可能是「设为主从」：只有能合并、或仅因从对话数到上限而不能合并的才进入合并态。
 * 主对话标签（整组）、组内拖动、拖到层级不合法的目标上，用户只可能是在排序：中区照常走排序，
 * 否则中区停留后会标红、松手被当成取消，标签组就拖不动了。
 */
export function canStartMergeDrag(
  groups: ThreadLinkGroups,
  layout: CapsuleLayout,
  sourceId: string,
  targetId: string,
): boolean {
  const verdict = verdictForMerge(groups, layout, sourceId, targetId);
  return verdict.ok || verdict.reasonKey === MERGE_REASON.LIMIT;
}

export type ReorderPlan =
  | { kind: "tabs"; dragId: string; targetId: string; placement: TabReorderPlacement }
  | { kind: "slaves"; masterId: string; slaveIds: string[] }
  | { kind: "unlink"; slaveId: string; then: { targetId: string; placement: TabReorderPlacement } };

/** 落点在胶囊里时换算到胶囊边界：胶囊整体占一个位置。 */
function outerTarget(
  layout: CapsuleLayout,
  targetId: string,
  placement: TabReorderPlacement,
): { targetId: string; placement: TabReorderPlacement } {
  const master = layout.capsuleOf[targetId];
  if (!master) return { targetId, placement };
  if (targetId === master && placement === "before") return { targetId: master, placement };
  return { targetId: master, placement: "after" };
}

/**
 * 排序落点翻译：胶囊内拖动 = 调整从对话顺序；从胶囊拖到外面 = 解除后再排到落点；
 * 其余照常重排标签（落点在胶囊上时排到胶囊前 / 后）。
 */
export function planReorder(
  groups: ThreadLinkGroups,
  layout: CapsuleLayout,
  dragId: string,
  targetId: string,
  placement: TabReorderPlacement,
): ReorderPlan | null {
  if (dragId === targetId) return null;
  const dragMaster = layout.capsuleOf[dragId];
  const isSlaveInCapsule = dragMaster !== undefined && dragMaster !== dragId;
  if (isSlaveInCapsule) {
    const targetMaster = layout.capsuleOf[targetId];
    const insideOwn =
      targetMaster === dragMaster && !(targetId === dragMaster && placement === "before");
    if (insideOwn) {
      const rest = slaveIdsOf(groups, dragMaster).filter((id) => id !== dragId);
      const anchor = targetId === dragMaster ? -1 : rest.indexOf(targetId);
      const at = targetId === dragMaster ? 0 : placement === "before" ? anchor : anchor + 1;
      const slaveIds = [...rest.slice(0, at), dragId, ...rest.slice(at)];
      return { kind: "slaves", masterId: dragMaster, slaveIds };
    }
    return { kind: "unlink", slaveId: dragId, then: outerTarget(layout, targetId, placement) };
  }
  const outer = outerTarget(layout, targetId, placement);
  if (outer.targetId === dragId) return null;
  return { kind: "tabs", dragId, ...outer };
}
