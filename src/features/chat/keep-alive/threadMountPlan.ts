/**
 * 各栏应挂载哪些对话视图，以及每个视图宿主（ThreadViewHost）的稳定 key。
 *
 * 视图本身不再长在栏里，而是挂进按 key 常驻的宿主节点、由栏的槽位把宿主摆进来；
 * 对话跨栏移动时 key 不变（就是 threadId），宿主节点原样换到新栏，视图不重挂。
 * 「每栏最近 N 个后台标签」与「流式刚结束那一帧不卸载」的语义与原先每栏各算一份时一致：
 * 只在该栏的活动对话或标签数组变化时重算该栏。
 */
import { selectMountedThreads, touchRecent } from "./threadKeepAlive";

/** 同一对话同时开在两栏（历史遗留数据）时，非活动那栏的宿主 key 前缀。 */
export const THREAD_HOST_DUP_PREFIX = "dup:";
/** 没有任何标签的栏里那个空白对话视图的宿主 key 前缀。 */
export const THREAD_HOST_DRAFT_PREFIX = "draft:";

export interface ChatGroupView {
  groupId: string;
  tabIds: readonly string[];
  activeId: string | null;
}

export interface ThreadMount {
  key: string;
  threadId: string | null;
  groupId: string;
  active: boolean;
  focused: boolean;
}

export interface ThreadMountPlan {
  mounts: ThreadMount[];
  /** 每栏槽位里按显示顺序排的宿主 key。 */
  slotKeys: Record<string, string[]>;
}

interface GroupMountCache {
  activeId: string | null;
  tabIds: readonly string[];
  recent: string[];
  mounted: string[];
  /** 该栏既无标签也无活动对话：显示一个空白对话视图。 */
  empty: boolean;
}

export type ThreadMountCache = Map<string, GroupMountCache>;

function visibleIds(view: ChatGroupView): readonly string[] {
  const { activeId, tabIds } = view;
  return activeId && !tabIds.includes(activeId) ? [activeId, ...tabIds] : tabIds;
}

function mountedOf(
  view: ChatGroupView,
  previous: GroupMountCache | undefined,
  pinned: (threadId: string) => boolean,
): GroupMountCache {
  if (previous && previous.activeId === view.activeId && previous.tabIds === view.tabIds) {
    return previous;
  }
  const visible = visibleIds(view);
  const recent = touchRecent(previous?.recent ?? [], view.activeId, visible);
  const keep = selectMountedThreads(visible, view.activeId, recent, pinned);
  return {
    activeId: view.activeId,
    tabIds: view.tabIds,
    recent,
    mounted: visible.filter((id) => keep.has(id)),
    empty: visible.length === 0,
  };
}

/** 活动对话先认领 key，其次按栏序；同一对话第二次出现时 key 带上栏 id。 */
function claimOwners(views: readonly ChatGroupView[], mounted: Map<string, string[]>) {
  const owner = new Map<string, string>();
  for (const view of views) {
    if (view.activeId && !owner.has(view.activeId)) owner.set(view.activeId, view.groupId);
  }
  for (const view of views) {
    for (const id of mounted.get(view.groupId) ?? [])
      if (!owner.has(id)) owner.set(id, view.groupId);
  }
  return owner;
}

export function planThreadMounts(
  views: readonly ChatGroupView[],
  focusedGroupId: string | null,
  cache: ThreadMountCache,
  pinned: (threadId: string) => boolean,
): ThreadMountPlan {
  const mountedByGroup = new Map<string, string[]>();
  const emptyGroups = new Set<string>();
  for (const view of views) {
    const next = mountedOf(view, cache.get(view.groupId), pinned);
    cache.set(view.groupId, next);
    mountedByGroup.set(view.groupId, next.mounted);
    if (next.empty) emptyGroups.add(view.groupId);
  }
  const live = new Set(views.map((view) => view.groupId));
  for (const groupId of [...cache.keys()]) if (!live.has(groupId)) cache.delete(groupId);

  const owner = claimOwners(views, mountedByGroup);
  const mounts: ThreadMount[] = [];
  const slotKeys: Record<string, string[]> = {};
  for (const view of views) {
    const focused = view.groupId === focusedGroupId;
    const ids = mountedByGroup.get(view.groupId) ?? [];
    const entries: ThreadMount[] = !emptyGroups.has(view.groupId)
      ? ids.map((id) => ({
          key:
            owner.get(id) === view.groupId ? id : `${THREAD_HOST_DUP_PREFIX}${view.groupId}:${id}`,
          threadId: id,
          groupId: view.groupId,
          active: id === view.activeId,
          focused,
        }))
      : [
          {
            key: `${THREAD_HOST_DRAFT_PREFIX}${view.groupId}`,
            threadId: null,
            groupId: view.groupId,
            active: true,
            focused,
          },
        ];
    mounts.push(...entries);
    slotKeys[view.groupId] = entries.map((entry) => entry.key);
  }
  return { mounts, slotKeys };
}
