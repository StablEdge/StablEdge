import { useChatStore } from "../../../stores/chatStore";
import { withOpenTab } from "../../../stores/chatActions/threadActionSupport";
import { useCapsuleStore } from "./capsuleStore";
import { slaveIdsOf } from "./threadLinkModel";
import { startThreadLinkSync, useThreadLinkStore } from "./threadLinkStore";

/**
 * 关闭主对话标签 = 关闭整个胶囊：记下本栏开着的从对话标签再一起关掉，关系保留。
 * 不是主对话时返回 false，由调用方走普通关闭。
 */
export function closeCapsule(groupId: string, masterId: string): boolean {
  const slaves = slaveIdsOf(useThreadLinkStore.getState().groups, masterId);
  if (slaves.length === 0) return false;
  const chat = useChatStore.getState();
  chat.focusChatGroup(groupId);
  const openSlaves = slaves.filter((id) => useChatStore.getState().openTabIds.includes(id));
  useCapsuleStore.getState().rememberOpenSlaves(masterId, openSlaves);
  for (const id of openSlaves) useChatStore.getState().closeTab(id);
  useChatStore.getState().closeTabInGroup(groupId, masterId);
  return true;
}

/** 打开一个未开标签的从对话（胶囊里的灰色占位 / 下拉行拖进本栏）：移到本栏并切过去。 */
export function openSlaveTab(groupId: string, slaveId: string): void {
  useChatStore.getState().moveThreadToGroup(groupId, slaveId);
}

/** 主对话标签重新出现在聚焦栏时，把上次随胶囊关掉的从对话标签放回来（不抢选中）。 */
function restoreOnReopen(previousOpen: readonly string[], nextOpen: readonly string[]): void {
  const before = new Set(previousOpen);
  const groups = useThreadLinkStore.getState().groups;
  const reopened = nextOpen.filter((id) => !before.has(id) && groups[id]);
  if (reopened.length === 0) return;
  const slaves = new Set(reopened.flatMap((id) => slaveIdsOf(groups, id)));
  const restore = reopened
    .flatMap((id) => useCapsuleStore.getState().takeOpenSlaves(id))
    .filter((id) => slaves.has(id));
  if (restore.length === 0) return;
  useChatStore.setState((s) => ({ openTabIds: restore.reduce(withOpenTab, s.openTabIds) }));
}

let installs = 0;
let teardown: (() => void) | null = null;

/** 多个标签栏共用一份订阅：主从关系同步 + 主对话重开时恢复胶囊。 */
export function installCapsuleSync(): () => void {
  installs += 1;
  if (!teardown) {
    const stopLinks = startThreadLinkSync();
    const offChat = useChatStore.subscribe((state, previous) => {
      if (state.openTabIds === previous.openTabIds) return;
      if (state.focusedChatGroupId !== previous.focusedChatGroupId) return;
      restoreOnReopen(previous.openTabIds, state.openTabIds);
    });
    teardown = () => {
      offChat();
      stopLinks();
    };
  }
  return () => {
    installs -= 1;
    if (installs === 0 && teardown) {
      teardown();
      teardown = null;
    }
  };
}
