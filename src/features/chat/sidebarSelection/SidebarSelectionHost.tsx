/**
 * 侧栏多选的全局部分：Esc / 单击列表空白处取消多选（通用 `useSelectionClearTriggers`）、
 * 批量删除确认框、侧栏卸载时清空选区。挂在 `ChatSidebar` 里，一个侧栏一份。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "../../../components/Layout/projectFiles/ConfirmModal";
import { runBatch, useSelectionClearTriggers } from "../../../shared/ui/selection";
import { useChatStore } from "../../../stores/chatStore";
import { USER_THREAD_DELETE } from "../../../stores/chatActions/threadConstants";
import { useHoldSidebarFloating } from "../../../stores/sidebarFloatingStore";
import { useForkReleaseStore } from "../sidebarForks/forkReleaseStore";
import { SIDEBAR_SELECTION_AREA_SELECTOR, SIDEBAR_THREAD_ROW_SELECTOR } from "./constants";
import { useSidebarBatchDeleteStore, useSidebarSelectionStore } from "./sidebarSelectionStore";

const CLEAR_OPTIONS = {
  areaSelector: SIDEBAR_SELECTION_AREA_SELECTOR,
  itemSelector: SIDEBAR_THREAD_ROW_SELECTOR,
  // 确认框开着时 Esc 只关确认框，选区留着。
  suspendEsc: () => useSidebarBatchDeleteStore.getState().pendingIds !== null,
  onUnmount: () => useSidebarBatchDeleteStore.getState().close(),
};

export function SidebarSelectionHost() {
  const { t } = useTranslation("workspace");
  const pendingIds = useSidebarBatchDeleteStore((s) => s.pendingIds);
  const [deleting, setDeleting] = useState(false);
  useSelectionClearTriggers(useSidebarSelectionStore, CLEAR_OPTIONS);
  useHoldSidebarFloating(pendingIds !== null);

  if (!pendingIds) return null;

  const confirm = async () => {
    setDeleting(true);
    const deleteOne = (id: string) => useChatStore.getState().deleteThread(id, USER_THREAD_DELETE);
    const { done, failed } = await runBatch(pendingIds, deleteOne);
    setDeleting(false);
    for (const id of done) useForkReleaseStore.getState().forget(id);
    useSidebarBatchDeleteStore.getState().close();
    // 删掉的移出选区，失败的留着，便于重试。
    const selection = useSidebarSelectionStore.getState();
    selection.replace(
      selection.ids.filter((id) => failed.some((item) => item.id === id)),
      selection.scope,
    );
    if (failed.length > 0) {
      window.alert(
        t("thread.deleteSelectedFailed", { count: failed.length, error: failed[0].error }),
      );
    }
  };

  return (
    <ConfirmModal
      title={t("thread.deleteTitle")}
      message={t("thread.deleteSelectedConfirm", { count: pendingIds.length })}
      confirmLabel={t("files.menu.delete")}
      confirming={deleting}
      onConfirm={() => void confirm()}
      onCancel={() => useSidebarBatchDeleteStore.getState().close()}
    />
  );
}
