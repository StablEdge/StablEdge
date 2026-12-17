import { useChatStore } from "../../../stores/chatStore";
import type { ChatState } from "../../../stores/chatState";
import { withOpenTab } from "../../../stores/chatActions/threadActionSupport";
import { foldBlockReason, openTabIdsInAnyGroup, threadNeedsTab } from "./tabFoldRules";
import { readBackgroundSources } from "./tabFoldBackground";
import { useTabFoldStore } from "./tabFoldStore";

/**
 * 把本栏里的这些标签收进收纳。只移出标签栏（不走「关闭标签」那条会顺带关掉 Agent
 * 终端的路径），对话本身、在途状态都不动；不能收起的跳过。
 */
export function foldTabs(groupId: string, ids: readonly string[]): void {
  const chat = useChatStore.getState();
  const sources = readBackgroundSources();
  const foldable = ids.filter((id) => foldBlockReason(chat, groupId, id, sources) === null);
  if (foldable.length === 0) return;
  chat.focusChatGroup(groupId);
  for (const id of foldable) useChatStore.getState().closeTab(id);
  useTabFoldStore.getState().add(foldable);
}

/** 放回本栏标签栏；`activate` 时同时切过去。 */
export function restoreFolded(
  groupId: string,
  ids: readonly string[],
  { activate = false }: { activate?: boolean } = {},
): void {
  if (ids.length === 0) return;
  useTabFoldStore.getState().remove(ids);
  const chat = useChatStore.getState();
  chat.focusChatGroup(groupId);
  if (activate) {
    useChatStore.getState().switchThread(ids[ids.length - 1]);
    return;
  }
  useChatStore.setState((s) => ({ openTabIds: ids.reduce(withOpenTab, s.openTabIds) }));
}

/**
 * 收纳与对话状态对账：
 * - 又在某栏打开了（侧边栏点开、启动时恢复）→ 移出收纳；
 * - 对话已删除 → 移出收纳（对话列表读完之后才判断）；
 * - 开始新任务或需要用户处理 → 自动放回聚焦栏的标签栏，但不抢当前对话。
 */
export function reconcileFolded(state: ChatState): void {
  const folded = useTabFoldStore.getState().foldedIds;
  if (folded.length === 0) return;
  const open = openTabIdsInAnyGroup(state);
  const known = new Set(state.threads.map((thread) => thread.id));
  const drop: string[] = [];
  const back: string[] = [];
  for (const id of folded) {
    if (open.has(id) || (state._loaded && !known.has(id))) drop.push(id);
    else if (threadNeedsTab(state, id)) back.push(id);
  }
  if (drop.length > 0) useTabFoldStore.getState().remove(drop);
  if (back.length > 0) {
    useTabFoldStore.getState().remove(back);
    useChatStore.setState((s) => ({ openTabIds: back.reduce(withOpenTab, s.openTabIds) }));
  }
}

let installs = 0;
let unsubscribe: (() => void) | null = null;

/** 多个标签栏同时挂载时只订阅一份；全部卸载后退订。 */
export function installTabFoldSync(): () => void {
  installs += 1;
  if (!unsubscribe) {
    const run = () => reconcileFolded(useChatStore.getState());
    const offChat = useChatStore.subscribe(run);
    const offFold = useTabFoldStore.subscribe(run);
    unsubscribe = () => {
      offChat();
      offFold();
    };
    run();
  }
  return () => {
    installs -= 1;
    if (installs === 0 && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
}
