/**
 * 关闭标签时删掉没聊过的空对话（Q349），免得侧栏堆满空对话。
 *
 * 判定见 {@link emptyThreadKeepReason}；这里只负责从各 store 收集事实、在标签关掉后
 * 补做异步检查（其它窗口、建对话请求落库）并复用「删除对话」的 `deleteThread`。
 * 草稿与置顶要在关标签**之前**取：关完输入框就卸载、标签前置标志也被清掉。
 * 删除失败只记日志，标签照常关闭。
 */
import type { ChatState } from "../chatState";
import { logger } from "../../platform/log";
import { isSubagentThreadId } from "../../entities/chat/workerTypes";
import { TASK_BUILDER_THREAD_PREFIX } from "../../features/task/constants";
import { composerRootOf } from "../../features/chat/composerRoots";
import { hasPendingComposerInsert } from "../../features/chat/composerInsert";
import {
  composerDraftHasContent,
  composerDraftKey,
} from "../../features/chat/draft/composerDraftStorage";
import { readComposerSnapshot } from "../../features/chat/draft/composerDraftStore";
import { threadComposerPending } from "../../features/chat/keep-alive/threadKeepAlive";
import {
  backgroundWorkOf,
  readBackgroundSources,
} from "../../features/chat/tab-fold/tabFoldBackground";
import { isMaster, masterOf } from "../../features/chat/master-slave/threadLinkModel";
import { useThreadLinkStore } from "../../features/chat/master-slave/threadLinkStore";
import { useSidebarFolderStore } from "../../features/chat/sidebarFolders/sidebarFolderStore";
import { useCicdConversationStore } from "../../features/cicd/conversations/cicdConversationStore";
import { useFocusStore } from "../../features/focus/focusStore";
import {
  threadOwnerWindow,
  useThreadOwnersStore,
} from "../../features/multi-window/threadOwnersStore";
import { usePluginActivationStore } from "../../features/plugin-workspace/pluginActivationStore";
import { isChannelThreadId } from "../../features/remote-control/channelThreadId";
import { useRemoteTurnStore } from "../../features/remote-control/remoteTurnStore";
import { useThreadWorktreeStore } from "../../features/thread-worktree/threadWorktreeStore";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { pendingThreadCreate, pendingThreadWorkspaceRebind } from "./threadWorkspaceAction";
import type { ChatGet } from "./actionTypes";
import { emptyThreadKeepReason, type EmptyThreadFacts } from "./emptyThreadDiscard";

/** 输入框里有字或有 chip（附件、引用、技能等 chip 都是不可编辑节点）。 */
function composerHasContent(threadId: string): boolean {
  const root = composerRootOf(threadId);
  if (!root) return false;
  return (
    (root.textContent ?? "").trim() !== "" ||
    root.querySelector('[contenteditable="false"]') !== null
  );
}

/**
 * 输入框草稿的内存副本：后台标签卸载后输入框 DOM 已经没了，而引用和超过落盘上限的长草稿
 * 只在这里；空白副本不算草稿。
 */
function hasMemoryDraft(draftKey: string): boolean {
  const snapshot = readComposerSnapshot(draftKey);
  return Boolean(snapshot && (snapshot.text.trim() !== "" || snapshot.quotedText.trim() !== ""));
}

/** 输入框里有没发的内容（含落盘草稿、内存副本、还在落定的附件和排队消息）。「关闭空闲对话」也用它。 */
export function threadHasComposerDraft(threadId: string): boolean {
  const draftKey = composerDraftKey(threadId);
  return (
    composerHasContent(threadId) ||
    composerDraftHasContent(draftKey) ||
    hasMemoryDraft(draftKey) ||
    // 附件还在复制、第一个 chip 还没插进输入框时，DOM 和草稿里都还看不到它。
    threadComposerPending(threadId) ||
    hasPendingComposerInsert(threadId) ||
    (useQueuedMessageStore.getState().queueByThread?.[threadId]?.length ?? 0) > 0
  );
}

/** 除 `exceptGroupId` 外，还有哪一栏开着它。 */
function openInOtherPane(
  state: ChatState,
  threadId: string,
  exceptGroupId: string | null,
): boolean {
  return (state.chatGroups ?? []).some((group) => {
    if (group.id === exceptGroupId) return false;
    const focused = group.id === state.focusedChatGroupId;
    const tabs = focused ? state.openTabIds : group.tabIds;
    const active = focused ? state.activeThreadId : group.activeId;
    return tabs.includes(threadId) || active === threadId;
  });
}

function isBound(threadId: string): boolean {
  const plugins = usePluginActivationStore.getState();
  const focus = useFocusStore.getState();
  const links = useThreadLinkStore.getState().groups ?? {};
  return (
    (plugins.activatedByThread?.[threadId]?.length ?? 0) > 0 ||
    Object.values(plugins.surfaceAnchors ?? {}).includes(threadId) ||
    Boolean(focus.configByThread?.[threadId] || focus.sessionByThread?.[threadId]) ||
    masterOf(links, threadId) !== null ||
    isMaster(links, threadId) ||
    Boolean(useCicdConversationStore.getState().byThread?.[threadId]) ||
    Boolean(useSidebarFolderStore.getState().folderIdByThread?.[threadId])
  );
}

/** 从当前 store 收集判定事实。`exceptGroupId` 是正在关标签的那一栏（关完后传 null）。 */
export function collectEmptyThreadFacts(
  state: ChatState,
  threadId: string,
  exceptGroupId: string | null,
  openInOtherWindow = false,
): EmptyThreadFacts {
  const thread = state.threads.find((item) => item.id === threadId);
  const page = state.renderPagesByThread?.[threadId];
  return {
    plainThread:
      Boolean(thread) &&
      !isSubagentThreadId(threadId) &&
      !threadId.startsWith(TASK_BUILDER_THREAD_PREFIX),
    messageCount: Math.max(
      thread?.msgCount ?? 0,
      state.segmentsByThread?.[threadId]?.length ?? 0,
      page?.segments.length ?? 0,
      page?.totalCount ?? 0,
    ),
    messagesKnown: state.messageLoadStatusByThread?.[threadId] === "loaded",
    inForkRelation:
      Boolean(thread?.forkedFrom) ||
      state.threads.some((item) => item.forkedFrom?.threadId === threadId),
    pinned: Boolean(thread?.isPinned) || (state.pinnedTabIds ?? []).includes(threadId),
    openInOtherPane: openInOtherPane(state, threadId, exceptGroupId),
    openInOtherWindow,
    hasDraft: threadHasComposerDraft(threadId),
    running:
      Boolean(state.streamingByThread?.[threadId]) ||
      Boolean(state.modeTransitioningByThread?.[threadId]) ||
      Boolean(useRemoteTurnStore.getState().busyThreads[threadId]) ||
      pendingThreadWorkspaceRebind(threadId) !== undefined,
    hasBackgroundWork:
      backgroundWorkOf(state, threadId, readBackgroundSources()) !== null ||
      Object.values(state.subagentTabs ?? {}).some((tab) => tab.parentThreadId === threadId),
    bound: isBound(threadId),
    remote: isChannelThreadId(threadId),
    hasWorktree: Boolean(useThreadWorktreeStore.getState().byThread?.[threadId]),
  };
}

function mayBeEmpty(state: ChatState, threadId: string): boolean {
  const thread = state.threads.find((item) => item.id === threadId);
  return (
    Boolean(thread) &&
    (thread?.msgCount ?? 0) === 0 &&
    state.messageLoadStatusByThread?.[threadId] === "loaded" &&
    (state.segmentsByThread?.[threadId]?.length ?? 0) === 0
  );
}

/** 关掉后别的窗口可能已接手打开它：先向宿主重拉登记，重拉失败就按现有缓存判。 */
async function mayBeOpenInOtherWindow(threadId: string): Promise<boolean> {
  await useThreadOwnersStore.getState().refresh();
  return threadOwnerWindow(threadId) !== null;
}

/**
 * 关标签前调用：不该删时返回 null；可能要删时返回收尾函数，由调用方在标签关掉之后调用。
 */
export function planEmptyThreadDiscard(
  get: ChatGet,
  groupId: string,
  threadId: string,
): (() => Promise<void>) | null {
  try {
    // 绝大多数标签是聊过的对话：先用便宜的条件排掉，不去搂各 store。
    if (!mayBeEmpty(get(), threadId)) return null;
    if (emptyThreadKeepReason(collectEmptyThreadFacts(get(), threadId, groupId))) return null;
  } catch (error) {
    // 判定出错就当作保留，关标签不能被它拖住。
    logger.warn(`[empty-thread] 判定失败，保留 thread=${threadId}:`, error);
    return null;
  }
  return async () => {
    try {
      const otherWindow = await mayBeOpenInOtherWindow(threadId);
      // 建对话请求还在路上时先等它落库，否则删除跑在创建前面，对话又被建回来。
      await pendingThreadCreate(threadId);
      // 等待期间用户可能又打开、发了消息或开始了别的活：再判一次。
      const reason = emptyThreadKeepReason(
        collectEmptyThreadFacts(get(), threadId, null, otherWindow),
      );
      if (reason) {
        logger.debug(`[empty-thread] 关闭后保留 thread=${threadId} reason=${reason}`);
        return;
      }
      await get().deleteThread(threadId);
    } catch (error) {
      logger.warn(`[empty-thread] 关闭标签时删除空对话失败 thread=${threadId}:`, error);
    }
  };
}
