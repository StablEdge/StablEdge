import { useEffect } from "react";
import type { Thread } from "../../entities/chat/coreTypes";
import type { ThreadArchiveChangedPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { forgetComposerDraft } from "../chat/draft/composerDraftStorage";
import { forgetWorkspaceCaches } from "../workspace-cache";

/** `thread_archive_changed` 的 `kind`：对话被彻底删除。 */
const KIND_PURGED = "purged";

/**
 * 把一次对话归档变化套到对话列表上：归档 / 恢复改 `archivedAt`，彻底删除从列表移除。
 * 没有变化时返回原数组（调用方据此跳过 setState）。
 */
export function applyThreadArchiveChange(
  threads: Thread[],
  change: ThreadArchiveChangedPayload,
): Thread[] {
  const ids = new Set(change.thread_ids);
  if (!threads.some((thread) => ids.has(thread.id))) return threads;
  if (change.kind === KIND_PURGED) return threads.filter((thread) => !ids.has(thread.id));
  return threads.map((thread) =>
    ids.has(thread.id) ? { ...thread, archivedAt: change.archived_at } : thread,
  );
}

/**
 * 归档与项目重定位事件的唯一前端监听（侧栏、设置页、新建弹窗都只读 store，不各写一套）。
 * 宿主对三条事件都全窗口广播：
 * - `workspace_archive_changed`：重拉项目清单，`WorkspaceInfo.archived_at` 随之更新；
 * - `thread_archive_changed`：就地改 `chatStore.threads[].archivedAt`；`purged` 时移出列表、已开标签和草稿；
 * - `workspace_relocated`：项目根换了位置，丢掉该项目按旧目录缓存的文件树 / git 状态，再重拉清单。
 */
export function useArchiveEventsSync(): void {
  useEffect(() => {
    const offWorkspace = listenHostEvent(EVENT.HOST.WORKSPACE_ARCHIVE_CHANGED, () => {
      void useWorkspaceStore.getState().load();
    });
    const offRelocated = listenHostEvent(EVENT.HOST.WORKSPACE_RELOCATED, (event) => {
      forgetWorkspaceCaches(event.payload.uuid);
      const store = useWorkspaceStore.getState();
      store.bumpFileTree();
      void store.load();
    });
    const offThread = listenHostEvent(EVENT.HOST.THREAD_ARCHIVE_CHANGED, (event) => {
      const change = event.payload;
      useChatStore.setState((state) => {
        const threads = applyThreadArchiveChange(state.threads, change);
        if (threads === state.threads) return {};
        if (change.kind !== KIND_PURGED) return { threads };
        const purged = new Set(change.thread_ids);
        return { threads, openTabIds: state.openTabIds.filter((id) => !purged.has(id)) };
      });
      // 彻底删除的对话不会再打开：它的输入框草稿一并删掉（Q-286-3）。
      if (change.kind === KIND_PURGED) change.thread_ids.forEach((id) => forgetComposerDraft(id));
    });
    return () => {
      void offWorkspace.then((unlisten) => unlisten());
      void offRelocated.then((unlisten) => unlisten());
      void offThread.then((unlisten) => unlisten());
    };
  }, []);
}
