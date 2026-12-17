/**
 * 侧栏一列对话的显示模型（Q344）：置顶条目在前、不占名额；其余按「条」（原对话连同 fork）
 * 取最近 `visibleCount` 条。当前对话不在显示范围里时，它所在的那一条临时留在列表底部。
 */
import type { Thread } from "../../../entities/chat/types";
import {
  SIDEBAR_PINNED_THREAD_LIMIT,
  SIDEBAR_THREAD_FIRST_COUNT,
} from "../../../components/Layout/workspaceSidebar/constants";
import {
  buildForkUnits,
  unitContains,
  unitUpdatedAt,
  type ForkUnit,
  type ReleasedForks,
} from "./forkTree";

export interface SidebarListModel {
  pinned: ForkUnit[];
  visible: ForkUnit[];
  /** 当前对话所在、但不在显示范围里的那一条；切走后自然消失。 */
  kept: ForkUnit | null;
  /** 左栏连续点选期间，开始点选时的当前对话那条（已切走但还没离开左栏），同样临时留在底部。 */
  lingering: ForkUnit | null;
  /** 还没显示的条数（不含临时保留的条目）。 */
  remaining: number;
  /** 已经全部展开且超过默认条数：显示「收起到最近 N 条」。 */
  canCollapse: boolean;
  /** 列表里一条对话都没有。 */
  empty: boolean;
}

/** 列表里挂在原对话下的 fork → 它的原对话 id（右键菜单据此给出「释放」）。 */
export function kidParentsOf(model: SidebarListModel): Map<string, string> {
  const map = new Map<string, string>();
  const extra = [model.lingering, model.kept].filter((unit): unit is ForkUnit => unit !== null);
  for (const unit of [...model.pinned, ...model.visible, ...extra]) {
    for (const kid of unit.kids) map.set(kid.id, unit.thread.id);
  }
  return map;
}

function byUnitLatest(a: ForkUnit, b: ForkUnit): number {
  return unitUpdatedAt(b) - unitUpdatedAt(a);
}

export function buildSidebarListModel(
  threads: readonly Thread[],
  released: ReleasedForks,
  visibleCount: number,
  activeThreadId: string | null,
  lingerId: string | null = null,
): SidebarListModel {
  const units = buildForkUnits(threads, released);
  const pinned = units
    .filter((unit) => unit.thread.isPinned)
    .sort(byUnitLatest)
    .slice(0, SIDEBAR_PINNED_THREAD_LIMIT);
  const pinnedIds = new Set(pinned.map((unit) => unit.thread.id));
  const regular = units.filter((unit) => !pinnedIds.has(unit.thread.id)).sort(byUnitLatest);
  const visible = regular.slice(0, visibleCount);
  const hidden = regular.slice(visibleCount);
  const kept = hidden.find((unit) => unitContains(unit, activeThreadId)) ?? null;
  const lingering =
    hidden.find((unit) => unit !== kept && lingerId !== null && unitContains(unit, lingerId)) ??
    null;
  return {
    pinned,
    visible,
    kept,
    lingering,
    remaining: hidden.length - (kept ? 1 : 0) - (lingering ? 1 : 0),
    canCollapse: hidden.length === 0 && visibleCount > SIDEBAR_THREAD_FIRST_COUNT,
    empty: units.length === 0,
  };
}
