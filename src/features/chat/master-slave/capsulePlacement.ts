/**
 * 把一条对话放进指定栏、排到插入线处：先移栏（`moveThreadToGroup`，原栏移空即关栏），
 * 再按目标栏**最新**的胶囊布局翻译落点。下拉行落到本栏、标签跨栏拖动共用这一套。
 * 拖的是主对话时，原栏里开着的从对话随它整组搬走，主从关系不动（用户 Q-41）。
 */
import { useChatStore } from "../../../stores/chatStore";
import { chatGroupTabs } from "../../../stores/chatActions/chatGroupActions";
import type { TabReorderPlacement } from "../../../shared/ui/WorkspaceTabBar";
import { arrangeCapsuleTabs, planReorder, type ReorderPlan } from "./capsuleLayout";
import { useCapsuleStore } from "./capsuleStore";
import { useThreadLinkStore } from "./threadLinkStore";
import { slaveIdsOf } from "./threadLinkModel";

export type ReorderTab = (dragId: string, targetId: string, placement: TabReorderPlacement) => void;

/** 执行排序规划：组内重排写后端顺序；拖出组先解除再排；其余照常重排聚焦栏标签。 */
export function applyReorderPlan(plan: ReorderPlan | null, reorderTab: ReorderTab): void {
  if (!plan) return;
  if (plan.kind === "slaves") {
    void useThreadLinkStore.getState().reorder(plan.masterId, plan.slaveIds);
    return;
  }
  if (plan.kind === "unlink") {
    void useThreadLinkStore.getState().unlink(plan.slaveId);
    reorderTab(plan.slaveId, plan.then.targetId, plan.then.placement);
    return;
  }
  reorderTab(plan.dragId, plan.targetId, plan.placement);
}

/**
 * 移到 `groupId` 栏并在那里激活，再排到 `targetId` 前 / 后（null = 追加在末尾）。
 * 移栏后目标栏就是聚焦栏，`reorderTab` 作用在它的 `openTabIds` 上；放进去的对话是当前标签，
 * 按「选中的从对话紧跟主标签」的布局算胶囊归属。
 */
export function placeTabInGroup(
  groupId: string,
  threadId: string,
  targetId: string | null,
  placement: TabReorderPlacement,
): void {
  useChatStore.getState().moveThreadToGroup(groupId, threadId);
  if (targetId === null || targetId === threadId) return;
  const groups = useThreadLinkStore.getState().groups;
  const layout = arrangeCapsuleTabs(
    useChatStore.getState().openTabIds,
    groups,
    (id) => Boolean(useCapsuleStore.getState().records[id]?.expanded),
    threadId,
  );
  applyReorderPlan(
    planReorder(groups, layout, threadId, targetId, placement),
    useChatStore.getState().reorderTab,
  );
}

/** `groupId` 栏里开着的、属于 `masterId` 的从对话标签（不是主对话时为空）。 */
export function openSlavesIn(groupId: string, masterId: string): string[] {
  const tabs = chatGroupTabs(useChatStore.getState(), groupId);
  return slaveIdsOf(useThreadLinkStore.getState().groups, masterId).filter((id) =>
    tabs.includes(id),
  );
}

/**
 * 主对话已在 `groupId` 栏：把随行的从对话逐个移过去、紧跟在主标签之后，最后仍激活主对话。
 * 只移标签不写关系，胶囊在目标栏按原样重新组起来。
 */
export function carryOpenSlaves(groupId: string, masterId: string, slaveIds: string[]): void {
  if (slaveIds.length === 0) return;
  let anchor = masterId;
  for (const id of slaveIds) {
    useChatStore.getState().moveThreadToGroup(groupId, id);
    useChatStore.getState().reorderTab(id, anchor, "after");
    anchor = id;
  }
  useChatStore.getState().switchThread(masterId);
}

/** 标签跨栏落位：普通标签 / 从对话只移它自己；主对话连同原栏里开着的从对话整组搬。 */
export function placeCapsuleInGroup(
  sourceGroupId: string,
  groupId: string,
  threadId: string,
  targetId: string | null,
  placement: TabReorderPlacement,
): void {
  const slaves = openSlavesIn(sourceGroupId, threadId);
  placeTabInGroup(groupId, threadId, targetId, placement);
  carryOpenSlaves(groupId, threadId, slaves);
}
