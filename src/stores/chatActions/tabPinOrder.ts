/**
 * 前置标签的纯排序规则：前置标签恒在最前（前置区），其余标签在后（普通区），
 * 两区内部各自保持原有相对顺序。
 *
 * 主从标签组整组算一个单位：主对话前置时，同栏开着的从对话也算前置。store 不反向依赖
 * features，组关系由主从模块经 {@link registerPinUnitResolver} 注册进来。
 */
import type { TabReorderPlacement } from "../../shared/ui/WorkspaceTabBar";
import { reorderIds } from "./threadActionSupport";

export type IsPinned = (id: string) => boolean;
/** 标签所属标签组的主对话 id；不在组里或本身是主对话时返回 null。 */
export type PinUnitResolver = (id: string) => string | null;

const NO_UNIT: PinUnitResolver = () => null;
let unitOf: PinUnitResolver = NO_UNIT;

export function registerPinUnitResolver(resolver: PinUnitResolver | null): void {
  unitOf = resolver ?? NO_UNIT;
}

/** 标签组里的从标签（主对话在同一栏开着）不能单独前置，跟随主标签；单独显示时照常。 */
export function canTogglePin(id: string, ids: readonly string[]): boolean {
  const master = unitOf(id);
  return master === null || !ids.includes(master);
}

/** 自己带前置标志的标签（显示图钉、菜单显示「取消前置」）。 */
export function isOwnPinned(
  pinnedIds: readonly string[],
  ids: readonly string[],
  id: string,
): boolean {
  return pinnedIds.includes(id) && canTogglePin(id, ids);
}

/** 在这一栏里谁算前置：标签组里的从标签随主标签，其余看自己的标志。 */
export function pinPredicate(pinnedIds: readonly string[], ids: readonly string[]): IsPinned {
  const pinned = new Set(pinnedIds);
  if (pinned.size === 0) return () => false;
  const open = new Set(ids);
  return (id) => {
    const master = unitOf(id);
    if (master !== null && open.has(master)) return pinned.has(master);
    return pinned.has(id);
  };
}

/** 稳定分区：前置标签在前、普通标签在后；顺序已合规时原样返回同一引用。 */
export function partitionPinned(ids: string[], isPinned: IsPinned): string[] {
  const pinned = ids.filter(isPinned);
  if (pinned.length === 0) return ids;
  const next = [...pinned, ...ids.filter((id) => !isPinned(id))];
  return next.every((id, index) => id === ids[index]) ? ids : next;
}

/**
 * 前置 / 取消前置后放到边界上：前置时排在已前置标签之后，取消时排在第一个非前置标签的位置。
 * `isPinned` 需已反映这次切换后的状态。
 */
export function placeAtPinBoundary(ids: string[], isPinned: IsPinned, id: string): string[] {
  if (!ids.includes(id)) return partitionPinned(ids, isPinned);
  // 标签组整组移动：主标签带着同栏开着的从标签一起放到边界上。
  const unit = [id, ...ids.filter((item) => item !== id && unitOf(item) === id)];
  const rest = partitionPinned(
    ids.filter((item) => !unit.includes(item)),
    isPinned,
  );
  const at = rest.filter(isPinned).length;
  const next = [...rest.slice(0, at), ...unit, ...rest.slice(at)];
  return next.every((item, index) => item === ids[index]) ? ids : next;
}

/**
 * 拖动重排并按前置边界钳制落点：普通标签的下界是前置区之后第一位，前置标签的上界是
 * 前置区最后一位。越界的落点停在边界上，而不是被丢弃。
 */
export function clampPinnedReorder(
  ids: string[],
  isPinned: IsPinned,
  draggedId: string,
  targetId: string,
  placement: TabReorderPlacement,
): string[] {
  const ordered = partitionPinned(ids, isPinned);
  const moved = reorderIds(ordered, draggedId, targetId, placement);
  if (moved === ordered) return ordered;
  const rest = moved.filter((id) => id !== draggedId);
  const pinnedCount = rest.filter(isPinned).length;
  const [lower, upper] = isPinned(draggedId) ? [0, pinnedCount] : [pinnedCount, rest.length];
  const at = Math.min(Math.max(moved.indexOf(draggedId), lower), upper);
  return [...rest.slice(0, at), draggedId, ...rest.slice(at)];
}
