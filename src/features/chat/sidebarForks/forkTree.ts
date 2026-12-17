/**
 * 侧栏 fork 树的纯函数（Q344 / Q345）。
 *
 * - fork 与子任务转成的对话（宿主 `forked_from`）挂到同一列表里的原对话下，只缩一级：
 *   fork 的 fork 一路挂到最上层那条原对话下。原对话不在这一列（别的项目 / 分组）时单独成条。
 * - 置顶对话固定在置顶区，不作为子行挂到别人下面；它自己的 fork 照常挂在它下面。
 * - 被用户「释放」的 fork 单独成条（释放记录只存本机前端）。
 * - 原对话连同它的 fork 算一条：分页名额、排序都按「条」算，排序取整条里最近的更新时间。
 */
import type { Thread } from "../../../entities/chat/types";

export interface ForkUnit {
  thread: Thread;
  /** 挂在这条下面的 fork / 子任务对话，按最近更新排。 */
  kids: Thread[];
}

/** 已释放的 fork：`{[fork id]: 释放时的原对话 id}`。 */
export type ReleasedForks = Readonly<Record<string, string>>;

function byLatest(a: Thread, b: Thread): number {
  return b.updatedAt - a.updatedAt;
}

/** 这一列里能当它父级的原对话 id；没有时它自己成条。 */
function attachableParent(
  thread: Thread,
  byId: ReadonlyMap<string, Thread>,
  released: ReleasedForks,
): string | null {
  if (thread.isPinned || released[thread.id] !== undefined) return null;
  const parentId = thread.forkedFrom?.threadId;
  return parentId && parentId !== thread.id && byId.has(parentId) ? parentId : null;
}

/** 把一列对话折成「条」：每条是一个原对话和挂在它下面的 fork。 */
export function buildForkUnits(threads: readonly Thread[], released: ReleasedForks): ForkUnit[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const rootOf = (thread: Thread): Thread => {
    const seen = new Set<string>([thread.id]);
    let current = thread;
    for (;;) {
      const parentId = attachableParent(current, byId, released);
      if (!parentId) return current;
      // 环（数据异常）时每条都自己成条：停在环里任一层会让环上的对话互相挂成子行、整组消失。
      if (seen.has(parentId)) return thread;
      seen.add(parentId);
      current = byId.get(parentId) as Thread;
    }
  };
  const units = new Map<string, ForkUnit>();
  const kidsOf = new Map<string, Thread[]>();
  for (const thread of threads) {
    const root = rootOf(thread);
    if (root.id === thread.id) {
      units.set(thread.id, { thread, kids: [] });
    } else {
      const kids = kidsOf.get(root.id) ?? [];
      kids.push(thread);
      kidsOf.set(root.id, kids);
    }
  }
  for (const [rootId, kids] of kidsOf) {
    const unit = units.get(rootId);
    if (unit) unit.kids = [...kids].sort(byLatest);
  }
  return [...units.values()];
}

/** 一条里最近的更新时间（原对话或任一 fork）。 */
export function unitUpdatedAt(unit: ForkUnit): number {
  return unit.kids.reduce((latest, kid) => Math.max(latest, kid.updatedAt), unit.thread.updatedAt);
}

/** 这一条是否包含某个对话（原对话或 fork）。 */
export function unitContains(unit: ForkUnit, threadId: string | null): boolean {
  if (!threadId) return false;
  return unit.thread.id === threadId || unit.kids.some((kid) => kid.id === threadId);
}

/** 已释放、且原对话还在这一列里的 fork 才能「放回原对话下」。 */
export function canRestoreFork(
  threadId: string,
  threads: readonly Thread[],
  released: ReleasedForks,
): boolean {
  const parentId = released[threadId];
  return parentId !== undefined && threads.some((thread) => thread.id === parentId);
}
