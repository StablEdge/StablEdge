import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown } from "../../shared/ui/icons";
import type { Thread } from "../../entities/chat/types";
import { DropdownShell } from "../../shared/ui/overlay";
import { useChatStore } from "../../stores/chatStore";
import {
  SidebarDeleteConfirm,
  type PendingDelete,
} from "../../components/Layout/workspaceSidebar/SidebarDeleteConfirm";
import { useIslandEscapeLayer } from "./islandEscape";
import {
  ISLAND_SWITCHER_ALERT_CLASS,
  ISLAND_SWITCHER_CHEVRON_SIZE,
  ISLAND_SWITCHER_OFFSET,
  ISLAND_SWITCHER_PANEL_CLASS,
  ISLAND_SWITCHER_PANEL_MAX_HEIGHT,
} from "./islandSwitcherConstants";
import { deleteIslandThread } from "./islandThreadActions";
import { islandThreadDisplayTitle } from "./islandThreadTitle";
import { IslandThreadList } from "./IslandThreadList";
import { useIslandBackgroundAlert } from "./useIslandThreads";

/**
 * 胶囊头部的标题 = 岛对话切换器。按钮只占文字宽度，头部其余空白仍可拖动窗口（`startDrag`
 * 跳过 button）。别的岛对话等你处理 / 有未读时，标题后亮一颗小黄点。
 *
 * 删除确认挂在这里而不是列表行里：确认时先收起列表，行会随列表卸掉。
 */
export function IslandThreadSwitcher({ threadId }: { threadId: string | null }) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const thread = useChatStore((s) =>
    threadId ? s.threads.find((item) => item.id === threadId) : undefined,
  );
  const alert = useIslandBackgroundAlert(threadId);
  useIslandEscapeLayer(open, () => setOpen(false));
  useIslandEscapeLayer(pendingDelete !== null, () => setPendingDelete(null));

  const title = thread ? islandThreadDisplayTitle(thread) : t("island.capsule.untitled");
  const requestDelete = (target: Thread, displayTitle: string) => {
    setOpen(false);
    setPendingDelete({ kind: "thread", id: target.id, title: displayTitle });
  };

  return (
    <>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        role="menu"
        offset={ISLAND_SWITCHER_OFFSET}
        className={ISLAND_SWITCHER_PANEL_CLASS}
        style={{ maxHeight: ISLAND_SWITCHER_PANEL_MAX_HEIGHT }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            ref={ref}
            type="button"
            className="sd-island-capsule__title"
            title={title}
            aria-haspopup="menu"
            aria-expanded={open}
            {...getReferenceProps()}
          >
            <span className="sd-island-capsule__title-text">{title}</span>
            <ChevronsUpDown
              size={ISLAND_SWITCHER_CHEVRON_SIZE}
              aria-hidden="true"
              className="sd-island-capsule__title-chevron"
            />
            {alert ? (
              <span
                className={ISLAND_SWITCHER_ALERT_CLASS}
                data-testid="island-switcher-alert"
                role="status"
                aria-label={t("island.switcher.alert")}
                title={t("island.switcher.alert")}
              />
            ) : null}
          </button>
        )}
      >
        <IslandThreadList
          currentId={threadId}
          onClose={() => setOpen(false)}
          onRequestDelete={requestDelete}
        />
      </DropdownShell>
      {pendingDelete ? (
        <SidebarDeleteConfirm
          pending={pendingDelete}
          onConfirm={() => {
            const { id } = pendingDelete;
            setPendingDelete(null);
            void deleteIslandThread(id);
          }}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}
    </>
  );
}
