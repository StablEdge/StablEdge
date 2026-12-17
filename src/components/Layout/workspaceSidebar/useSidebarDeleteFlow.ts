/**
 * 侧栏删除的确认流程（自 ChatSidebar 拆出）：
 * - 删对话：先记下待删项弹 SidebarDeleteConfirm，确认后再删。
 * - 删项目：打开 `workspace-delete/DeleteProjectDialog`，删除动作（含名下对话与分组记录）由它负责；
 *   删完在侧栏出轻提示，文案与设置页共用 `settings:projects.notice.deleted`。
 */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceInfo } from "../../../generated/commands";
import { i18n } from "../../../i18n";
import { showUndoToast } from "../../../shared/ui/undoToastStore";
import { useChatStore } from "../../../stores/chatStore";
import { USER_THREAD_DELETE } from "../../../stores/chatActions/threadConstants";
import { useForkReleaseStore } from "../../../features/chat/sidebarForks/forkReleaseStore";
import type { PendingDelete } from "./SidebarDeleteConfirm";

/** DeleteProjectDialog 的 onDeleted：删掉的是什么、连带删了几条对话。 */
export function notifyProjectDeleted(name: string, threadCount: number): void {
  showUndoToast({
    message: i18n.t("projects.notice.deleted", { ns: "settings", name, count: threadCount }),
    testId: "project-deleted-toast",
  });
}

export function useSidebarDeleteFlow() {
  const { t } = useTranslation("workspace");
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deletingProject, setDeletingProject] = useState<WorkspaceInfo | null>(null);

  // 对话行是 memo 的：回调必须引用稳定，否则每次展开 / 收起都会重渲所有已展开项目的全部对话行。
  const requestDeleteThread = useCallback((id: string) => {
    const thread = useChatStore.getState().threads.find((item) => item.id === id);
    setPendingDelete({ kind: "thread", id, title: thread?.title || id });
  }, []);

  const confirmDelete = async () => {
    if (pendingDelete?.kind !== "thread") return;
    try {
      await useChatStore.getState().deleteThread(pendingDelete.id, USER_THREAD_DELETE);
      useForkReleaseStore.getState().forget(pendingDelete.id);
      setPendingDelete(null);
    } catch (e) {
      window.alert(
        t("sidebar.deleteFailed", { error: e instanceof Error ? e.message : String(e) }),
      );
    }
  };

  return {
    pendingDelete,
    setPendingDelete,
    requestDeleteThread,
    confirmDelete,
    deletingProject,
    setDeletingProject,
  };
}
